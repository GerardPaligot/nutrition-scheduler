package nutrition

import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.HttpClient
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.*
import org.flywaydb.core.Flyway
import org.jetbrains.exposed.v1.jdbc.Database
import org.junit.jupiter.api.Tag
import java.util.UUID
import java.time.Clock
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.select
import org.jetbrains.exposed.v1.jdbc.transactions.transaction
import kotlin.test.*

@Tag("postgres")
class PostgresIntegrationTest {
    private val origin = "http://localhost:8080"

    @Test
    fun `recipe writes are private transactional and protected against stale versions`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (cookie, csrf) = pair(database, "Main household")
            val (otherCookie, otherCsrf) = pair(database, "Other household")
            val recipe = """{"name":"Bolognese","basePortions":12,"ingredients":[{"name":"Onion","quantity":"0.5"}],"steps":["First","Second"]}"""
            val saved = client.post("/api/recipes") {
                writeHeaders(origin, cookie, csrf)
                setBody(recipe)
            }
            assertEquals(HttpStatusCode.Created, saved.status)
            val id = Json.parseToJsonElement(saved.bodyAsText()).jsonObject.getValue("id").jsonPrimitive.long
            val path = "/api/recipes/$id"

            val hidden = client.get(path) { header(HttpHeaders.Cookie, otherCookie) }
            assertEquals(HttpStatusCode.NotFound, hidden.status)
            val forbiddenEdit = client.put(path) {
                writeHeaders(origin, otherCookie, otherCsrf)
                setBody(recipe.dropLast(1) + ""","version":1}""")
            }
            assertEquals(HttpStatusCode.NotFound, forbiddenEdit.status)
            val otherCatalog = client.get("/api/ingredients") { header(HttpHeaders.Cookie, otherCookie) }
            assertEquals("[]", otherCatalog.bodyAsText())

