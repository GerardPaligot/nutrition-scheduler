package nutrition

import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.*
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import kotlin.test.*

class PlannerIntegrationTest : PostgresIntegrationTest() {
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

    private suspend fun Device.weekStartsOn() = get("/api/household/settings").jsonObject().text("weekStartsOn")
}
