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
    private val secret = "integration-test-password"

    @Test
    fun `recipe writes are private transactional and protected against stale versions`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (cookie, csrf) = login("main")
            val (otherCookie, otherCsrf) = login("other")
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
            val (cookie, csrf) = login("main")
            val (partnerCookie, partnerCsrf) = login("partner")
            val (otherCookie, otherCsrf) = login("other")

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
            val (first, csrf) = login("main")
            val (second, partnerCsrf) = login("partner")
            val (foreign, otherCsrf) = login("other")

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
    fun `shopping selects by inclusive cook dates and flags recipe-only meals`() = withHouseholds { database ->
        testApplication {
            val calendar = PlannerCalendar(clock = Clock.fixed(Instant.parse("2026-11-30T10:00:00Z"), ZoneOffset.UTC))
            application { module(database, WebAccess(origin), calendar) }
            val (cookie, csrf) = login("main")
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
            assertEquals("466.667", line.getValue("quantity").jsonPrimitive.content)
            assertEquals("G", line.getValue("unit").jsonPrimitive.content)
            assertEquals("MASS", line.getValue("family").jsonPrimitive.content)
            assertTrue(line.getValue("ingredientId").jsonPrimitive.long > 0)
            val (partner, _) = login("partner")
            assertEquals(expected, shopping("?start=2026-11-30&end=2026-12-06", partner).jsonObject())
            val oneDay = shopping("?start=2026-12-06&end=2026-12-06", cookie).jsonObject()
            assertEquals(last, oneDay.getValue("batches").jsonArray.single().jsonObject.getValue("id").jsonPrimitive.long)
            assertEquals(HttpStatusCode.BadRequest, shopping("?start=2026-12-06&end=2026-11-30", cookie).status)
            assertEquals(HttpStatusCode.BadRequest, shopping("?start=2026-12-06", cookie).status)
            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/shopping").status)
            val (foreign, _) = login("other")
            assertTrue(shopping("", foreign).jsonObject().getValue("ingredients").jsonArray.isEmpty())
        }
    }

    private suspend fun ApplicationTestBuilder.login(username: String): Pair<String, String> {
        val response = client.post("/api/session") {
            header(HttpHeaders.Origin, origin)
            contentType(ContentType.Application.Json)
            setBody("""{"username":"$username","password":"$secret"}""")
        }
        assertEquals(HttpStatusCode.OK, response.status)
        val token = Json.parseToJsonElement(response.bodyAsText()).jsonObject.getValue("csrfToken").jsonPrimitive.content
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
                val hash = hashPassword(secret.toCharArray())
                source.connection.use { connection ->
                    for ((household, username) in listOf("Main household" to "main", "Other household" to "other")) {
                        connection.prepareStatement("""
                            WITH household AS (INSERT INTO households (name) VALUES (?) RETURNING id)
                            INSERT INTO accounts (household_id, username, password_hash)
                            SELECT id, ?, ? FROM household
                        """.trimIndent()).use { statement ->
                            statement.setString(1, household)
                            statement.setString(2, username)
                            statement.setString(3, hash)
                            statement.executeUpdate()
                        }
                    }
                }
                source.connection.use { connection ->
                    connection.createStatement().use {
                        it.executeUpdate("""
                            INSERT INTO accounts (household_id, username, password_hash)
                            SELECT household_id, 'partner', password_hash FROM accounts WHERE username = 'main'
                        """.trimIndent())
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
