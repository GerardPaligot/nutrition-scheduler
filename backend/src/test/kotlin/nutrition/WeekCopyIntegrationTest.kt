package nutrition

import io.ktor.client.request.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.serialization.json.*
import java.time.DayOfWeek
import java.time.LocalDate
import kotlin.test.*

class WeekCopyIntegrationTest : PostgresIntegrationTest() {
    @Test
    fun `copying a week moves its meals and gives each shared batch one new planned batch`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val pasta = device.recipe("Pasta")
            val soup = device.recipe("Soup", "Leek")
            val lou = device.member("Lou")
            val sam = device.member("Sam")
            val monday = device.meal(MealDraft("2020-06-01", MealSlot.DINNER, pasta, listOf(lou, sam), 5, newCookDate = "2020-05-31"))
            val batch = monday.long("batchId")
            device.meal(MealDraft("2020-06-03", MealSlot.LUNCH, dinerIds = listOf(sam), batchId = batch))
            device.meal(MealDraft("2020-06-07", MealSlot.LUNCH, soup, listOf(lou, sam)))
            // Neither the meal left out below nor the meal of the next week may count in the new batch.
            val leftOut = device.meal(MealDraft("2020-06-04", MealSlot.DINNER, dinerIds = listOf(lou), portionOverride = 7, batchId = batch))
            device.meal(MealDraft("2020-06-08", MealSlot.DINNER, dinerIds = listOf(lou), portionOverride = 9, batchId = batch))
            val existing = device.meal(MealDraft("2020-06-15", MealSlot.DINNER, soup, listOf(lou), newCookDate = "2020-06-15"))
            val sourceWeek = device.week("2020-06-01")
            val sourceBatch = device.get("/api/batches/$batch").jsonObject()

            // Any day selects its week.
            val preview = device.get("/api/planner/copy?from=2020-06-03&to=2020-06-21").jsonObject()
            assertEquals(listOf("2020-06-01", "2020-06-15"), listOf("from", "to").map(preview::text))
            val first = preview.objects("meals").first()
            assertEquals(Json.parseToJsonElement("""{"id":${monday["id"]},"version":1,"date":"2020-06-15","slot":"DINNER","recipeId":$pasta,
                "recipeName":"Pasta","diners":[{"id":$lou,"name":"Lou"},{"id":$sam,"name":"Sam"}],"portionOverride":5,"portions":5,
                "batch":{"id":$batch,"version":${sourceBatch["version"]},"cookDate":"2020-06-14","fixedYield":null}}"""), first)
            assertEquals(listOf("2020-06-15", "2020-06-17", "2020-06-18", "2020-06-21"), preview.objects("meals").map { it.text("date") })
            assertEquals(JsonNull, preview.objects("meals").last()["batch"])
            assertEquals(listOf(existing), preview.objects("planned"))

            val saved = device.copy(preview, preview.objects("meals").filter { it["id"] != leftOut["id"] })
            assertEquals(HttpStatusCode.Created, saved.status)
            val target = saved.jsonObject()
            assertEquals(device.get("/api/planner?week=2020-06-15").jsonObject(), target)
            val copies = target.objects("meals").filter { it["id"] != existing["id"] }
            assertEquals(existing, target.objects("meals").single { it["id"] == existing["id"] })
            assertEquals(listOf("2020-06-15 DINNER", "2020-06-17 LUNCH", "2020-06-21 LUNCH"),
                copies.map { "${it.text("date")} ${it.text("slot")}" })
            assertEquals(listOf(listOf(lou, sam), listOf(sam), listOf(lou, sam)), copies.map { meal -> meal.objects("diners").map { it.long("id") } })
            assertEquals(listOf(JsonPrimitive(5), JsonNull, JsonNull), copies.map { it["portionOverride"] })
            assertEquals(listOf(JsonNull, JsonNull, JsonPrimitive(soup)), copies.map { it["recipeId"] })
            val newBatch = copies.first().long("batchId")
            assertNotEquals(batch, newBatch)
            assertEquals(listOf(JsonPrimitive(newBatch), JsonPrimitive(newBatch), JsonNull), copies.map { it["batchId"] })

            // The new batch is cooked on a Sunday, so it belongs to the week before its meals.
            val scheduled = device.batches("2020-06-08").single()
            assertEquals(newBatch, scheduled.long("id"))
            assertEquals("2020-06-14", scheduled.text("cookDate"))
            assertEquals(pasta, scheduled.long("recipeId"))
            assertEquals(6, scheduled.getValue("portions").jsonObject.long("yield"))
            assertEquals(listOf(existing.long("batchId")), device.batches("2020-06-15").map { it.long("id") })
            val shopping = device.get("/api/shopping?start=2020-06-14&end=2020-06-14").jsonObject()
            assertEquals(amount("600", "G"), shopping.objects("ingredients").single().getValue("required"))

