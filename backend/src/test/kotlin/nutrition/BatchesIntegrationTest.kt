package nutrition

import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.*
import kotlin.test.*

class BatchesIntegrationTest : PostgresIntegrationTest() {
    @Test
    fun `batches isolate households and reject concurrent stale writes before cooking`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (first, csrf) = pair(database, "Main household")
            val (second, partnerCsrf) = pair(database, "Main household")
            val (foreign, otherCsrf) = pair(database, "Other household")

            val recipe = client.post("/api/recipes") {
                writeHeaders(origin, first, csrf)
                setBody("""{"name":"Pasta","basePortions":12,"ingredients":[{"name":"Pasta","quantity":"800","unit":"G"}]}""")
            }
            assertEquals(HttpStatusCode.Created, recipe.status)
            val recipeId = recipe.jsonObject().getValue("id").jsonPrimitive.long

            suspend fun member(cookie: String, token: String): Long {
                val response = client.post("/api/members") {
                    writeHeaders(origin, cookie, token)
                    setBody("""{"name":"Lou","role":"ADULT"}""")
                }
                assertEquals(HttpStatusCode.Created, response.status)
                return response.jsonObject().getValue("id").jsonPrimitive.long
            }

            suspend fun addMeal(cookie: String, token: String, draft: MealDraft) = client.post("/api/planner/meals") {
                writeHeaders(origin, cookie, token)
                setBody(Json.encodeToString(draft))
            }

            val diner = member(first, csrf)
            val foreignDiner = member(foreign, otherCsrf)
            val initial = MealDraft("2020-06-01", MealSlot.DINNER, recipeId, listOf(diner), 4, newCookDate = "2020-06-01")
            val saved = addMeal(first, csrf, initial)
            assertEquals(HttpStatusCode.Created, saved.status)
            val batchId = saved.jsonObject().getValue("batchId").jsonPrimitive.long
            val path = "/api/batches/$batchId"
            val unauthorized = client.get(path) { header(HttpHeaders.Cookie, foreign) }
            assertEquals(HttpStatusCode.NotFound, unauthorized.status)
            val serving = MealDraft("2020-06-08", MealSlot.LUNCH, dinerIds = listOf(diner), portionOverride = 2, batchId = batchId)
            assertEquals(HttpStatusCode.NotFound, addMeal(foreign, otherCsrf, serving.copy(dinerIds = listOf(foreignDiner))).status)
            assertEquals(HttpStatusCode.Created, addMeal(second, partnerCsrf, serving).status)

            suspend fun readBatch(cookie: String): JsonObject {
                val response = client.get(path) { header(HttpHeaders.Cookie, cookie) }
                assertEquals(HttpStatusCode.OK, response.status)
                return response.jsonObject()
            }
            val version = readBatch(first).getValue("version").jsonPrimitive.long
            val linkedDelete = client.delete("$path?version=$version") { writeHeaders(origin, first, csrf) }
            assertEquals(HttpStatusCode.Conflict, linkedDelete.status)

