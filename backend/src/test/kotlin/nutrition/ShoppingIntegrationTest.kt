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
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneOffset
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.select
import org.jetbrains.exposed.v1.jdbc.transactions.transaction
import kotlin.test.*

class ShoppingIntegrationTest : PostgresIntegrationTest() {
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

    /** The lines of a list by ingredient name and family. */
    private suspend fun ApplicationTestBuilder.shoppingLines(cookie: String, week: ShoppingWeek): Map<String, JsonObject> {
        val response = client.get("/api/shopping?start=${week.start}&end=${week.end}") { header(HttpHeaders.Cookie, cookie) }
        assertEquals(HttpStatusCode.OK, response.status)
        return response.jsonObject().getValue("ingredients").jsonArray.map { it.jsonObject }
            .associateBy { "${it.getValue("name").jsonPrimitive.content} ${it.getValue("family").jsonPrimitive.content}" }
    }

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
}
