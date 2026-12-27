package nutrition

import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.*
import org.flywaydb.core.Flyway
import org.jetbrains.exposed.v1.jdbc.Database
import org.junit.jupiter.api.Tag
import java.util.UUID
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.select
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
    fun `a recipe import needs a paired device and saves nothing`() = withHouseholds { database ->
        TestSite {
            if (requestURI.path == "/unauthorized") send(401)
            else send(200, savedPage("french.html"), "Content-Type" to "text/html")
        }.use { site ->
            testApplication {
                application { module(database, WebAccess(origin), pages = PageFetcher { true }) }
                val (cookie, csrf) = pair(database, "Main household")
                suspend fun import(link: String, from: String = origin, account: String = cookie, token: String = csrf) =
                    client.post("/api/recipes/import") {
                        writeHeaders(from, account, token)
                        setBody("""{"url":"$link"}""")
                    }

                assertEquals(HttpStatusCode.Unauthorized, import(site.url, account = "nutrition_device=unknown").status)
                assertEquals(HttpStatusCode.Forbidden, import(site.url, from = "https://other.example").status)
                assertEquals(HttpStatusCode.Forbidden, import(site.url, token = "wrong").status)
                assertTrue(site.requests.isEmpty())

                val imported = import("${site.url}/french.html")
                assertEquals(HttpStatusCode.OK, imported.status)
                val draft = imported.jsonObject()
                assertEquals(setOf("name", "basePortions", "ingredients", "steps"), draft.keys)
                assertEquals(4, draft.getValue("basePortions").jsonPrimitive.int)
                val ingredients = draft.getValue("ingredients").jsonArray
                assertEquals(
                    Json.parseToJsonElement("""{"text":"800 g de pâtes","line":{"name":"pâtes","quantity":"800","unit":"G"}}"""),
                    ingredients.first(),
                )
                assertEquals(Json.parseToJsonElement("""{"text":"sel","line":null}"""), ingredients.last())
                val headers = site.requests.single().headers.toString()
                assertFalse(cookie.substringAfter('=') in headers || csrf in headers || origin in headers)

                val refused = import("${site.url}/unauthorized")
                assertEquals(HttpStatusCode.UnprocessableEntity, refused.status)
                assertEquals("The website did not send this page (error 401).",
                    refused.jsonObject().getValue("message").jsonPrimitive.content)
                assertEquals(HttpStatusCode.BadRequest, import("recipe").status)

                for (path in listOf("/api/recipes", "/api/ingredients")) {
                    assertEquals("[]", client.get(path) { header(HttpHeaders.Cookie, cookie) }.bodyAsText())
                }
            }
        }
    }

    @Test
    fun `the application refuses to import from an internal address`() = withHouseholds { database ->
        TestSite { send(200, savedPage("french.html")) }.use { site ->
            testApplication {
                application { module(database, WebAccess(origin)) }
                val (cookie, csrf) = pair(database, "Main household")
                val refused = client.post("/api/recipes/import") {
                    writeHeaders(origin, cookie, csrf)
                    setBody("""{"url":"${site.url}"}""")
                }
                assertEquals(HttpStatusCode.UnprocessableEntity, refused.status)
                assertEquals("Only public web pages can be imported.", refused.jsonObject().getValue("message").jsonPrimitive.content)
                assertTrue(site.requests.isEmpty())
            }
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

            val removed = client.delete("/api/planner/meals/${meal["id"]}?version=1") { writeHeaders(origin, cookie, csrf) }
            assertEquals(HttpStatusCode.NoContent, removed.status)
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
                shoppingInputs(household, shoppingRange(null, null, calendar))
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
            assertEquals(amount("466.667", "G"), line.getValue("toBuy"))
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
            val batch = planShopping(cookie, csrf, "2030-01-21")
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
            planShopping(foreign, foreignCsrf, "2030-01-21")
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

            // Five of twelve portions need 333 1/3 g. A credit saved as 333.334 g would later leave 333.333 g to buy.
            changeBatch(5, "2030-01-21", 5)
            val fraction = haveEnough(cookie, csrf, week, shoppingLines(cookie, week).getValue("Pasta MASS")).jsonObject()
            assertEquals(amount("333.334", "G"), fraction.getValue("atHome"))
            assertEquals(amount("0", "G"), fraction.getValue("toBuy"))
            changeBatch(6, "2030-01-21", 10)
            assertEquals(amount("333.334", "G"), shoppingLines(cookie, week).getValue("Pasta MASS").getValue("toBuy"))
        }
    }

    @Test
    fun `a stale quantity at home never replaces a newer one`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (cookie, csrf) = pair(database, "Main household")
            val (partner, partnerCsrf) = pair(database, "Main household")
            planShopping(cookie, csrf, "2030-01-21")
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

    private data class ShoppingWeek(val start: String, val end: String)

    private fun amount(quantity: String, unit: String) = buildJsonObject {
        put("quantity", quantity)
        put("unit", unit)
    }

    /** Plans twelve portions that need 800 g of pasta, and onions both by count and by weight. Returns the batch ID. */
    private suspend fun ApplicationTestBuilder.planShopping(cookie: String, csrf: String, date: String): Long {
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

    private fun withHouseholds(checkDatabase: (Database) -> Unit) {
        val schema = "integration_" + UUID.randomUUID().toString().replace("-", "")
        val baseUrl = System.getenv("TEST_DATABASE_URL") ?: error("Set TEST_DATABASE_URL for integrationTest.")
        val separator = if ('?' in baseUrl) "&" else "?"
        HikariDataSource(HikariConfig().apply {
            jdbcUrl = "$baseUrl${separator}currentSchema=$schema"
            username = System.getenv("TEST_DATABASE_USER") ?: "nutrition"
            password = System.getenv("TEST_DATABASE_PASSWORD") ?: ""
            maximumPoolSize = 3
        }).use { source ->
            val flyway = Flyway.configure().dataSource(source).schemas(schema).load()
            flyway.migrate()
            try {
                source.connection.use { connection ->
                    connection.createStatement().use {
                        it.executeUpdate("INSERT INTO households (name) VALUES ('Main household'), ('Other household')")
                    }
                }
                checkDatabase(Database.connect(source))
            } finally {
                source.connection.use { connection ->
                    connection.createStatement().use { it.execute("DROP SCHEMA \"$schema\" CASCADE") }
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