            val invalid = client.put(path) {
                writeHeaders(origin, cookie, csrf)
                setBody(recipe.dropLast(1).replace("\"0.5\"", "\"0\"") + ""","version":1}""")
            }
            assertEquals(HttpStatusCode.BadRequest, invalid.status)
            val update = client.put(path) {
                writeHeaders(origin, cookie, csrf)
                setBody(recipe.dropLast(1).replace("12", "6") + ""","version":1}""")
            }
            assertEquals(HttpStatusCode.OK, update.status)
            val stale = client.put(path) {
                writeHeaders(origin, cookie, csrf)
                setBody(recipe.dropLast(1) + ""","version":1}""")
            }
            assertEquals(HttpStatusCode.Conflict, stale.status)
            val detail = client.get(path) { header(HttpHeaders.Cookie, cookie) }
            val current = Json.parseToJsonElement(detail.bodyAsText()).jsonObject
            assertEquals(6, current.getValue("basePortions").jsonPrimitive.int)
            assertEquals("0.5", current.getValue("ingredients").jsonArray.single().jsonObject.getValue("quantity").jsonPrimitive.content)
            assertEquals(listOf("First", "Second"), current.getValue("steps").jsonArray.map { it.jsonPrimitive.content })
        }
    }

    @Test
    fun `planner reads by week and accepts only one of two simultaneous edits`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (cookie, csrf) = pair(database, "Main household")
            val (partnerCookie, partnerCsrf) = pair(database, "Main household")
            val (otherCookie, otherCsrf) = pair(database, "Other household")

            suspend fun makeRecipe(account: String, token: String): Long {
                val created = client.post("/api/recipes") {
                    writeHeaders(origin, account, token)
                    setBody("""{"name":"Pasta","basePortions":12,"ingredients":[{"name":"Pasta","quantity":"800","unit":"G"}]}""")
                }
                assertEquals(HttpStatusCode.Created, created.status)
                return created.jsonObject().getValue("id").jsonPrimitive.long
            }

            suspend fun makeDiner(account: String, token: String): Long {
                val created = client.post("/api/members") {
                    writeHeaders(origin, account, token)
                    setBody("""{"name":"Lou","role":"CHILD"}""")
                }
                assertEquals(HttpStatusCode.Created, created.status)
                return created.jsonObject().getValue("id").jsonPrimitive.long
            }

            suspend fun plan(draft: MealDraft): HttpResponse = client.post("/api/planner/meals") {
                writeHeaders(origin, cookie, csrf)
                setBody(Json.encodeToString(draft))
            }

            suspend fun readWeek(date: String, account: String): List<JsonObject> {
                val response = client.get("/api/planner?week=$date") { header(HttpHeaders.Cookie, account) }
                assertEquals(HttpStatusCode.OK, response.status)
                return response.jsonObject().getValue("meals").jsonArray.map { it.jsonObject }
            }

            val recipe = makeRecipe(cookie, csrf)
            val diner = makeDiner(cookie, csrf)
            val foreignRecipe = makeRecipe(otherCookie, otherCsrf)
            val foreignDiner = makeDiner(otherCookie, otherCsrf)
            val sunday = MealDraft("2030-01-20", MealSlot.LUNCH, recipe, listOf(diner, diner))
            assertEquals(HttpStatusCode.BadRequest, plan(sunday.copy(recipeId = foreignRecipe)).status)
            assertEquals(HttpStatusCode.BadRequest, plan(sunday.copy(dinerIds = listOf(diner, foreignDiner))).status)

            val sundayResponse = plan(sunday)
            assertEquals(HttpStatusCode.Created, sundayResponse.status)
            val sundayId = sundayResponse.jsonObject().getValue("id").jsonPrimitive.long
            val monday = plan(sunday.copy(date = "2030-01-21", slot = MealSlot.DINNER))
            assertEquals(HttpStatusCode.Created, monday.status)
            val mondayId = monday.jsonObject().getValue("id").jsonPrimitive.long
            val path = "/api/planner/meals/$sundayId"
            val previousWeek = readWeek("2030-01-20", partnerCookie).single()
            assertEquals(sundayId, previousWeek.getValue("id").jsonPrimitive.long)
            assertEquals(1, previousWeek.getValue("portions").jsonPrimitive.int)
            assertEquals(mondayId, readWeek("2030-01-21", partnerCookie).single().getValue("id").jsonPrimitive.long)
            assertTrue(readWeek("2030-01-20", otherCookie).isEmpty())
            val foreignDelete = client.delete("$path?version=1") { writeHeaders(origin, otherCookie, otherCsrf) }
            assertEquals(HttpStatusCode.NotFound, foreignDelete.status)

            suspend fun update(account: String, token: String, count: Int) = client.put(path) {
                writeHeaders(origin, account, token)
                setBody(Json.encodeToString(sunday.copy(version = 1, portionOverride = count)))
            }
            val statuses = coroutineScope {
                awaitAll(async { update(cookie, csrf, 2).status }, async { update(partnerCookie, partnerCsrf, 3).status })
            }
            assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.Conflict), statuses.toSet())

            val staleDelete = client.delete("$path?version=1") { writeHeaders(origin, partnerCookie, partnerCsrf) }
            assertEquals(HttpStatusCode.Conflict, staleDelete.status)
            val shared = readWeek("2030-01-20", cookie).single()
            assertEquals(2L, shared.getValue("version").jsonPrimitive.long)
            assertTrue(shared.getValue("portions").jsonPrimitive.int in 2..3)
            val deleted = client.delete("$path?version=2") { writeHeaders(origin, partnerCookie, partnerCsrf) }
            assertEquals(HttpStatusCode.NoContent, deleted.status)
            assertTrue(readWeek("2030-01-20", cookie).isEmpty())
            assertEquals(mondayId, readWeek("2030-01-21", cookie).single().getValue("id").jsonPrimitive.long)
        }
    }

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
    fun `shopping selects by inclusive cook dates and flags recipe-only meals`() = withHouseholds { database ->
        testApplication {
            val calendar = PlannerCalendar(clock = Clock.fixed(Instant.parse("2026-11-30T10:00:00Z"), ZoneOffset.UTC))
            application { module(database, WebAccess(origin), calendar) }
            val (cookie, csrf) = pair(database, "Main household")
            val recipe = client.post("/api/recipes") {
                writeHeaders(origin, cookie, csrf)
                setBody("""{"name":"Bolognese","basePortions":12,"ingredients":[{"name":"Pasta","quantity":"800","unit":"G"}]}""")
            }
            assertEquals(HttpStatusCode.Created, recipe.status)
            val recipeId = recipe.jsonObject().getValue("id").jsonPrimitive.long
            val diner = client.post("/api/members") {
                writeHeaders(origin, cookie, csrf)
                setBody("""{"name":"Lou","role":"CHILD"}""")
            }
            assertEquals(HttpStatusCode.Created, diner.status)
            val dinerId = diner.jsonObject().getValue("id").jsonPrimitive.long
            suspend fun meal(date: String, cookDate: String? = null, batchId: Long? = null, portions: Int = 2): JsonObject {
                val draft = MealDraft(date, MealSlot.DINNER, recipeId.takeIf { batchId == null }, listOf(dinerId),
                    portions, batchId = batchId, newCookDate = cookDate)
                val made = client.post("/api/planner/meals") {
                    writeHeaders(origin, cookie, csrf)
                    setBody(Json.encodeToString(draft))
                }
                assertEquals(HttpStatusCode.Created, made.status)
                return made.jsonObject()
            }
            val first = meal("2026-11-30", "2026-11-30", portions = 4).getValue("batchId").jsonPrimitive.long
            meal("2026-12-07", batchId = first)
            val last = meal("2026-12-08", "2026-12-06").getValue("batchId").jsonPrimitive.long
            meal("2026-11-30", "2026-11-29")
            val cooked = meal("2026-12-01", "2026-11-30").getValue("batchId").jsonPrimitive.long
            meal("2026-12-03", batchId = cooked)
            meal("2026-12-03")
            meal("2026-12-07")
            val fixed = client.put("/api/batches/$first") {
                writeHeaders(origin, cookie, csrf)
                setBody("""{"cookDate":"2026-11-30","fixedYield":5,"version":2}""")
            }
            assertEquals(HttpStatusCode.OK, fixed.status)
            val recorded = client.post("/api/batches/$cooked/cook") {
                writeHeaders(origin, cookie, csrf)
                setBody("""{"cookDate":"2026-11-30","cookedYield":4,"version":2}""")
            }
            assertEquals(HttpStatusCode.OK, recorded.status)
            val automaticZero = meal("2026-12-05", "2026-12-05")
            val removed = client.delete("/api/planner/meals/${automaticZero["id"]}?version=1") {
                writeHeaders(origin, cookie, csrf)
            }
            assertEquals(HttpStatusCode.NoContent, removed.status)

            val selected = database.query {
                exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
                val household = Households.select(Households.id).where { Households.name eq "Main household" }.single()[Households.id]
                shoppingInputs(household, shoppingRange(null, null, calendar, DayOfWeek.MONDAY))
            }
            assertEquals(listOf(first, last), selected.batches.map { it.id })
            assertEquals(listOf(5L, 2L), selected.batches.map { it.plannedPortions })
            assertEquals(listOf(1L, 0L), selected.batches.map { it.shortage })
            assertEquals(listOf(UnbatchedMeal("2026-12-03", MealSlot.DINNER, "Bolognese")), selected.unbatchedMeals)

            suspend fun shopping(path: String, account: String) =
                client.get("/api/shopping$path") { header(HttpHeaders.Cookie, account) }
            val list = shopping("", cookie)
            assertEquals(HttpStatusCode.OK, list.status)
            val expected = list.jsonObject()
            val line = expected.getValue("ingredients").jsonArray.single().jsonObject
            assertEquals(amount("466.667", "G"), line.getValue("required"))
            assertEquals(amount("467", "G"), line.getValue("toBuy"))
            assertEquals(JsonNull, line.getValue("atHome"))
            assertEquals("MASS", line.getValue("family").jsonPrimitive.content)
            assertTrue(line.getValue("ingredientId").jsonPrimitive.long > 0)
            val (partner, _) = pair(database, "Main household")
            assertEquals(expected, shopping("?start=2026-11-30&end=2026-12-06", partner).jsonObject())
            val oneDay = shopping("?start=2026-12-06&end=2026-12-06", cookie).jsonObject()
            assertEquals(last, oneDay.getValue("batches").jsonArray.single().jsonObject.getValue("id").jsonPrimitive.long)
            assertEquals(HttpStatusCode.BadRequest, shopping("?start=2026-12-06&end=2026-11-30", cookie).status)
            assertEquals(HttpStatusCode.BadRequest, shopping("?start=2026-12-06", cookie).status)
            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/shopping").status)
            val (foreign, _) = pair(database, "Other household")
            assertTrue(shopping("", foreign).jsonObject().getValue("ingredients").jsonArray.isEmpty())
        }
    }

    @Test
    fun `pairing keys expire work once and only managers handle the devices of their household`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            suspend fun offer(name: String, manager: Boolean) = database.query { offerKey(householdId(name), manager).key }
            suspend fun devices(cookie: String) = client.get("/api/devices") { header(HttpHeaders.Cookie, cookie) }
            suspend fun remove(id: Long, cookie: String, csrf: String) =
                client.delete("/api/devices/$id") { writeHeaders(origin, cookie, csrf) }.status

            val raced = offer("Main household", manager = false)
            val attempts = coroutineScope { awaitAll(async { usePairingKey(raced) }, async { usePairingKey(raced) }) }
            assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.BadRequest), attempts.map { it.status }.toSet())
            val expired = offer("Main household", manager = false)
            database.query { exec("UPDATE pairing_keys SET expires_at = 0") }
            assertEquals(HttpStatusCode.BadRequest, usePairingKey(expired).status)

            val (manager, managerCsrf) = pair(database, "Main household", manager = true)
            val (member, memberCsrf) = pair(database, "Main household")
            val (foreign, foreignCsrf) = pair(database, "Other household", manager = true)
            assertEquals(HttpStatusCode.Forbidden, devices(member).status)
            assertEquals(HttpStatusCode.Forbidden, client.post("/api/devices/key") { writeHeaders(origin, member, memberCsrf) }.status)
            assertEquals(HttpStatusCode.Forbidden, client.post("/api/devices/key") { writeHeaders(origin, manager, "wrong") }.status)

            val listed = Json.parseToJsonElement(devices(manager).bodyAsText()).jsonArray.map { it.jsonObject }
            assertEquals(3, listed.size)
            val own = listed.single { it.getValue("current").jsonPrimitive.boolean }.getValue("id").jsonPrimitive.long
            assertEquals(HttpStatusCode.BadRequest, remove(own, manager, managerCsrf))
            assertEquals(HttpStatusCode.NotFound, remove(own, foreign, foreignCsrf))
            val memberId = listed.first().getValue("id").jsonPrimitive.long
            assertEquals(HttpStatusCode.Forbidden, remove(own, member, memberCsrf))
            assertEquals(HttpStatusCode.NoContent, remove(memberId, manager, managerCsrf))
            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/recipes") { header(HttpHeaders.Cookie, member) }.status)

            val again = usePairingKey(offer("Main household", manager = false), manager)
            assertEquals(true, again.jsonObject().getValue("managesDevices").jsonPrimitive.boolean)
            assertEquals(HttpStatusCode.Unauthorized, devices(manager).status)
        }
    }

    @Test
    fun `quantities at home belong to one household and range and follow the plan`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (cookie, csrf) = pair(database, "Main household")
            val (partner, partnerCsrf) = pair(database, "Main household")
            val (foreign, foreignCsrf) = pair(database, "Other household")
            val batch = planShopping(client, cookie, csrf, "2030-01-21")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")

            suspend fun changeBatch(version: Int, cookDate: String, portions: Int) = assertEquals(HttpStatusCode.OK,
                client.put("/api/batches/$batch") {
                    writeHeaders(origin, cookie, csrf)
                    setBody("""{"cookDate":"$cookDate","fixedYield":$portions,"version":$version}""")
                }.status)

            val pasta = shoppingLines(cookie, week).getValue("Pasta MASS")
            assertEquals(0, pasta.getValue("version").jsonPrimitive.int)
            val saved = saveAtHome(cookie, csrf, week, pasta, amount("0.3", "KG"))
            assertEquals(HttpStatusCode.OK, saved.status)
            val expected = JsonObject(pasta + mapOf("atHome" to amount("0.3", "KG"), "toBuy" to amount("500", "G"), "version" to JsonPrimitive(1)))
            assertEquals(expected, saved.jsonObject())
            assertEquals(expected, shoppingLines(partner, week).getValue("Pasta MASS"))
            assertEquals(JsonNull, shoppingLines(cookie, week).getValue("Onion COUNT").getValue("atHome"))
            assertEquals(JsonNull, shoppingLines(cookie, week.copy(end = "2030-01-28")).getValue("Pasta MASS").getValue("atHome"))

            // The other household plans the same recipe, but has its own ingredients.
            planShopping(client, foreign, foreignCsrf, "2030-01-21")
            assertEquals(JsonNull, shoppingLines(foreign, week).getValue("Pasta MASS").getValue("atHome"))
            assertEquals(HttpStatusCode.NotFound, saveAtHome(foreign, foreignCsrf, week, expected, amount("1", "G")).status)
            assertEquals(HttpStatusCode.NotFound, haveEnough(foreign, foreignCsrf, week, expected).status)
            assertEquals(HttpStatusCode.Forbidden, saveAtHome(cookie, "wrong", week, expected, null).status)
            assertEquals(HttpStatusCode.Forbidden, saveAtHome(cookie, csrf, week, expected, null, "https://other.example").status)
            assertEquals(HttpStatusCode.Forbidden, haveEnough(cookie, "wrong", week, expected).status)

            for (atHome in listOf(amount("-1", "G"), amount("many", "G"), amount("1", "L"), amount("1", "COUNT"), amount("1", "POUND"))) {
                assertEquals(HttpStatusCode.BadRequest, saveAtHome(cookie, csrf, week, expected, atHome).status, "$atHome")
            }
            val missingKey = client.put("/api/shopping/at-home") {
                writeHeaders(origin, cookie, csrf)
                setBody(JsonObject(lineRequest(week, expected)).toString())
            }
            assertEquals(HttpStatusCode.BadRequest, missingKey.status)
            assertEquals(HttpStatusCode.BadRequest, saveAtHome(cookie, csrf, ShoppingWeek(week.end, week.start), expected, null).status)
            assertEquals(expected, shoppingLines(cookie, week).getValue("Pasta MASS"))

            changeBatch(1, "2030-01-21", 15)
            val grown = shoppingLines(cookie, week).getValue("Pasta MASS")
            assertEquals(amount("1", "KG"), grown.getValue("required"))
            assertEquals(amount("700", "G"), grown.getValue("toBuy"))
            changeBatch(2, "2030-02-04", 15)
            assertTrue(shoppingLines(cookie, week).isEmpty())
            assertEquals(HttpStatusCode.NotFound, saveAtHome(cookie, csrf, week, grown, null).status)
            changeBatch(3, "2030-01-21", 15)
            assertEquals(grown, shoppingLines(cookie, week).getValue("Pasta MASS"))

            // The partner still sees the quantity from before the plan changed.
            val creditedUnseen = haveEnough(partner, partnerCsrf, week, expected)
            assertEquals(HttpStatusCode.Conflict, creditedUnseen.status)
            assertEquals(grown, shoppingLines(cookie, week).getValue("Pasta MASS"))
            val credited = haveEnough(cookie, csrf, week, grown)
            assertEquals(HttpStatusCode.OK, credited.status)
            assertEquals(amount("1", "KG"), credited.jsonObject().getValue("atHome"))
            assertEquals(amount("0", "G"), credited.jsonObject().getValue("toBuy"))
            changeBatch(4, "2030-01-21", 18)
            assertEquals(amount("200", "G"), shoppingLines(cookie, week).getValue("Pasta MASS").getValue("toBuy"))

            // Five of twelve portions need 333 1/3 g. A credit saved as 333.334 g would later leave nothing to buy.
            changeBatch(5, "2030-01-21", 5)
            val fraction = haveEnough(cookie, csrf, week, shoppingLines(cookie, week).getValue("Pasta MASS")).jsonObject()
            assertEquals(amount("333.334", "G"), fraction.getValue("atHome"))
            assertEquals(amount("0", "G"), fraction.getValue("toBuy"))
            val recipes = client.get("/api/recipes") { header(HttpHeaders.Cookie, cookie) }.bodyAsText()
            val recipe = Json.parseToJsonElement(recipes).jsonArray.single().jsonObject
            assertEquals(HttpStatusCode.OK, client.put("/api/recipes/${recipe.long("id")}") {
                writeHeaders(origin, cookie, csrf)
                setBody("""{"name":"Bolognese","basePortions":12,"version":1,"ingredients":[{"name":"Pasta","quantity":"800.0004","unit":"G"}]}""")
            }.status)
            assertEquals(amount("1", "G"), shoppingLines(cookie, week).getValue("Pasta MASS").getValue("toBuy"))
        }
    }

    @Test
    fun `a stale quantity at home never replaces a newer one`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (cookie, csrf) = pair(database, "Main household")
            val (partner, partnerCsrf) = pair(database, "Main household")
            planShopping(client, cookie, csrf, "2030-01-21")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            val unsaved = shoppingLines(cookie, week).getValue("Pasta MASS")

            val first = saveAtHome(cookie, csrf, week, unsaved, amount("300", "G")).jsonObject()
            assertEquals(HttpStatusCode.Conflict, saveAtHome(partner, partnerCsrf, week, unsaved, amount("100", "G")).status)
            val cleared = saveAtHome(cookie, csrf, week, first, null).jsonObject()
            assertEquals(JsonNull, cleared.getValue("atHome"))
            assertEquals(amount("800", "G"), cleared.getValue("toBuy"))
            assertEquals(HttpStatusCode.Conflict, saveAtHome(partner, partnerCsrf, week, unsaved, amount("100", "G")).status)
            val again = saveAtHome(cookie, csrf, week, cleared, amount("0", "G")).jsonObject()
            assertEquals(3, again.getValue("version").jsonPrimitive.int)
            assertEquals(HttpStatusCode.Conflict, saveAtHome(partner, partnerCsrf, week, first, amount("100", "G")).status)
            assertEquals(HttpStatusCode.Conflict, haveEnough(partner, partnerCsrf, week, first).status)
            assertEquals(again, shoppingLines(partner, week).getValue("Pasta MASS"))

            // Each range is a new list, so the first saves also race to create it.
            for (day in 21..30) {
                val list = ShoppingWeek("2030-01-21", "2030-01-$day")
                if (list == week) continue
                val lines = shoppingLines(cookie, list)
                val created = coroutineScope {
                    listOf(
                        async { saveAtHome(cookie, csrf, list, lines.getValue("Pasta MASS"), amount("300", "G")) },
                        async { saveAtHome(partner, partnerCsrf, list, lines.getValue("Onion COUNT"), amount("1", "COUNT")) },
                    ).awaitAll()
                }
                assertEquals(listOf(HttpStatusCode.OK, HttpStatusCode.OK), created.map { it.status })

                val onionWeight = lines.getValue("Onion MASS")
                for (line in listOf(onionWeight, created.first().jsonObject())) {
                    val raced = coroutineScope {
                        listOf(cookie to csrf, partner to partnerCsrf).mapIndexed { index, (account, token) ->
                            async { saveAtHome(account, token, list, line, amount("${index + 1}", "G")) }
                        }.awaitAll()
                    }
                    assertEquals(listOf(HttpStatusCode.OK, HttpStatusCode.Conflict), raced.map { it.status }.sortedBy { it.value })
                    val winner = raced.single { it.status == HttpStatusCode.OK }.jsonObject()
                    assertTrue(winner in shoppingLines(cookie, list).values)
                }
            }

            val newList = ShoppingWeek("2030-01-20", "2030-01-21")
            val firstSaves = coroutineScope {
                listOf(cookie to csrf, partner to partnerCsrf).map { (account, token) ->
                    async { haveEnough(account, token, newList, unsaved) }
                }.awaitAll()
            }
            assertEquals(listOf(HttpStatusCode.OK, HttpStatusCode.Conflict), firstSaves.map { it.status }.sortedBy { it.value })
        }
    }

    @Test
    fun `a tick is shared by the devices of one household and range and follows the plan`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val partner = device(database, "Main household")
            val foreign = device(database, "Other household")
            val batch = parent.planShopping("2030-01-21")
            foreign.planShopping("2030-01-21")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            var version = 1
            suspend fun cookFor(portions: Int, cookDate: String = "2030-01-21") = assertEquals(HttpStatusCode.OK,
                parent.send(HttpMethod.Put, "/api/batches/$batch",
                    """{"cookDate":"$cookDate","fixedYield":$portions,"version":${version++}}""").status)
            suspend fun pasta(device: Device = parent, range: ShoppingWeek = week) = device.line(range, "Pasta MASS")

            val initial = pasta()
            assertFalse(initial.flag("ticked"))
            assertEquals(HttpStatusCode.OK, parent.tick(week, initial, ticked = false).status)
            val ticked = parent.tick(week, initial)
            assertEquals(HttpStatusCode.OK, ticked.status)
            assertEquals(JsonObject(initial + ("ticked" to JsonPrimitive(true))), ticked.jsonObject())
            assertEquals(ticked.jsonObject(), pasta(partner))
            assertEquals(HttpStatusCode.OK, partner.tick(week, initial).status)
            assertFalse(parent.line(week, "Onion MASS").flag("ticked"))
            assertFalse(pasta(range = week.copy(end = "2030-01-28")).flag("ticked"))
            assertFalse(pasta(foreign).flag("ticked"))

            cookFor(6)
            assertTrue(pasta().flag("ticked"))
            // A second tick of a smaller quantity does not forget that 800 g were bought.
            assertEquals(HttpStatusCode.OK, partner.tick(week, pasta()).status)
            cookFor(12)
            assertTrue(pasta().flag("ticked"))
            cookFor(15)
            val grown = pasta(partner)
            assertFalse(grown.flag("ticked"))

            // This device still shows 800 g, so the parent did not see that 1 kg is needed.
            assertEquals(HttpStatusCode.Conflict, parent.tick(week, initial).status)
            assertFalse(pasta().flag("ticked"))
            assertEquals(HttpStatusCode.OK, parent.tick(week, grown).status)
            cookFor(15, "2030-02-04")
            assertEquals(HttpStatusCode.NotFound, parent.tick(week, grown).status)
            assertEquals(HttpStatusCode.NotFound, parent.tick(week, grown, ticked = false).status)
            cookFor(15)
            assertTrue(pasta().flag("ticked"))

            // Unticking needs no current quantity.
            val unticked = partner.tick(week, initial, ticked = false)
            assertEquals(HttpStatusCode.OK, unticked.status)
            assertFalse(unticked.jsonObject().flag("ticked"))
            assertFalse(pasta().flag("ticked"))

            assertEquals(HttpStatusCode.NotFound, foreign.tick(week, grown).status)
            assertEquals(HttpStatusCode.Forbidden, Device(client, parent.cookie, "wrong").tick(week, grown).status)
            assertEquals(HttpStatusCode.BadRequest, parent.tick(ShoppingWeek(week.end, week.start), grown).status)
            assertFalse(pasta().flag("ticked"))
        }
    }

    @Test
    fun `a change of the quantity at home keeps or removes a tick by what is left to buy`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val batch = parent.planShopping("2030-01-21")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            suspend fun atHome(quantity: String): JsonObject {
                val line = parent.line(week, "Pasta MASS")
                val saved = parent.send(HttpMethod.Put, "/api/shopping/at-home",
                    JsonObject(lineRequest(week, line) + ("atHome" to amount(quantity, "G"))).toString())
                assertEquals(HttpStatusCode.OK, saved.status)
                return saved.jsonObject().also { assertEquals(it, parent.line(week, "Pasta MASS")) }
            }
            parent.tick(week, atHome("300"))
            assertTrue(atHome("300").flag("ticked"))
            assertTrue(atHome("400").flag("ticked"))
            assertFalse(atHome("399").flag("ticked"))
            assertTrue(atHome("400").flag("ticked"))

            // The pasta that was bought is now at home, so the tick does not cover it a second time.
            val credited = parent.send(HttpMethod.Post, "/api/shopping/have-enough", JsonObject(
                lineRequest(week, parent.line(week, "Pasta MASS")) + ("required" to amount("800", "G"))).toString()).jsonObject()
            assertTrue(credited.flag("ticked"))
            assertEquals(HttpStatusCode.OK, parent.send(HttpMethod.Put, "/api/batches/$batch",
                """{"cookDate":"2030-01-21","fixedYield":15,"version":1}""").status)
            val grown = parent.line(week, "Pasta MASS")
            assertEquals(amount("200", "G"), grown.getValue("toBuy"))
            assertFalse(grown.flag("ticked"))
        }
    }

    @Test
    fun `a tick covers the rounded quantity to buy also when it was saved before the rounding`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val batch = parent.planShopping("2030-01-21")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            var version = 1
            /** Changes the portions, which need a quarter of an onion each, and returns the line of the onions. */
            suspend fun cookFor(portions: Int): JsonObject {
                assertEquals(HttpStatusCode.OK, parent.send(HttpMethod.Put, "/api/batches/$batch",
                    """{"cookDate":"2030-01-21","fixedYield":$portions,"version":${version++}}""").status)
                return parent.line(week, "Onion COUNT")
            }

            val onions = cookFor(5)
            assertEquals(amount("1.25", "COUNT"), onions.getValue("required"))
            assertEquals(amount("2", "COUNT"), onions.getValue("toBuy"))
            val unrounded = JsonObject(onions + ("toBuy" to amount("1.25", "COUNT")))
            assertEquals(HttpStatusCode.Conflict, parent.tick(week, unrounded).status)
            assertEquals(HttpStatusCode.OK, parent.tick(week, onions).status)
            assertTrue(cookFor(7).flag("ticked"))
            val grown = cookFor(9)
            assertEquals(amount("3", "COUNT"), grown.getValue("toBuy"))
            assertFalse(grown.flag("ticked"))

            assertEquals(HttpStatusCode.OK, parent.tick(week, grown).status)
            database.query { exec("UPDATE shopping_list_ticks SET numerator = 5, denominator = 4") }
            assertFalse(parent.line(week, "Onion COUNT").flag("ticked"))
            assertTrue(cookFor(5).flag("ticked"))
        }
    }

    @Test
    fun `quick first writes on one list are all saved`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val phone = device(database, "Main household")
            val partner = device(database, "Main household")
            phone.planShopping("2030-01-21")
            // Each range is a new list, so the first writes also race to create it.
            for (day in 21..30) {
                val list = ShoppingWeek("2030-01-21", "2030-01-$day")
                val (pasta, onion, onionWeight) = listOf("Pasta MASS", "Onion COUNT", "Onion MASS").map { phone.line(list, it) }
                val responses = coroutineScope {
                    listOf(
                        async { phone.tick(list, pasta) }, async { phone.tick(list, onion) }, async { phone.tick(list, onionWeight) },
                        async { partner.tick(list, pasta) }, async { partner.addItem(list, "Milk", section = "Dairy") },
                        async { phone.addItem(list, "Soap", section = "dairy") },
                    ).awaitAll()
                }
                assertEquals(List(4) { HttpStatusCode.OK } + List(2) { HttpStatusCode.Created }, responses.map { it.status })
                val saved = partner.shopping(list)
                assertTrue(saved.objects("ingredients").all { it.flag("ticked") })
                assertEquals(setOf("Milk", "Soap"), saved.objects("items").map { it.text("name") }.toSet())
                assertEquals(1, saved.objects("items").map { it.text("section") }.toSet().size)
            }
        }
    }

    @Test
    fun `added items are edited ticked and removed apart from the plan`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val partner = device(database, "Main household")
            val foreign = device(database, "Other household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            suspend fun edit(device: Device, item: JsonObject, name: String, amount: JsonObject?, section: String? = null, sectionChanged: Boolean = true) =
                device.send(HttpMethod.Put, "/api/shopping/items/${item["id"]}", buildJsonObject {
                    put("name", name)
                    put("amount", amount ?: JsonNull)
                    put("section", section)
                    put("sectionChanged", sectionChanged)
                    put("version", item.getValue("version"))
                }.toString())
            suspend fun tick(device: Device, item: JsonObject, ticked: Boolean) =
                device.send(HttpMethod.Put, "/api/shopping/items/${item["id"]}/tick", """{"ticked":$ticked}""")
            suspend fun remove(device: Device, item: JsonObject) =
                device.send(HttpMethod.Delete, "/api/shopping/items/${item["id"]}?version=${item["version"]}", "")

            val created = parent.addItem(week, " Milk ", amount("1.50", "L"), "Dairy")
            assertEquals(HttpStatusCode.Created, created.status)
            val milk = created.jsonObject()
            assertEquals(JsonObject(mapOf("id" to milk.getValue("id"), "name" to JsonPrimitive("Milk"), "amount" to amount("1.5", "L"),
                "section" to JsonPrimitive("Dairy"), "ticked" to JsonPrimitive(false), "version" to JsonPrimitive(1), "group" to JsonPrimitive("Dairy"))), milk)
            val soap = parent.addItem(week, "Dish soap").jsonObject()
            assertEquals(listOf<JsonElement>(JsonNull, JsonNull), listOf(soap["amount"], soap["section"]))
            assertEquals(listOf(milk, soap), partner.shopping(week).objects("items"))
            assertTrue(parent.shopping(week.copy(end = "2030-01-28")).objects("items").isEmpty())
            assertTrue(foreign.shopping(week).objects("items").isEmpty())

            // The partner ticks the item while the form of the parent is open.
            val tickedMilk = tick(partner, milk, true)
            assertEquals(HttpStatusCode.OK, tickedMilk.status)
            assertEquals(JsonObject(milk + ("ticked" to JsonPrimitive(true))), tickedMilk.jsonObject())
            val edited = edit(parent, milk, "Oat milk", null)
            assertEquals(HttpStatusCode.OK, edited.status)
            val oatMilk = edited.jsonObject()
            assertEquals(JsonObject(milk + mapOf("name" to JsonPrimitive("Oat milk"), "amount" to JsonNull, "section" to JsonNull,
                "ticked" to JsonPrimitive(true), "version" to JsonPrimitive(2), "group" to JsonPrimitive("Drinks"))), oatMilk)
            assertEquals(HttpStatusCode.Conflict, edit(partner, milk, "Soy milk", null).status)
            assertEquals(HttpStatusCode.Conflict, remove(partner, milk).status)

            val batch = parent.planShopping("2030-01-21")
            assertEquals(listOf(oatMilk, soap), parent.shopping(week).objects("items"))
            assertEquals(HttpStatusCode.OK, parent.send(HttpMethod.Put, "/api/batches/$batch",
                """{"cookDate":"2030-02-04","fixedYield":null,"version":1}""").status)
            assertTrue(parent.shopping(week).objects("ingredients").isEmpty())
            assertEquals(listOf(oatMilk, soap), parent.shopping(week).objects("items"))

            assertEquals(HttpStatusCode.NotFound, edit(foreign, oatMilk, "Mine", null).status)
            assertEquals(HttpStatusCode.NotFound, tick(foreign, oatMilk, false).status)
            assertEquals(HttpStatusCode.NotFound, remove(foreign, oatMilk).status)
            val forged = Device(client, parent.cookie, "wrong")
            for (response in listOf(forged.addItem(week, "Forged"), edit(forged, oatMilk, "Forged", null), tick(forged, oatMilk, false),
                remove(forged, oatMilk))) assertEquals(HttpStatusCode.Forbidden, response.status)

            for (name in listOf("", "  ", "a".repeat(121), "a\nb")) {
                assertEquals(HttpStatusCode.BadRequest, parent.addItem(week, name).status, name)
                assertEquals(HttpStatusCode.BadRequest, edit(parent, oatMilk, name, null).status, name)
            }
            for (invalid in listOf(amount("0", "G"), amount("-1", "G"), amount("1,5", "L"), amount("0.1234567", "L"), amount("1", "POUND"))) {
                assertEquals(HttpStatusCode.BadRequest, parent.addItem(week, "Milk", invalid).status, "$invalid")
                assertEquals(HttpStatusCode.BadRequest, edit(parent, oatMilk, "Milk", invalid).status, "$invalid")
            }
            assertEquals(HttpStatusCode.BadRequest, parent.addItem(week, "Milk", section = " ").status)
            assertEquals(HttpStatusCode.BadRequest, parent.addItem(ShoppingWeek(week.end, week.start), "Milk").status)
            assertEquals(HttpStatusCode.BadRequest, parent.send(HttpMethod.Post, "/api/shopping/items",
                """{"start":"${week.start}","end":"${week.end}","name":"Milk","section":null}""").status)
            assertEquals(HttpStatusCode.BadRequest,
                parent.send(HttpMethod.Delete, "/api/shopping/items/${oatMilk["id"]}", "").status)
            assertEquals(listOf(oatMilk, soap), parent.shopping(week).objects("items"))

            assertFalse(tick(parent, oatMilk, false).jsonObject().flag("ticked"))
            assertEquals(HttpStatusCode.NoContent, remove(partner, oatMilk).status)
            assertEquals(listOf(soap), parent.shopping(week).objects("items"))
            assertEquals(HttpStatusCode.NotFound, edit(parent, oatMilk, "Milk", null).status)
            assertEquals(HttpStatusCode.NotFound, tick(parent, oatMilk, true).status)
            assertEquals(HttpStatusCode.NotFound, remove(parent, oatMilk).status)

            // Another device corrects the spelling. A form with the old one renames the section only if the parent changed it.
            val butter = parent.addItem(week, "Butter", section = "DAIRY").jsonObject()
            assertEquals("Dairy", partner.addItem(week, "Cream", section = "Dairy").jsonObject().text("section"))
            val salted = edit(parent, butter, "Salted butter", null, "DAIRY", sectionChanged = false).jsonObject()
            assertEquals(listOf("Salted butter", "Dairy"), listOf(salted.text("name"), salted.text("section")))
            assertEquals("dairy", edit(parent, salted, "Butter", null, "dairy").jsonObject().text("section"))
        }
    }

    @Test
    fun `an outdated edit never replaces a newer name or role of a member`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val partner = device(database, "Main household")
            val foreign = device(database, "Other household")
            val id = parent.member("Alex")
            suspend fun edit(device: Device, name: String, role: String, previous: String) = device.send(HttpMethod.Put, "/api/members/$id",
                """{"name":"$name","role":"$role","previous":$previous}""").status

            val first = """{"name":"Alex","role":"ADULT"}"""
            assertEquals(HttpStatusCode.OK, edit(parent, "Sasha", "ADULT", first))
            assertEquals(HttpStatusCode.Conflict, edit(partner, "Alexis", "ADULT", first))
            val second = """{"name":"Sasha","role":"ADULT"}"""
            assertEquals(HttpStatusCode.OK, edit(parent, "Sasha", "CHILD", second))
            assertEquals(HttpStatusCode.Conflict, edit(partner, "Alexis", "ADULT", second))
            val latest = """{"name":"Sasha","role":"CHILD"}"""
            assertEquals(HttpStatusCode.NotFound, edit(foreign, "Theirs", "ADULT", latest))
            // A page from before the check does not send the member that it saw.
            assertEquals(HttpStatusCode.BadRequest,
                partner.send(HttpMethod.Put, "/api/members/$id", """{"name":"Alexis","role":"ADULT"}""").status)
            assertEquals("""[{"id":$id,"name":"Sasha","role":"CHILD"}]""", partner.get("/api/members").bodyAsText())
        }
    }

    @Test
    fun `the section of an ingredient is remembered and private to its household`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val partner = device(database, "Main household")
            val foreign = device(database, "Other household")
            parent.planShopping("2030-01-21")
            foreign.planShopping("2030-01-21")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            val longer = ShoppingWeek("2030-01-14", "2030-01-27")
            suspend fun current(line: JsonObject) = parent.line(week, "${line.text("name")} ${line.text("family")}").getValue("section")
            suspend fun assign(device: Device, line: JsonObject, section: String?, previous: JsonElement? = null) =
                device.send(HttpMethod.Put, "/api/ingredients/${line["ingredientId"]}/section", buildJsonObject {
                    put("section", section)
                    put("previous", previous ?: current(line))
                }.toString())
            /** The sections that are not a fixed type. */
            suspend fun Device.sections() = shopping(week).getValue("sections").jsonArray.map { it.jsonPrimitive.content } -
                FoodType.entries.map { it.label }.toSet()
            suspend fun section(device: Device, name: String, range: ShoppingWeek = week) = device.line(range, name)["section"]

            val onion = parent.line(week, "Onion COUNT")
            val pasta = parent.line(week, "Pasta MASS")
            assertEquals(JsonNull, onion["section"])
            val assigned = assign(parent, onion, " Légumes ")
            assertEquals(HttpStatusCode.OK, assigned.status)
            assertEquals("""{"section":"Légumes"}""", assigned.bodyAsText())
            for (name in listOf("Onion COUNT", "Onion MASS")) assertEquals(JsonPrimitive("Légumes"), section(partner, name, longer))
            assertEquals(JsonNull, section(foreign, "Onion COUNT"))
            assertEquals(emptyList(), foreign.sections())

            // Another case, and the decomposed form of the accent.
            assertEquals("le\u0301GUMES", assign(partner, pasta, "le\u0301GUMES").jsonObject().text("section"))
            // The latest spelling renames the section, so a parent can correct it.
            assertEquals("Légumes", parent.addItem(week, "Leeks", section = "Légumes").jsonObject().text("section"))
            assertEquals(JsonPrimitive("Légumes"), section(partner, "Pasta MASS"))
            assertEquals(listOf("Légumes"), parent.sections())

            // A later recipe with the same ingredient uses the same catalog entry.
            val recipe = parent.recipe("Onion soup", "ONION")
            val diner = parent.member("Max")
            parent.meal(MealDraft("2030-03-04", MealSlot.DINNER, recipe, listOf(diner), newCookDate = "2030-03-04"))
            val later = ShoppingWeek("2030-03-04", "2030-03-10")
            assertEquals(JsonPrimitive("Légumes"), section(parent, "Onion MASS", later))
            assertEquals(HttpStatusCode.OK, parent.send(HttpMethod.Put, "/api/recipes/$recipe",
                """{"name":"Soup","basePortions":10,"version":1,"ingredients":[{"name":"onion","quantity":"2","unit":"KG"}]}""").status)
            assertEquals(JsonPrimitive("Légumes"), section(parent, "Onion MASS", later))

            assertEquals(HttpStatusCode.OK, assign(parent, pasta, "Dry food").status)
            assertEquals(listOf("Dry food", "Légumes"), parent.sections())
            assertEquals("""{"section":null}""", assign(parent, pasta, null).bodyAsText())
            assertEquals(JsonNull, section(partner, "Pasta MASS"))
            assertEquals(listOf("Légumes"), parent.sections())

            assertEquals(HttpStatusCode.NotFound, assign(foreign, onion, "Theirs").status)
            assertEquals(HttpStatusCode.NotFound, assign(foreign, onion, null).status)
            assertEquals(HttpStatusCode.Forbidden, assign(Device(client, parent.cookie, "wrong"), onion, null).status)
            for (name in listOf("", " ", "a".repeat(121))) assertEquals(HttpStatusCode.BadRequest, assign(parent, onion, name).status)
            for (body in listOf("{}", """{"section":null}""")) assertEquals(HttpStatusCode.BadRequest,
                parent.send(HttpMethod.Put, "/api/ingredients/${onion["ingredientId"]}/section", body).status)
            assertEquals(JsonPrimitive("Légumes"), section(parent, "Onion COUNT"))

            // A form that shows an earlier section, an earlier spelling, or none cannot replace the newer one.
            for (seen in listOf(JsonNull, JsonPrimitive("Dairy"), JsonPrimitive("légumes"))) {
                assertEquals(HttpStatusCode.Conflict, assign(partner, onion, "Frozen", previous = seen).status)
                assertEquals(HttpStatusCode.Conflict, assign(partner, onion, null, previous = seen).status)
            }
            assertEquals(JsonPrimitive("Légumes"), section(parent, "Onion COUNT"))
            val statuses = coroutineScope {
                listOf(parent to "Frozen", partner to "Bakery")
                    .map { (device, name) -> async { assign(device, onion, name, previous = JsonPrimitive("Légumes")).status } }.awaitAll()
            }
            assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.Conflict), statuses.toSet())
            assertEquals(emptyList(), foreign.sections())
        }
    }

    @Test
    fun `the list groups by name until a parent chooses a section`() = withHouseholds { database ->
        // Rows as an earlier release left them: one without a section, and one with a section that a parent chose.
        transaction(database) {
            val household = Households.select(Households.id).where { Households.name eq "Main household" }.single()[Households.id]
            for (ingredient in listOf("Carotte" to null, "Riz" to sectionId(household, "Placard"))) Ingredients.insert {
                it[householdId] = household
                it[name] = ingredient.first
                it[canonicalName] = catalogKey(ingredient.first)
                it[sectionId] = ingredient.second
            }
        }
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val foreign = device(database, "Other household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            for (device in listOf(parent, foreign)) {
                val diner = device.member("Max")
                for ((name, slot) in listOf("Carotte" to MealSlot.LUNCH, "Riz" to MealSlot.DINNER)) device.meal(
                    MealDraft(week.start, slot, device.recipe(name), listOf(diner), newCookDate = week.start))
            }
            suspend fun entry(device: Device, name: String) =
                (device.shopping(week).objects("ingredients") + device.shopping(week).objects("items")).single { it.text("name") == name }
            suspend fun group(device: Device, name: String) = entry(device, name).text("group")
            suspend fun choose(name: String, section: String?) = parent.send(HttpMethod.Put,
                "/api/ingredients/${entry(parent, name)["ingredientId"]}/section", buildJsonObject {
                    put("section", section)
                    put("previous", entry(parent, name).getValue("section"))
                }.toString()).status

            assertEquals(listOf("Fruit and vegetables", "Placard"), listOf(group(parent, "Carotte"), group(parent, "Riz")))
            assertEquals("Pasta, rice and grains", group(foreign, "Riz"))
            // Other is a choice like any other. An empty one gives the ingredient back to the application.
            assertEquals(HttpStatusCode.OK, choose("Carotte", "Other"))
            assertEquals(JsonPrimitive("Other"), entry(parent, "Carotte")["section"])
            assertEquals(listOf("Other", "Fruit and vegetables"), listOf(group(parent, "Carotte"), group(foreign, "Carotte")))
            assertEquals(HttpStatusCode.OK, choose("Carotte", null))
            assertEquals("Fruit and vegetables", group(parent, "Carotte"))
            // A fixed type keeps its own spelling, so that it is never two groups.
            assertEquals(HttpStatusCode.OK, choose("Riz", "frozen FOOD"))
            assertEquals("Frozen food", group(parent, "Riz"))

            val soap = parent.addItem(week, "Dish soap").jsonObject()
            assertEquals(listOf(JsonNull, JsonPrimitive("Household products")), listOf(soap["section"], soap["group"]))
            assertEquals("Cleaning", parent.addItem(week, "Sponge", section = "Cleaning").jsonObject().text("group"))
            val groups = FoodType.entries.map { it.label }
            assertEquals(groups.dropLast(1) + "Cleaning" + "Other", parent.shopping(week).getValue("sections").jsonArray.map { it.jsonPrimitive.content })
            assertEquals(groups, foreign.shopping(week).getValue("sections").jsonArray.map { it.jsonPrimitive.content })
        }
    }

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

    /** The clock is late on Tuesday in UTC, and already Wednesday 16 January 2030 in Paris. */
    private val historyCalendar = PlannerCalendar(ZoneId.of("Europe/Paris"), Clock.fixed(Instant.parse("2030-01-15T23:30:00Z"), ZoneOffset.UTC))

    @Test
    fun `the recipe history starts with the recipe eaten longest ago and shows the nearest later date`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin), historyCalendar) }
            val device = device(database, "Main household")
            assertEquals("""{"today":"2030-01-16","recipes":[]}""", device.get("/api/planner/recipes").bodyAsText())

            val diner = device.member("Lou")
            suspend fun recipe(name: String, vararg dates: String) = device.recipe(name).also { id ->
                for (date in dates) device.meal(MealDraft(date, MealSlot.DINNER, id, listOf(diner)))
            }
            recipe("Waffles")
            recipe("Omelette")
            recipe("Tacos", "2030-01-17")
            recipe("Rice", "2030-01-16")
            recipe("Soup", "2029-12-12", "2030-01-02", "2029-11-01", "2030-02-20", "2030-01-30", "2030-03-01")
            recipe("Zucchini", "2029-12-12")
            val firstPasta = recipe("Pasta", "2029-12-12")
            val secondPasta = recipe("Pasta", "2029-12-12")
            recipe("Curry", "2028-06-01")

            val history = device.history()
            assertEquals(listOf(
                Triple("Curry", "2028-06-01", null),
                Triple("Pasta", "2029-12-12", null),
                Triple("Pasta", "2029-12-12", null),
                Triple("Zucchini", "2029-12-12", null),
                Triple("Soup", "2030-01-02", "2030-01-30"),
                Triple("Rice", "2030-01-16", null),
                Triple("Omelette", null, null),
                Triple("Tacos", null, "2030-01-17"),
                Triple("Waffles", null, null),
            ), history.map { it.uses() })
            assertEquals(listOf(firstPasta, secondPasta), history.filter { it.text("name") == "Pasta" }.map { it.long("id") })
        }
    }

    @Test
    fun `the recipe history counts the meals of planned and cooked batches on the meal date`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin), historyCalendar) }
            val device = device(database, "Main household")
            val diner = device.member("Lou")
            /** Cooks on Monday 7 January and serves on Wednesday, then on the later dates. */
            suspend fun batch(recipe: Long, vararg later: String): Long {
                val batch = device.meal(MealDraft("2030-01-09", MealSlot.DINNER, recipe, listOf(diner), newCookDate = "2030-01-07")).long("batchId")
                for (date in later) device.meal(MealDraft(date, MealSlot.LUNCH, dinerIds = listOf(diner), batchId = batch))
                return batch
            }
            val planned = device.recipe("Planned")
            batch(planned)
            val cooked = device.recipe("Cooked")
            device.cook(batch(cooked, "2030-01-18", "2030-01-10"), 4)
            val mixed = device.recipe("Mixed")
            device.cook(batch(mixed), 4)
            batch(mixed, "2030-01-20")
            device.meal(MealDraft("2030-01-14", MealSlot.LUNCH, mixed, listOf(diner)))
            device.meal(MealDraft("2030-01-19", MealSlot.LUNCH, mixed, listOf(diner)))
            // A recorded source keeps the history of a renamed recipe, although another recipe takes its old name.
            assertEquals(HttpStatusCode.OK, device.send(HttpMethod.Put, "/api/recipes/$cooked",
                """{"name":"Renamed","basePortions":10,"ingredients":[{"name":"Leek","quantity":"1"}],"version":1}""").status)
            device.recipe("Cooked")

            assertEquals(listOf(
                Triple("Planned", "2030-01-09", null),
                Triple("Renamed", "2030-01-10", "2030-01-18"),
                Triple("Mixed", "2030-01-14", "2030-01-19"),
                Triple("Cooked", null, null),
            ), device.history().map { it.uses() })
        }
    }

    @Test
    fun `the recipe history matches older cooked batches by name inside one household`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin), historyCalendar) }
            val device = device(database, "Main household")
            val other = device(database, "Other household")
            val diner = device.member("Lou")
            val pasta = device.recipe("Pasta")
            val soup = device.recipe("Soup")
            for ((recipe, date) in listOf(pasta to "2030-01-08", soup to "2030-01-09")) {
                device.cook(device.meal(MealDraft(date, MealSlot.DINNER, recipe, listOf(diner), newCookDate = "2030-01-07")).long("batchId"), 4)
            }
            database.query { exec("UPDATE cooking_batches SET source_recipe_id = NULL") }
            assertEquals(HttpStatusCode.OK, device.send(HttpMethod.Put, "/api/recipes/$soup",
                """{"name":"Leek soup","basePortions":10,"ingredients":[{"name":"Leek","quantity":"1"}],"version":1}""").status)
            other.recipe("Soup")
            other.recipe("Pasta")

            assertEquals(listOf(Triple("Pasta", "2030-01-08", null), Triple("Leek soup", null, null)), device.history().map { it.uses() })
            assertEquals(listOf(Triple("Pasta", null, null), Triple("Soup", null, null)), other.history().map { it.uses() })
            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/planner/recipes").status)
        }
    }

    @Test
    fun `the first day of the week is shared by one household and an outdated save is refused`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val partner = device(database, "Main household")
            val other = device(database, "Other household")
            for (each in listOf(device, partner, other)) assertEquals("MONDAY", each.weekStartsOn())

            val saved = device.startWeek("SUNDAY", "MONDAY")
            assertEquals(HttpStatusCode.OK, saved.status)
            assertEquals("""{"weekStartsOn":"SUNDAY"}""", saved.bodyAsText())
            assertEquals("SUNDAY", partner.weekStartsOn())
            assertEquals("MONDAY", other.weekStartsOn())

            val outdated = partner.startWeek("SATURDAY", "MONDAY")
            assertEquals(HttpStatusCode.Conflict, outdated.status)
            assertContains(outdated.bodyAsText(), "The first day of the week changed on another device")
            assertEquals("SUNDAY", device.weekStartsOn())
            val statuses = coroutineScope {
                awaitAll(async { device.startWeek("TUESDAY", "SUNDAY").status }, async { partner.startWeek("FRIDAY", "SUNDAY").status })
            }
            assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.Conflict), statuses.toSet())

            val current = device.weekStartsOn()
            for (body in listOf("""{"weekStartsOn":"SOMEDAY","previous":"$current"}""", """{"weekStartsOn":"MONDAY"}""")) {
                assertEquals(HttpStatusCode.BadRequest, device.send(HttpMethod.Put, "/api/household/settings", body).status)
            }
            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/household/settings").status)
            val forged = client.put("/api/household/settings") {
                writeHeaders(origin, device.cookie, "wrong")
                setBody("""{"weekStartsOn":"MONDAY","previous":"$current"}""")
            }
            assertEquals(HttpStatusCode.Forbidden, forged.status)
            assertEquals(current, partner.weekStartsOn())
        }
    }

    @Test
    fun `the planner the cooking schedule and the shopping list start on the day of their household`() = withHouseholds { database ->
        testApplication {
            val calendar = PlannerCalendar(clock = Clock.fixed(Instant.parse("2027-01-03T10:00:00Z"), ZoneOffset.UTC))
            application { module(database, WebAccess(origin), calendar) }
            val device = device(database, "Main household")
            val other = device(database, "Other household")
            assertEquals(HttpStatusCode.OK, device.startWeek("SUNDAY", "MONDAY").status)

            for ((each, start, end) in listOf(Triple(device, "2027-01-03", "2027-01-09"), Triple(other, "2026-12-28", "2027-01-03"))) {
                for (path in listOf("planner", "batches")) {
                    val current = each.get("/api/$path").jsonObject()
                    assertEquals(start, current.text("weekStart"))
                    assertEquals("2027-01-03", current.text("today"))
                    assertEquals(start, each.get("/api/$path?week=$end").jsonObject().text("weekStart"))
                }
                val list = each.get("/api/shopping").jsonObject()
                assertEquals(start to end, list.text("start") to list.text("end"))
            }

            // The Sunday belongs to the new week, and the Saturday before it does not.
            val pasta = device.recipe("Pasta")
            val diner = device.member("Lou")
            for (date in listOf("2027-01-02", "2027-01-03", "2027-01-09", "2027-01-10")) {
                device.meal(MealDraft(date, MealSlot.DINNER, pasta, listOf(diner), newCookDate = date))
            }
            val expected = listOf("2027-01-03", "2027-01-09")
            assertEquals(expected, device.week("2027-01-05").map { it.text("date") })
            assertEquals(expected, device.batches("2027-01-05").map { it.text("cookDate") })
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

    @Test
    fun `another first day of the week changes no meal batch or shopping list`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val device = device(database, "Main household")
            val week = ShoppingWeek("2030-01-07", "2030-01-13")
            val batch = device.planShopping("2030-01-13")
            assertEquals(HttpStatusCode.OK, device.tick(week, device.line(week, "Pasta MASS")).status)
            assertEquals(HttpStatusCode.Created, device.addItem(week, "Napkins").status)
            suspend fun saved() = listOf(device.week("2030-01-13").toString(), device.batch(batch).toString(), device.shopping(week).toString())
            val before = saved()
            assertTrue(device.line(week, "Pasta MASS").flag("ticked"))

            assertEquals(HttpStatusCode.OK, device.startWeek("SUNDAY", "MONDAY").status)
            assertEquals(before, saved())
            // The week from that Sunday has another list, which has none of these entries.
            val next = ShoppingWeek("2030-01-13", "2030-01-19")
            assertFalse(device.line(next, "Pasta MASS").flag("ticked"))
            assertTrue(device.shopping(next).objects("items").isEmpty())
        }
    }

    @Test
    fun `an older household starts its week on Monday and the previous release can still add one`() = withSchema { source, migrate ->
        migrate("11")
        source.connection.use { connection ->
            connection.createStatement().use { it.execute("INSERT INTO households (name) VALUES ('Older')") }
            migrate("latest")
            connection.createStatement().use { statement ->
                statement.execute("INSERT INTO households (name) VALUES ('Newer')")
                val rows = statement.executeQuery("SELECT name, week_starts_on FROM households ORDER BY id")
                val days = buildList { while (rows.next()) add(rows.getString(1) to rows.getString(2)) }
                assertEquals(listOf("Older" to "MONDAY", "Newer" to "MONDAY"), days)
            }
        }
    }

    @Test
    fun `the order of the groups and entries is shared by one household and all its lists`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val partner = device(database, "Main household")
            val foreign = device(database, "Other household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            val longer = ShoppingWeek("2030-01-14", "2030-01-27")
            val empty = ShoppingWeek("2030-05-06", "2030-05-12")
            for (each in listOf(parent, foreign)) each.planShopping("2030-01-21")
            val types = FoodType.entries.map { it.label }
            val untouched = foreign.shopping(week)
            assertEquals(types, untouched.sections())
            assertEquals("""{"version":0,"entries":[],"atEnd":[]}""", untouched.order().toString())

            // Ticks, quantities, and amounts at home stay as they are.
            val onion = parent.line(week, "Onion COUNT")
            assertEquals(HttpStatusCode.OK, parent.tick(week, onion).status)
            assertEquals(HttpStatusCode.OK, parent.send(HttpMethod.Put, "/api/shopping/at-home",
                JsonObject(lineRequest(week, parent.line(week, "Pasta MASS")) + ("atHome" to amount("100", "G"))).toString()).status)
            val leeks = item(parent.addItem(week, "Leeks").jsonObject())
            val before = parent.shopping(week)

            assertEquals(HttpStatusCode.NoContent,
                parent.moveGroup("Pasta, rice and grains", listOf("Pasta, rice and grains", "Fruit and vegetables"), 0).status)
            assertEquals(HttpStatusCode.NoContent,
                parent.moveEntry("fruit and VEGETABLES", ingredient(onion), listOf(leeks, ingredient(onion)), 1).status)
            val after = partner.shopping(week)
            assertEquals(before.objects("ingredients") + before.objects("items"), after.objects("ingredients") + after.objects("items"))
            assertEquals(listOf(types[4], types[0]) + (types - types[4] - types[0]), after.sections())
            // Both lines of the onion have one entry.
            assertEquals(listOf(leeks, ingredient(onion)), after.places("entries"))
            assertEquals(2, after.order().long("version"))

            // An added item has a place only in its own list, and an ingredient has one in every list that contains it.
            assertEquals(listOf(ingredient(onion)), partner.shopping(longer).places("entries"))
            assertEquals(after.sections(), partner.shopping(longer).sections())
            assertEquals(emptyList(), partner.shopping(empty).places("entries"))
            assertEquals(untouched, foreign.shopping(week))

            // A move in a list without the onion keeps its place.
            val pear = item(parent.addItem(empty, "Pear").jsonObject())
            val apple = item(parent.addItem(empty, "Apple").jsonObject())
            assertEquals(HttpStatusCode.NoContent, parent.moveEntry(types[0], pear, listOf(pear, apple), 2).status)
            assertEquals(listOf(pear), parent.shopping(empty).places("entries"))
            assertEquals(listOf(leeks, ingredient(onion)), parent.shopping(week).places("entries"))

            assertEquals(HttpStatusCode.NoContent,
                parent.send(HttpMethod.Delete, "/api/shopping/items/${leeks["id"]}?version=1", "").status)
            assertEquals(listOf(ingredient(onion)), parent.shopping(week).places("entries"))
        }
    }

    @Test
    fun `an outdated foreign or invalid move of the shopping order changes nothing`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val partner = device(database, "Main household")
            val foreign = device(database, "Other household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            val leeks = item(parent.addItem(week, "Leeks").jsonObject())
            val pear = item(parent.addItem(week, "Pear").jsonObject())
            val theirs = item(foreign.addItem(week, "Leeks").jsonObject())
            foreign.planShopping("2030-01-21")
            val theirOnion = ingredient(foreign.line(week, "Onion COUNT"))
            val produce = "Fruit and vegetables"

            assertEquals(HttpStatusCode.NoContent, parent.moveEntry(produce, pear, listOf(pear, leeks), 0).status)
            val saved = parent.shopping(week)
            val outdated = listOf(partner.moveEntry(produce, leeks, listOf(leeks, pear), 0), partner.moveGroup("Other", listOf("Other", produce), 0),
                partner.defaultOrder(0))
            for (response in outdated) {
                assertEquals(HttpStatusCode.Conflict, response.status)
                assertContains(response.bodyAsText(), "The order changed on another device. Reload the list.")
            }

            for (moved in listOf(theirs, theirOnion)) {
                val refused = parent.moveEntry(produce, moved, listOf(moved, pear, leeks), 1)
                assertEquals(HttpStatusCode.NotFound, refused.status)
                assertContains(refused.bodyAsText(), "This item is no longer on the shopping list.")
            }
            for (response in listOf(parent.moveGroup("Unknown", listOf("Unknown", produce), 1), parent.moveEntry("Unknown", pear, listOf(pear), 1))) {
                assertEquals(HttpStatusCode.NotFound, response.status)
                assertContains(response.bodyAsText(), "This group is no longer on the shopping list.")
            }
            val forged = Device(client, parent.cookie, "wrong")
            for (response in listOf(forged.moveEntry(produce, leeks, listOf(leeks, pear), 1), forged.moveGroup(produce, listOf(produce), 1),
                forged.defaultOrder(1))) assertEquals(HttpStatusCode.Forbidden, response.status)
            for (response in listOf(
                parent.moveEntry(produce, leeks, listOf(leeks, pear, leeks), 1), parent.moveEntry(produce, leeks, listOf(pear), 1),
                parent.moveGroup("Other", listOf("Other", produce, "OTHER"), 1), parent.moveGroup("Other", listOf(produce), 1),
                parent.send(HttpMethod.Delete, "/api/shopping/order", ""), parent.send(HttpMethod.Delete, "/api/shopping/order?version=x", ""),
            )) assertEquals(HttpStatusCode.BadRequest, response.status)
            assertEquals(saved, partner.shopping(week))

            // An entry or a group of someone else is ignored when it only stands beside the moved one.
            assertEquals(HttpStatusCode.NoContent, parent.moveEntry(produce, leeks, listOf(theirs, theirOnion, leeks, pear), 1).status)
            assertEquals(listOf(leeks, pear), parent.shopping(week).places("entries"))
            assertEquals(HttpStatusCode.NoContent, parent.moveGroup("Drinks", listOf("Unknown", "Drinks", produce), 2).status)
            assertEquals(listOf("Drinks", produce), parent.shopping(week).sections().take(2))
            assertEquals(listOf("drinks", catalogKey(produce)), transaction(database) { orderedGroups(householdId("Main household")) })
            assertEquals(emptyList(), foreign.shopping(week).places("entries"))

            repeat(5) {
                val version = parent.orderVersion(week)
                val statuses = coroutineScope {
                    listOf(async { parent.moveEntry(produce, pear, listOf(pear, leeks), version).status },
                        async { partner.moveEntry(produce, leeks, listOf(leeks, pear), version).status }).awaitAll()
                }
                assertEquals(setOf(HttpStatusCode.NoContent, HttpStatusCode.Conflict), statuses.toSet())
                assertEquals(version + 1, parent.orderVersion(week))
            }
        }
    }

    @Test
    fun `an entry that changes group is last in its new group until a parent moves it`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            parent.planShopping("2030-01-21")
            suspend fun line(name: String) = parent.line(week, name)
            suspend fun itemNamed(name: String) = parent.shopping(week).objects("items").single { it.text("name") == name }
            suspend fun atEnd() = parent.shopping(week).places("atEnd")
            suspend fun entries() = parent.shopping(week).places("entries")
            val onion = ingredient(line("Onion COUNT"))
            val pasta = ingredient(line("Pasta MASS"))
            val milk = item(parent.addItem(week, "Milk").jsonObject())
            val bread = item(parent.addItem(week, "Bread").jsonObject())
            assertEquals(0, parent.orderVersion(week))

            // An entry that nobody moved, by section and by name. The second one comes after the first one.
            assertEquals(HttpStatusCode.OK, parent.chooseSection(line("Onion COUNT"), "Drinks").status)
            assertEquals(1, parent.orderVersion(week))
            assertEquals(HttpStatusCode.OK, parent.editItem(itemNamed("Milk"), "Apple juice").status)
            assertEquals(listOf(onion, milk), atEnd())
            assertEquals(HttpStatusCode.OK, parent.editItem(itemNamed("Bread"), section = "Drinks").status)
            assertEquals(HttpStatusCode.OK, parent.chooseSection(line("Pasta MASS"), "Drinks").status)
            assertEquals(listOf(onion, milk, bread, pasta), atEnd())
            assertEquals(emptyList(), entries())
            assertEquals(4, parent.orderVersion(week))

            // A move from before the last change of group is refused.
            assertEquals(HttpStatusCode.Conflict, parent.moveEntry("Pasta, rice and grains", pasta, listOf(pasta), 3).status)
            assertEquals(listOf(onion, milk, bread, pasta), atEnd())

            // The moved entry and those above it get a place. The others stay at the end.
            assertEquals(HttpStatusCode.NoContent, parent.moveEntry("Drinks", milk, listOf(onion, milk, bread, pasta), 4).status)
            assertEquals(listOf(listOf(onion, milk), listOf(bread, pasta)), listOf(entries(), atEnd()))

            // Another spelling of the same group, or another name in it, is not a change of group.
            assertEquals(HttpStatusCode.OK, parent.chooseSection(line("Onion COUNT"), "DRINKS").status)
            assertEquals(HttpStatusCode.OK, parent.editItem(itemNamed("Apple juice"), "Orange juice").status)
            assertEquals(HttpStatusCode.OK, parent.editItem(itemNamed("Bread"), section = "drinks").status)
            assertEquals(5, parent.orderVersion(week))
            assertEquals(listOf(listOf(onion, milk), listOf(bread, pasta)), listOf(entries(), atEnd()))

            // Entries with a place, and the way back.
            assertEquals(HttpStatusCode.OK, parent.chooseSection(line("Onion COUNT"), null).status)
            assertEquals(HttpStatusCode.OK, parent.editItem(itemNamed("Orange juice"), "Milk").status)
            assertEquals(emptyList(), entries())
            assertEquals(setOf(onion, milk, bread, pasta), atEnd().toSet())
            assertEquals(HttpStatusCode.OK, parent.chooseSection(line("Onion COUNT"), "Drinks").status)
            assertEquals(listOf(bread, pasta, onion), atEnd() - milk)

            // A refused edit of a removed item is still not found, and changes no order.
            val version = parent.orderVersion(week)
            val removed = itemNamed("Milk")
            assertEquals(HttpStatusCode.Conflict,
                parent.editItem(JsonObject(removed + ("version" to JsonPrimitive(1))), "Apple juice").status)
            assertEquals(HttpStatusCode.NoContent,
                parent.send(HttpMethod.Delete, "/api/shopping/items/${removed["id"]}?version=${removed["version"]}", "").status)
            assertEquals(HttpStatusCode.NotFound, parent.editItem(removed, "Apple juice").status)
            assertEquals(version, parent.orderVersion(week))
            assertEquals(listOf(bread, pasta, onion), atEnd())

            // The same for a section that is not a fixed type, where the list shows the latest spelling.
            assertEquals(HttpStatusCode.OK, parent.chooseSection(line("Pasta MASS"), "Baby").status)
            assertEquals(HttpStatusCode.OK, parent.editItem(itemNamed("Bread"), section = "Baby").status)
            assertEquals(HttpStatusCode.NoContent, parent.moveEntry("Baby", bread, listOf(bread, pasta), version + 2).status)
            assertEquals(HttpStatusCode.OK, parent.chooseSection(line("Pasta MASS"), "BABY").status)
            assertEquals(HttpStatusCode.OK, parent.editItem(itemNamed("Bread"), section = "baby").status)
            assertEquals(version + 3, parent.orderVersion(week))
            assertEquals(listOf(listOf(bread), listOf(onion, pasta)), listOf(entries(), atEnd().sortedBy { it.long("id") }))
        }
    }

    @Test
    fun `an entry that a later release puts in another group loses its place until a parent moves it there`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            val pear = item(parent.addItem(week, "Pear").jsonObject())
            val water = item(parent.addItem(week, "Water").jsonObject())
            assertEquals(HttpStatusCode.NoContent, parent.moveEntry("Fruit and vegetables", pear, listOf(pear), 0).status)
            // Another name without a request has the same effect as another recognition of the same name.
            transaction(database) { exec("UPDATE shopping_list_items SET name = 'Pear juice' WHERE name = 'Pear'") }
            assertEquals("""{"version":1,"entries":[],"atEnd":[]}""", parent.shopping(week).order().toString())
            assertEquals(HttpStatusCode.NoContent, parent.moveEntry("Drinks", pear, listOf(water, pear), 1).status)
            assertEquals(listOf(water, pear), parent.shopping(week).places("entries"))
        }
    }

    @Test
    fun `a change of group and a move at the same time lose no place`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val partner = device(database, "Main household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            val water = item(parent.addItem(week, "Water").jsonObject())
            val juice = item(parent.addItem(week, "Juice").jsonObject())
            repeat(20) { round ->
                val moving = parent.addItem(week, "Bread $round").jsonObject()
                val version = parent.orderVersion(week)
                val (move, edit) = coroutineScope {
                    listOf(async { parent.moveEntry("Drinks", water, listOf(water, juice), version).status },
                        async { partner.editItem(moving, section = "Drinks").status }).awaitAll()
                }
                assertEquals(HttpStatusCode.OK, edit)
                assertContains(listOf(HttpStatusCode.NoContent, HttpStatusCode.Conflict), move)
                assertEquals(item(moving), parent.shopping(week).places("atEnd").last())
                assertEquals(round + 1, parent.shopping(week).places("atEnd").size)
            }
        }
    }

    @Test
    fun `a change of group waits for a move before it writes anything`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            parent.planShopping("2030-01-21")
            val onion = parent.line(week, "Onion COUNT")
            val bread = parent.addItem(week, "Bread").jsonObject()
            val changes = listOf<Pair<String, suspend () -> HttpResponse>>(
                "ingredients WHERE id = ${onion["ingredientId"]}" to { parent.chooseSection(onion, "Drinks") },
                "shopping_list_items WHERE id = ${bread["id"]}" to { parent.editItem(bread, section = "Drinks") },
            )
            for ((row, change) in changes) coroutineScope {
                lateinit var response: Deferred<HttpResponse>
                transaction(database) {
                    // A move locks the household first.
                    lockOrder(householdId("Main household"))
                    response = async(Dispatchers.IO) { change() }
                    fun waiting() = exec("SELECT count(*) FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))") {
                        it.next()
                        it.getInt(1)
                    }
                    val end = System.nanoTime() + 10_000_000_000
                    while (waiting() == 0) {
                        check(System.nanoTime() < end) { "The change of group did not wait." }
                        Thread.sleep(10)
                    }
                    // Fails at once if the change already wrote to its entry.
                    exec("SELECT id FROM $row FOR UPDATE NOWAIT") { assertTrue(it.next()) }
                }
                assertEquals(HttpStatusCode.OK, response.await().status)
            }
            assertEquals(listOf(ingredient(onion), item(bread)), parent.shopping(week).places("atEnd"))
        }
    }

    @Test
    fun `the default order removes every place of one household only`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val foreign = device(database, "Other household")
            val week = ShoppingWeek("2030-01-21", "2030-01-27")
            for (device in listOf(parent, foreign)) {
                val (pear, leeks) = listOf("Pear", "Leeks").map { item(device.addItem(week, it).jsonObject()) }
                val bread = device.addItem(week, "Bread").jsonObject()
                assertEquals(HttpStatusCode.OK, device.editItem(bread, section = "Drinks").status)
                assertEquals(HttpStatusCode.NoContent, device.moveEntry("Fruit and vegetables", pear, listOf(pear, leeks), 1).status)
                assertEquals(HttpStatusCode.NoContent, device.moveGroup("Drinks", listOf("Drinks", "Fruit and vegetables"), 2).status)
            }
            val theirs = foreign.shopping(week)
            assertEquals(listOf(1, 1), listOf(theirs.places("entries").size, theirs.places("atEnd").size))
            assertEquals(HttpStatusCode.NoContent, parent.defaultOrder(3).status)
            val list = parent.shopping(week)
            assertEquals("""{"version":4,"entries":[],"atEnd":[]}""", list.order().toString())
            assertEquals(FoodType.entries.map { it.label }, list.sections())
            assertEquals(theirs, foreign.shopping(week))
        }
    }

    @Test
    fun `an older household has no shopping order and the previous release keeps working`() = withSchema { source, migrate ->
        migrate("12")
        source.connection.use { connection ->
            fun run(sql: String) = connection.createStatement().use { it.execute(sql) }
            fun number(sql: String) = connection.createStatement().use { statement ->
                statement.executeQuery(sql).let { it.next(); it.getLong(1) }
            }
            run("INSERT INTO households (name) VALUES ('Older')")
            run("INSERT INTO shopping_lists (household_id, start_date, end_date) SELECT id, '2030-01-21', '2030-01-27' FROM households")
            run("INSERT INTO shopping_list_items (household_id, list_id, name) SELECT household_id, id, 'Milk' FROM shopping_lists")
            migrate("latest")
            assertEquals(0, number("SELECT shopping_order_version FROM households"))
            run("INSERT INTO households (name) VALUES ('Newer')")
            assertEquals(2, number("SELECT count(*) FROM households WHERE shopping_order_version = 0"))

            run("INSERT INTO shopping_entry_order (household_id, group_key, position, item_id) SELECT household_id, 'dairy', 0, id FROM shopping_list_items")
            assertEquals(1, number("SELECT count(*) FROM shopping_entry_order"))
            run("DELETE FROM shopping_list_items")
            assertEquals(0, number("SELECT count(*) FROM shopping_entry_order"))
        }
    }

    private fun JsonObject.order() = getValue("order").jsonObject

    /** The entries of one part of the order, `entries` or `atEnd`. */
    private fun JsonObject.places(part: String) = order().objects(part)

    private fun JsonObject.sections() = getValue("sections").jsonArray.map { it.jsonPrimitive.content }

    private fun ingredient(line: JsonObject) = entryKey("INGREDIENT", line.getValue("ingredientId"))

    private fun item(item: JsonObject) = entryKey("ITEM", item.getValue("id"))

    private fun entryKey(kind: String, id: JsonElement) = JsonObject(mapOf("kind" to JsonPrimitive(kind), "id" to id))

    private fun JsonObject.uses() = Triple(text("name"), getValue("lastEaten").jsonPrimitive.contentOrNull, getValue("nextPlanned").jsonPrimitive.contentOrNull)

    private inner class Device(private val client: HttpClient, val cookie: String, private val csrf: String) {
        suspend fun get(path: String) = client.get(path) { header(HttpHeaders.Cookie, cookie) }

        suspend fun send(method: HttpMethod, path: String, body: String) = client.request(path) {
            this.method = method
            writeHeaders(origin, cookie, csrf)
            setBody(body)
        }

        private suspend fun create(path: String, body: String): JsonObject {
            val response = send(HttpMethod.Post, path, body)
            assertEquals(HttpStatusCode.Created, response.status)
            return response.jsonObject()
        }

        /** A recipe for ten portions that needs 100 g of one ingredient for each portion. */
        suspend fun recipe(name: String, ingredient: String = name) = create("/api/recipes",
            """{"name":"$name","basePortions":10,"ingredients":[{"name":"$ingredient","quantity":"1","unit":"KG"}]}""").long("id")

        suspend fun member(name: String) = create("/api/members", """{"name":"$name","role":"ADULT"}""").long("id")

        suspend fun meal(draft: MealDraft) = create("/api/planner/meals", Json.encodeToString(draft))

        suspend fun editMeal(id: Long, draft: MealDraft, version: Long = 1) =
            send(HttpMethod.Put, "/api/planner/meals/$id", Json.encodeToString(draft.copy(version = version)))

        suspend fun removeMeal(id: Long, version: Long = 1) = send(HttpMethod.Delete, "/api/planner/meals/$id?version=$version", "")

        suspend fun batch(id: Long): JsonObject {
            val response = get("/api/batches/$id")
            assertEquals(HttpStatusCode.OK, response.status)
            return response.jsonObject()
        }

        /** Changes the fixed yield of a planned batch, by default from its latest version. */
        suspend fun planBatch(id: Long, fixed: Int?, version: Long? = null): HttpResponse {
            val current = batch(id)
            return send(HttpMethod.Put, "/api/batches/$id",
                """{"cookDate":${current["cookDate"]},"fixedYield":$fixed,"version":${version ?: current["version"]}}""")
        }

        suspend fun cook(batch: Long, portions: Int) {
            val current = get("/api/batches/$batch").jsonObject()
            assertEquals(HttpStatusCode.OK, send(HttpMethod.Post, "/api/batches/$batch/cook",
                """{"cookDate":${current["cookDate"]},"cookedYield":$portions,"version":${current["version"]}}""").status)
        }

        suspend fun planShopping(date: String) = this@PostgresIntegrationTest.planShopping(client, cookie, csrf, date)

        suspend fun shopping(week: ShoppingWeek): JsonObject {
            val response = get("/api/shopping?start=${week.start}&end=${week.end}")
            assertEquals(HttpStatusCode.OK, response.status)
            return response.jsonObject()
        }

        /** The line with this ingredient name and family. */
        suspend fun line(week: ShoppingWeek, name: String) =
            shopping(week).objects("ingredients").single { "${it.text("name")} ${it.text("family")}" == name }

        /** Ticks the quantity that [line] shows. */
        suspend fun tick(week: ShoppingWeek, line: JsonObject, ticked: Boolean = true) =
            send(HttpMethod.Put, "/api/shopping/tick", buildJsonObject {
                put("start", week.start)
                put("end", week.end)
                for (key in listOf("ingredientId", "family", "toBuy")) put(key, line.getValue(key))
                put("ticked", ticked)
            }.toString())

        suspend fun addItem(week: ShoppingWeek, name: String, amount: JsonObject? = null, section: String? = null) =
            send(HttpMethod.Post, "/api/shopping/items", buildJsonObject {
                put("start", week.start)
                put("end", week.end)
                put("name", name)
                put("amount", amount ?: JsonNull)
                put("section", section)
            }.toString())

        suspend fun moveGroup(moved: String, shown: List<String>, version: Long) =
            send(HttpMethod.Put, "/api/shopping/order/groups", buildJsonObject {
                put("version", version)
                put("moved", moved)
                putJsonArray("shown") { shown.forEach(::add) }
            }.toString())

        suspend fun moveEntry(group: String, moved: JsonObject, shown: List<JsonObject>, version: Long) =
            send(HttpMethod.Put, "/api/shopping/order/entries", buildJsonObject {
                put("version", version)
                put("group", group)
                put("moved", moved)
                putJsonArray("shown") { shown.forEach(::add) }
            }.toString())

        suspend fun defaultOrder(version: Long) = send(HttpMethod.Delete, "/api/shopping/order?version=$version", "")

        suspend fun orderVersion(week: ShoppingWeek) = shopping(week).order().long("version")

        /** Chooses a section for the ingredient of [line], from the section that it shows. */
        suspend fun chooseSection(line: JsonObject, section: String?) =
            send(HttpMethod.Put, "/api/ingredients/${line["ingredientId"]}/section", buildJsonObject {
                put("section", section)
                put("previous", line.getValue("section"))
            }.toString())

        suspend fun editItem(item: JsonObject, name: String = item.text("name"), section: String? = null) =
            send(HttpMethod.Put, "/api/shopping/items/${item["id"]}", buildJsonObject {
                put("name", name)
                put("amount", JsonNull)
                put("section", section)
                put("sectionChanged", true)
                put("version", item.getValue("version"))
            }.toString())

        suspend fun week(date: String) = get("/api/planner?week=$date").jsonObject().objects("meals")

        suspend fun batches(date: String) = get("/api/batches?week=$date").jsonObject().objects("batches")

        suspend fun weekStartsOn() = get("/api/household/settings").jsonObject().text("weekStartsOn")

        suspend fun startWeek(day: String, previous: String) =
            send(HttpMethod.Put, "/api/household/settings", """{"weekStartsOn":"$day","previous":"$previous"}""")

        suspend fun history() = get("/api/planner/recipes").jsonObject().objects("recipes")

        suspend fun preview(from: String, to: String): JsonObject {
            val response = get("/api/planner/copy?from=$from&to=$to")
            assertEquals(HttpStatusCode.OK, response.status)
            return response.jsonObject()
        }

        suspend fun copy(preview: JsonObject, meals: List<JsonObject> = preview.objects("meals")) =
            send(HttpMethod.Post, "/api/planner/copy", buildJsonObject {
                put("from", preview.getValue("from"))
                put("to", preview.getValue("to"))
                putJsonArray("meals") {
                    for (meal in meals) addJsonObject {
                        put("id", meal.getValue("id"))
                        put("version", meal.getValue("version"))
                        put("batchVersion", (meal["batch"] as? JsonObject)?.get("version") ?: JsonNull)
                    }
                }
            }.toString())
    }

    private suspend fun ApplicationTestBuilder.device(database: Database, household: String): Device {
        val (cookie, csrf) = pair(database, household)
        return Device(client, cookie, csrf)
    }

    private data class ShoppingWeek(val start: String, val end: String)

    private fun amount(quantity: String, unit: String) = buildJsonObject {
        put("quantity", quantity)
        put("unit", unit)
    }

    /** Plans twelve portions that need 800 g of pasta, and onions both by count and by weight. Returns the batch ID. */
    private suspend fun planShopping(client: HttpClient, cookie: String, csrf: String, date: String): Long {
        suspend fun create(path: String, body: String): JsonObject {
            val response = client.post(path) {
                writeHeaders(origin, cookie, csrf)
                setBody(body)
            }
            assertEquals(HttpStatusCode.Created, response.status)
            return response.jsonObject()
        }
        val recipe = create("/api/recipes", """{"name":"Bolognese","basePortions":12,"ingredients":[
            {"name":"Pasta","quantity":"800","unit":"G"},{"name":"Onion","quantity":"3"},{"name":"Onion","quantity":"200","unit":"G"}]}""")
        val diner = create("/api/members", """{"name":"Lou","role":"CHILD"}""")
        return create("/api/planner/meals", """{"date":"$date","slot":"DINNER","recipeId":${recipe["id"]},"dinerIds":[${diner["id"]}],
            "portionOverride":12,"newCookDate":"$date"}""").getValue("batchId").jsonPrimitive.long
    }

    /** The lines of a list by ingredient name and family. */
    private suspend fun ApplicationTestBuilder.shoppingLines(cookie: String, week: ShoppingWeek): Map<String, JsonObject> {
        val response = client.get("/api/shopping?start=${week.start}&end=${week.end}") { header(HttpHeaders.Cookie, cookie) }
        assertEquals(HttpStatusCode.OK, response.status)
        return response.jsonObject().getValue("ingredients").jsonArray.map { it.jsonObject }
            .associateBy { "${it.getValue("name").jsonPrimitive.content} ${it.getValue("family").jsonPrimitive.content}" }
    }

    private fun lineRequest(week: ShoppingWeek, line: JsonObject): Map<String, JsonElement> =
        mapOf("start" to JsonPrimitive(week.start), "end" to JsonPrimitive(week.end)) +
            line.filterKeys { it in setOf("ingredientId", "family", "version") }

    private suspend fun ApplicationTestBuilder.saveAtHome(cookie: String, csrf: String, week: ShoppingWeek, line: JsonObject,
        atHome: JsonObject?, from: String = origin) = client.put("/api/shopping/at-home") {
        writeHeaders(from, cookie, csrf)
        setBody(JsonObject(lineRequest(week, line) + ("atHome" to (atHome ?: JsonNull))).toString())
    }

    private suspend fun ApplicationTestBuilder.haveEnough(cookie: String, csrf: String, week: ShoppingWeek, line: JsonObject) =
        client.post("/api/shopping/have-enough") {
            writeHeaders(origin, cookie, csrf)
            setBody(JsonObject(lineRequest(week, line) + ("required" to line.getValue("required"))).toString())
        }

    private suspend fun ApplicationTestBuilder.usePairingKey(key: String, cookie: String? = null) = client.post("/api/pair") {
        header(HttpHeaders.Origin, origin)
        if (cookie != null) header(HttpHeaders.Cookie, cookie)
        contentType(ContentType.Application.Json)
        setBody("""{"key":"$key"}""")
    }

    private fun householdId(name: String) = Households.select(Households.id).where { Households.name eq name }.single()[Households.id]

    private suspend fun ApplicationTestBuilder.pair(database: Database, household: String, manager: Boolean = false): Pair<String, String> {
        val response = usePairingKey(database.query { offerKey(householdId(household), manager).key })
        assertEquals(HttpStatusCode.OK, response.status)
        val token = response.jsonObject().getValue("csrfToken").jsonPrimitive.content
        return checkNotNull(response.headers[HttpHeaders.SetCookie]).substringBefore(';') to token
    }

    private fun withHouseholds(checkDatabase: (Database) -> Unit) = withSchema { source, migrate ->
        migrate("latest")
        source.connection.use { connection ->
            connection.createStatement().use {
                it.executeUpdate("INSERT INTO households (name) VALUES ('Main household'), ('Other household')")
            }
        }
        checkDatabase(Database.connect(source))
    }

    /** Gives an empty schema, and a function that migrates it to a version. */
    private fun withSchema(check: (HikariDataSource, (String) -> Unit) -> Unit) {
        val schema = "integration_" + UUID.randomUUID().toString().replace("-", "")
        val baseUrl = System.getenv("TEST_DATABASE_URL") ?: error("Set TEST_DATABASE_URL for integrationTest.")
        val separator = if ('?' in baseUrl) "&" else "?"
        HikariDataSource(HikariConfig().apply {
            jdbcUrl = "$baseUrl${separator}currentSchema=$schema"
            username = System.getenv("TEST_DATABASE_USER") ?: "nutrition"
            password = System.getenv("TEST_DATABASE_PASSWORD") ?: ""
            maximumPoolSize = 3
        }).use { source ->
            try {
                check(source) { target -> Flyway.configure().dataSource(source).schemas(schema).target(target).load().migrate() }
            } finally {
                source.connection.use { connection ->
                    connection.createStatement().use { it.execute("DROP SCHEMA IF EXISTS \"$schema\" CASCADE") }
                }
            }
        }
    }
}

private fun HttpRequestBuilder.writeHeaders(origin: String, cookie: String, csrf: String) {
    header(HttpHeaders.Origin, origin)
    header(HttpHeaders.Cookie, cookie)
    header("X-CSRF-Token", csrf)
    contentType(ContentType.Application.Json)
}

private suspend fun HttpResponse.jsonObject() = Json.parseToJsonElement(bodyAsText()).jsonObject

private fun JsonObject.long(key: String) = getValue(key).jsonPrimitive.long

private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

private fun JsonObject.flag(key: String) = getValue(key).jsonPrimitive.boolean

private fun JsonObject.objects(key: String) = getValue(key).jsonArray.map { it.jsonObject }