            assertEquals(sourceWeek, device.week("2020-06-01"))
            assertEquals(sourceBatch, device.get("/api/batches/$batch").jsonObject())
        }
    }

    @Test
    fun `copying a cooked batch plans the current recipe and keeps the fixed yield`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val pasta = device.recipe("Pasta")
            val diner = device.member("Lou")
            suspend fun batch(day: Int, fixed: Int?): Long {
                val meal = device.meal(MealDraft("2020-06-0$day", MealSlot.DINNER, pasta, listOf(diner), newCookDate = "2020-06-0$day"))
                val id = meal.long("batchId")
                assertEquals(HttpStatusCode.OK, device.send(HttpMethod.Put, "/api/batches/$id",
                    """{"cookDate":"2020-06-0$day","fixedYield":$fixed,"version":1}""").status)
                return id
            }
            val cookedFixed = batch(1, 8)
            val cookedAutomatic = batch(2, null)
            batch(3, 6)
            for (id in listOf(cookedFixed, cookedAutomatic)) device.cook(id, 10)
            assertEquals(HttpStatusCode.OK, device.send(HttpMethod.Put, "/api/recipes/$pasta",
                """{"name":"Fresh pasta","basePortions":1,"ingredients":[{"name":"Flour","quantity":"50","unit":"G"}],"version":1}""").status)
            // The recorded source wins over a newer recipe that has the old name.
            device.recipe("Pasta")
            val sourceWeek = device.week("2020-06-01")
            val sourceBatches = device.batches("2020-06-01")
            assertEquals("Pasta", sourceBatches.first().text("name"))
            assertEquals(listOf(JsonPrimitive(pasta), JsonPrimitive(pasta), JsonNull), sourceBatches.map { it["sourceRecipeId"] })

            val preview = device.preview("2020-06-01", "2020-06-08")
            assertEquals(List(3) { pasta to "Fresh pasta" }, preview.objects("meals").map { it.long("recipeId") to it.text("recipeName") })
            assertEquals(HttpStatusCode.Created, device.copy(preview).status)

            val copies = device.batches("2020-06-08")
            assertEquals(listOf("2020-06-08", "2020-06-09", "2020-06-10"), copies.map { it.text("cookDate") })
            assertEquals(List(3) { pasta to "Fresh pasta" }, copies.map { it.long("recipeId") to it.text("name") })
            assertEquals(listOf(JsonPrimitive(8), JsonNull, JsonPrimitive(6)), copies.map { it["fixedYield"] })
            assertEquals(listOf(8L, 1L, 6L), copies.map { it.getValue("portions").jsonObject.long("yield") })
            assertTrue(copies.all { it["cookedYield"] == JsonNull && it["snapshot"] == JsonNull })
            val shopping = device.get("/api/shopping?start=2020-06-08&end=2020-06-14").jsonObject()
            assertEquals(listOf("Flour" to amount("750", "G")), shopping.objects("ingredients").map { it.text("name") to it["required"] })
            assertEquals(sourceWeek, device.week("2020-06-01"))
            assertEquals(sourceBatches, device.batches("2020-06-01"))
        }
    }

    @Test
    fun `a batch cooked before its recipe was recorded is matched by name`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val diner = device.member("Lou")
            val older = device.recipe("Pasta")
            val renamed = device.recipe("Soup")
            for ((day, recipe) in listOf(1 to older, 2 to renamed)) {
                val meal = device.meal(MealDraft("2020-06-0$day", MealSlot.DINNER, recipe, listOf(diner), newCookDate = "2020-06-0$day"))
                device.cook(meal.long("batchId"), 4)
            }
            database.query { exec("UPDATE cooking_batches SET source_recipe_id = NULL") }
            val newest = device.recipe("Pasta")
            assertEquals(HttpStatusCode.OK, device.send(HttpMethod.Put, "/api/recipes/$renamed",
                """{"name":"Leek soup","basePortions":10,"ingredients":[{"name":"Leek","quantity":"1"}],"version":1}""").status)
            // A recipe of another household never matches.
            device(database, "Other household").recipe("Soup")
            assertEquals(listOf(JsonPrimitive(newest), JsonNull), device.batches("2020-06-01").map { it["sourceRecipeId"] })

            val preview = device.preview("2020-06-01", "2020-06-08")
            val (matched, unmatched) = preview.objects("meals")
            assertEquals(newest, matched.long("recipeId"))
            assertEquals(JsonNull, unmatched["recipeId"])
            assertEquals("Soup", unmatched.text("recipeName"))
            assertEquals(HttpStatusCode.Conflict, device.copy(preview, listOf(unmatched)).status)
            assertEquals(HttpStatusCode.Conflict, device.copy(preview).status)
            assertTrue(device.week("2020-06-08").isEmpty())
            assertEquals(HttpStatusCode.Created, device.copy(preview, listOf(matched)).status)
            assertEquals(newest, device.batches("2020-06-08").single().long("recipeId"))
        }
    }

    @Test
    fun `a week copy saves nothing when it is stale foreign or invalid`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val foreign = device(database, "Other household")
            val pasta = device.recipe("Pasta")
            val diner = device.member("Lou")
            val batched = device.meal(MealDraft("2020-06-01", MealSlot.DINNER, pasta, listOf(diner), newCookDate = "2020-06-01"))
            val plain = MealDraft("2020-06-02", MealSlot.DINNER, pasta, listOf(diner))
            val plainId = device.meal(plain).long("id")
            suspend fun assertNothingSaved() {
                for (account in listOf(device, foreign)) {
                    assertTrue(account.week("2020-06-08").isEmpty())
                    assertTrue(account.batches("2020-06-08").isEmpty())
                }
            }

            val preview = device.preview("2020-06-01", "2020-06-08")
            assertEquals(2, preview.objects("meals").size)
            assertTrue(foreign.preview("2020-06-01", "2020-06-08").objects("meals").isEmpty())
            assertEquals(HttpStatusCode.Conflict, foreign.copy(preview).status)
            assertEquals(HttpStatusCode.Forbidden, Device(client, device.cookie, "wrong").copy(preview).status)
            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/planner/copy?from=2020-06-01&to=2020-06-08").status)
            assertEquals(HttpStatusCode.Unauthorized, client.post("/api/planner/copy") { header(HttpHeaders.Origin, origin) }.status)
            assertEquals(HttpStatusCode.Forbidden, client.post("/api/planner/copy") {
                header(HttpHeaders.Origin, origin)
                header(HttpHeaders.Cookie, device.cookie)
            }.status)
            assertNothingSaved()

            for (query in listOf("", "?from=2020-06-01", "?to=2020-06-08", "?from=2020-06-01&to=2020-06-07",
                "?from=2020-06-08&to=2020-06-01", "?from=2020-06-01&to=2020-06-31")) {
                assertEquals(HttpStatusCode.BadRequest, device.get("/api/planner/copy$query").status, query)
            }
            assertEquals(HttpStatusCode.BadRequest, device.copy(preview, emptyList()).status)
            for (weeks in listOf(mapOf("to" to "2020-06-01"), mapOf("from" to "2020-06-15"), mapOf("from" to null))) {
                val changed = JsonObject(preview + weeks.mapValues { JsonPrimitive(it.value) })
                assertEquals(HttpStatusCode.BadRequest, device.copy(changed).status, "$weeks")
            }
            assertNothingSaved()

            // Each edit makes one of the two selected meals stale.
            assertEquals(HttpStatusCode.OK, device.send(HttpMethod.Put, "/api/planner/meals/$plainId",
                Json.encodeToString(plain.copy(portionOverride = 3, version = 1))).status)
            assertEquals(HttpStatusCode.Conflict, device.copy(preview).status)
            assertNothingSaved()
            val reloaded = device.preview("2020-06-01", "2020-06-08")
            assertEquals(HttpStatusCode.OK, device.send(HttpMethod.Put, "/api/batches/${batched["batchId"]}",
                """{"cookDate":"2020-06-01","fixedYield":9,"version":1}""").status)
            assertEquals(HttpStatusCode.Conflict, device.copy(reloaded).status)
            assertNothingSaved()
            assertEquals(HttpStatusCode.Created, device.copy(device.preview("2020-06-01", "2020-06-08")).status)
            assertEquals(2, device.week("2020-06-08").size)
            assertTrue(foreign.preview("2020-06-01", "2020-06-08").objects("planned").isEmpty())
        }
    }

    @Test
    fun `a copied week keeps the weekday of each meal for every first day of the week`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val pasta = device.recipe("Pasta")
            val diner = device.member("Lou")
            var previous = "MONDAY"
            for ((index, day) in DayOfWeek.entries.withIndex()) {
                if (day.name != previous) assertEquals(HttpStatusCode.OK, device.startWeek(day.name, previous).status)
                previous = day.name
                // Monday 7 January 2030 plus the offset is the first day. Four weeks separate the start days.
                val start = LocalDate.of(2030, 1, 7).plusDays(index * 28L + index)
                assertEquals(day, start.dayOfWeek)
                val dates = List(7) { start.plusDays(it.toLong()) }
                for (date in dates) {
                    device.meal(MealDraft("$date", MealSlot.DINNER, pasta, listOf(diner), newCookDate = "${date.minusDays(1)}"))
                }
                // Any date of a week selects it.
                val preview = device.preview("${start.plusDays(3)}", "${start.plusDays(13)}")
                assertEquals("$start" to "${start.plusDays(7)}", preview.text("from") to preview.text("to"))
                assertEquals(HttpStatusCode.Created, device.copy(preview).status)
                val copies = device.week("${start.plusDays(7)}")
                assertEquals(dates.map { "${it.plusDays(7)}" }, copies.map { it.text("date") })
                assertEquals(dates.map { "${it.plusDays(6)}" }, copies.map { it.text("cookDate") })
            }
        }
    }
}