            suspend fun setFixed(cookie: String, token: String, capacity: Int) = client.put(path) {
                writeHeaders(origin, cookie, token)
                setBody("""{"cookDate":"2020-06-01","fixedYield":$capacity,"version":$version}""")
            }
            val competing = coroutineScope {
                awaitAll(async { setFixed(first, csrf, 7).status }, async { setFixed(second, partnerCsrf, 8).status })
            }
            assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.Conflict), competing.toSet())
            val planned = readBatch(first)
            val yield = planned.getValue("portions").jsonObject.getValue("yield").jsonPrimitive.long

            suspend fun cook(editVersion: Long) = client.post("$path/cook") {
                writeHeaders(origin, second, partnerCsrf)
                setBody("""{"cookDate":"2020-06-01","cookedYield":5,"version":$editVersion}""")
            }
            assertEquals(HttpStatusCode.Conflict, cook(version).status)
            assertEquals(HttpStatusCode.OK, cook(planned.getValue("version").jsonPrimitive.long).status)
            val cooked = readBatch(first)
            assertEquals(JsonNull, cooked.getValue("recipeId"))
            assertEquals(yield, cooked.getValue("preparedPortions").jsonPrimitive.long)
            assertEquals(1, cooked.getValue("portions").jsonObject.getValue("shortage").jsonPrimitive.int)
            assertEquals(2, cooked.getValue("meals").jsonArray.size)
        }
    }

    @Test
    fun `the cooking guide scales a planned batch and refuses one that cannot be cooked`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (cookie, csrf) = pair(database, "Main household")
            val (foreign, _) = pair(database, "Other household")

            suspend fun create(path: String, body: String): JsonObject {
                val response = client.post(path) {
                    writeHeaders(origin, cookie, csrf)
                    setBody(body)
                }
                assertEquals(HttpStatusCode.Created, response.status)
                return response.jsonObject()
            }
            val recipe = create("/api/recipes", """{"name":"Bolognese","basePortions":12,"ingredients":[
                {"name":"Pasta","quantity":"800","unit":"G"},{"name":"Onion","quantity":"1"}],"steps":["Boil","Serve"]}""")
            val diner = create("/api/members", """{"name":"Lou","role":"ADULT"}""").getValue("id").jsonPrimitive.long
            val meal = create("/api/planner/meals", Json.encodeToString(MealDraft("2020-06-01", MealSlot.DINNER,
                recipe.getValue("id").jsonPrimitive.long, listOf(diner), 6, newCookDate = "2020-06-01")))
            val path = "/api/batches/${meal["batchId"]}"
            suspend fun guide(account: String) = client.get("$path/cooking") { header(HttpHeaders.Cookie, account) }

            val planned = guide(cookie)
            assertEquals(HttpStatusCode.OK, planned.status)
            assertEquals(Json.parseToJsonElement("""{"batchId":${meal["batchId"]},"name":"Bolognese","cookDate":"2020-06-01",
                "portions":6,"basePortions":12,"batchVersion":1,"recipeVersion":1,"steps":["Boil","Serve"],"ingredients":[
                {"name":"Pasta","quantity":"400","unit":"G"},{"name":"Onion","quantity":"0.5","unit":"COUNT"}]}"""),
                Json.parseToJsonElement(planned.bodyAsText()))
            assertEquals(HttpStatusCode.NotFound, guide(foreign).status)
            assertEquals(HttpStatusCode.Unauthorized, client.get("$path/cooking").status)

            // The API deletes a planned batch that has nothing to cook, so only the database can make one.
            database.query { exec("DELETE FROM meal_assignments") }
            val empty = guide(cookie)
            assertEquals(HttpStatusCode.Conflict, empty.status)
            assertContains(empty.bodyAsText(), "Assign meals or set a fixed yield")

            suspend fun version() = client.get(path) { header(HttpHeaders.Cookie, cookie) }.jsonObject()["version"]
            assertEquals(HttpStatusCode.OK, client.put(path) {
                writeHeaders(origin, cookie, csrf)
                setBody("""{"cookDate":"2020-06-01","fixedYield":3,"version":${version()}}""")
            }.status)
            assertEquals("200", guide(cookie).jsonObject().getValue("ingredients").jsonArray.first().jsonObject.getValue("quantity").jsonPrimitive.content)
            assertEquals(HttpStatusCode.OK, client.post("$path/cook") {
                writeHeaders(origin, cookie, csrf)
                setBody("""{"cookDate":"2020-06-01","cookedYield":3,"version":${version()}}""")
            }.status)
            val cooked = guide(cookie)
            assertEquals(HttpStatusCode.Conflict, cooked.status)
            assertContains(cooked.bodyAsText(), "already been cooked")
        }
    }

    @Test
    fun `a planned batch leaves in the same save as its last meal`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val pasta = device.recipe("Pasta")
            val diner = device.member("Lou")
            val draft = MealDraft("2030-01-07", MealSlot.DINNER, pasta, listOf(diner), newCookDate = "2030-01-07")
            val other = device.meal(draft).long("batchId")
            val ways = mapOf<String, suspend (Long) -> HttpResponse>(
                "remove" to { device.removeMeal(it) },
                "other batch" to { device.editMeal(it, draft.copy(recipeId = null, newCookDate = null, batchId = other)) },
                "no batch" to { device.editMeal(it, draft.copy(newCookDate = null)) },
                "new batch" to { device.editMeal(it, draft.copy(newCookDate = "2030-01-14")) },
            )
            for ((way, takeMeal) in ways) {
                val first = device.meal(draft)
                val batch = first.long("batchId")
                val last = device.meal(MealDraft("2030-01-08", MealSlot.LUNCH, dinerIds = listOf(diner), batchId = batch))
                assertTrue(takeMeal(first.long("id")).status.isSuccess(), way)
                assertEquals(listOf(last.long("id")), device.batch(batch).objects("meals").map { it.long("id") }, way)

                assertTrue(takeMeal(last.long("id")).status.isSuccess(), way)
                assertEquals(HttpStatusCode.NotFound, device.get("/api/batches/$batch").status, way)
                assertEquals(listOf(other), device.batches("2030-01-07").map { it.long("id") }, way)
            }
            assertEquals(3, device.batch(other).objects("meals").size)
            assertEquals(List(2) { 1 }, device.batches("2030-01-14").map { it.objects("meals").size })
        }
    }

    @Test
    fun `an edited meal can move to a planned batch of another recipe`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val diner = device.member("Lou")
            val draft = MealDraft("2030-01-07", MealSlot.DINNER, device.recipe("Pasta"), listOf(diner), newCookDate = "2030-01-07")
            val soup = device.meal(draft.copy(recipeId = device.recipe("Soup"))).long("batchId")
            for (meal in listOf(device.meal(draft), device.meal(draft.copy(newCookDate = null)))) {
                val moved = device.editMeal(meal.long("id"), draft.copy(recipeId = null, newCookDate = null, batchId = soup))
                assertEquals(HttpStatusCode.OK, moved.status)
                assertEquals("Soup" to soup, moved.jsonObject().let { it.text("recipeName") to it.long("batchId") })
            }
            assertEquals(listOf(soup), device.batches("2030-01-07").map { it.long("id") })
        }
    }

    @Test
    fun `a batch with portions left stays without meals until its fixed yield is removed`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val pasta = device.recipe("Pasta")
            val diner = device.member("Lou")
            val (fixed, cooked) = List(2) {
                device.meal(MealDraft("2020-06-01", MealSlot.DINNER, pasta, listOf(diner), 4, newCookDate = "2020-06-01"))
            }
            val batch = fixed.long("batchId")
            assertEquals(HttpStatusCode.OK, device.planBatch(batch, 6).status)
            device.cook(cooked.long("batchId"), 5)
            suspend fun unassigned() = device.batches("2020-06-01").associate { it.long("id") to it.getValue("portions").jsonObject.long("unassigned") }
            assertEquals(mapOf(batch to 2L, cooked.long("batchId") to 1L), unassigned())

            for (meal in listOf(fixed, cooked)) assertEquals(HttpStatusCode.NoContent, device.removeMeal(meal.long("id")).status)
            assertEquals(mapOf(batch to 6L, cooked.long("batchId") to 5L), unassigned())

            assertEquals(HttpStatusCode.NoContent, device.planBatch(batch, null).status)
            assertEquals(HttpStatusCode.NotFound, device.get("/api/batches/$batch").status)
            assertEquals(mapOf(cooked.long("batchId") to 5L), unassigned())
        }
    }

    @Test
    fun `a refused save deletes neither the meal nor its batch`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val partner = device(database, "Main household")
            val pasta = device.recipe("Pasta")
            val diner = device.member("Lou")
            val foreignDiner = device(database, "Other household").member("Sam")
            val draft = MealDraft("2030-01-07", MealSlot.DINNER, pasta, listOf(diner), newCookDate = "2030-01-07")
            val meal = device.meal(draft)
            val batch = meal.long("batchId")
            val linked = draft.copy(recipeId = null, newCookDate = null, batchId = batch)
            val unlinked = draft.copy(newCookDate = null)
            assertEquals(HttpStatusCode.OK, partner.editMeal(meal.long("id"), linked.copy(portionOverride = 2)).status)
            val saved = device.batch(batch)
            for (stale in listOf(device.removeMeal(meal.long("id")), device.editMeal(meal.long("id"), unlinked))) {
                assertEquals(HttpStatusCode.Conflict, stale.status)
                assertContains(stale.bodyAsText(), "This meal changed on another device")
            }
            val refused = device.editMeal(meal.long("id"), unlinked.copy(dinerIds = listOf(foreignDiner)), version = 2)
            assertEquals(HttpStatusCode.BadRequest, refused.status)
            assertEquals(saved, device.batch(batch))

            // The form still names the batch that the other device emptied.
            assertEquals(HttpStatusCode.OK, partner.editMeal(meal.long("id"), unlinked, version = 2).status)
            assertEquals(HttpStatusCode.NotFound, device.get("/api/batches/$batch").status)
            val outdated = device.editMeal(meal.long("id"), linked, version = 2)
            assertEquals(HttpStatusCode.Conflict, outdated.status)
            assertContains(outdated.bodyAsText(), "This meal changed on another device")
            assertEquals(HttpStatusCode.NotFound, device.removeMeal(meal.long("id") + 100).status)

            val fixedMeal = device.meal(draft)
            val fixed = fixedMeal.long("batchId")
            assertEquals(HttpStatusCode.OK, device.planBatch(fixed, 4).status)
            assertEquals(HttpStatusCode.NoContent, device.removeMeal(fixedMeal.long("id")).status)
            val shown = device.batch(fixed).long("version")
            assertEquals(HttpStatusCode.OK, partner.planBatch(fixed, 5).status)
            assertEquals(HttpStatusCode.Conflict, device.planBatch(fixed, null, shown).status)
            assertEquals(JsonPrimitive(5), device.batch(fixed)["fixedYield"])
        }
    }

    @Test
    fun `two devices that remove the last two meals together delete the batch`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val devices = List(2) { device(database, "Main household") }
            val pasta = devices[0].recipe("Pasta")
            val diner = devices[0].member("Lou")
            repeat(5) {
                val first = devices[0].meal(MealDraft("2030-01-07", MealSlot.DINNER, pasta, listOf(diner), newCookDate = "2030-01-07"))
                val batch = first.long("batchId")
                val second = devices[0].meal(MealDraft("2030-01-08", MealSlot.DINNER, dinerIds = listOf(diner), batchId = batch))
                val removed = coroutineScope {
                    devices.zip(listOf(first, second)).map { (device, meal) -> async { device.removeMeal(meal.long("id")).status } }.awaitAll()
                }
                assertEquals(List(2) { HttpStatusCode.NoContent }, removed)
                assertEquals(HttpStatusCode.NotFound, devices[0].get("/api/batches/$batch").status)
            }
        }
    }

    /** The interface hides this batch. The planner, the recipe history, and the week copy still need it. */
    @Test
    fun `a finished cooked batch is still returned with its shortage`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val pasta = device.recipe("Pasta")
            val meal = device.meal(MealDraft("2020-06-02", MealSlot.DINNER, pasta, listOf(device.member("Lou")), 3, newCookDate = "2020-06-01"))
            device.cook(meal.long("batchId"), 2)

            val batch = device.batches("2020-06-01").single()
            assertEquals(meal["batchId"], batch["id"])
            assertEquals(1, batch.getValue("portions").jsonObject.long("shortage"))
            assertEquals(listOf(Triple("Pasta", "2020-06-02", null)), device.history().map { it.uses() })
            val copied = device.preview("2020-06-01", "2020-06-08").objects("meals").single()
            assertEquals(pasta, copied.long("recipeId"))
            assertEquals(meal["batchId"], copied.getValue("batch").jsonObject["id"])
        }
    }

    @Test
    fun `the migration deletes only planned batches without a fixed yield and without meals`() = withSchema { source, migrate ->
        migrate("10")
        source.connection.use { connection ->
            fun rows(table: String) = connection.createStatement().use { statement ->
                val rows = statement.executeQuery("SELECT id, t::text FROM $table t ORDER BY id")
                buildMap { while (rows.next()) put(rows.getLong(1), rows.getString(2)) }
            }
            connection.createStatement().use {
                for (household in 1..2) {
                    it.execute("""
                        INSERT INTO households (id, name) VALUES ($household, 'Household $household');
                        INSERT INTO recipes (id, household_id, name, base_portions) VALUES ($household, $household, 'Pasta', 4);
                        INSERT INTO cooking_batches (id, household_id, recipe_id, cook_date, fixed_yield) VALUES
                            (${household}0, $household, $household, '2030-01-07', NULL),
                            (${household}1, $household, $household, '2030-01-07', 6),
                            (${household}2, $household, $household, '2030-01-07', NULL);
                        INSERT INTO cooking_batches (id, household_id, cook_date, fixed_yield, cooked_yield, prepared_portions, recipe_snapshot) VALUES
                            (${household}3, $household, '2020-06-01', NULL, 4, 4, '{}'),
                            (${household}4, $household, '2020-06-01', 6, 4, 6, '{}'),
                            (${household}5, $household, '2020-06-01', NULL, 4, 4, '{}');
                        INSERT INTO meal_assignments (household_id, meal_date, slot, batch_id) VALUES
                            ($household, '2030-01-07', 'DINNER', ${household}2), ($household, '2020-06-01', 'DINNER', ${household}5);
                    """)
                }
            }
            val batches = rows("cooking_batches")
            val meals = rows("meal_assignments")
            assertEquals(12, batches.size)

            migrate("latest")
            assertEquals(batches - setOf(10L, 20L), rows("cooking_batches"))
            assertEquals(meals, rows("meal_assignments"))
        }
    }

    private suspend fun Device.editMeal(id: Long, draft: MealDraft, version: Long = 1) =
        send(HttpMethod.Put, "/api/planner/meals/$id", Json.encodeToString(draft.copy(version = version)))

    private suspend fun Device.removeMeal(id: Long, version: Long = 1) = send(HttpMethod.Delete, "/api/planner/meals/$id?version=$version", "")

    /** Changes the fixed yield of a planned batch, by default from its latest version. */
    private suspend fun Device.planBatch(id: Long, fixed: Int?, version: Long? = null): HttpResponse {
        val current = batch(id)
        return send(HttpMethod.Put, "/api/batches/$id",
            """{"cookDate":${current["cookDate"]},"fixedYield":$fixed,"version":${version ?: current["version"]}}""")
    }
}
