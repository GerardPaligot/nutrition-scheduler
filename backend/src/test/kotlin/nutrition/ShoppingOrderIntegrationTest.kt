package nutrition

import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.*
import org.jetbrains.exposed.v1.jdbc.transactions.transaction
import kotlin.test.*

class ShoppingOrderIntegrationTest : PostgresIntegrationTest() {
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

    private fun ingredient(line: JsonObject) = entryKey("INGREDIENT", line.getValue("ingredientId"))

    private fun item(item: JsonObject) = entryKey("ITEM", item.getValue("id"))

    private fun entryKey(kind: String, id: JsonElement) = JsonObject(mapOf("kind" to JsonPrimitive(kind), "id" to id))

    private fun JsonObject.sections() = getValue("sections").jsonArray.map { it.jsonPrimitive.content }

    private suspend fun Device.moveGroup(moved: String, shown: List<String>, version: Long) =
        send(HttpMethod.Put, "/api/shopping/order/groups", buildJsonObject {
            put("version", version)
            put("moved", moved)
            putJsonArray("shown") { shown.forEach(::add) }
        }.toString())

    private suspend fun Device.moveEntry(group: String, moved: JsonObject, shown: List<JsonObject>, version: Long) =
        send(HttpMethod.Put, "/api/shopping/order/entries", buildJsonObject {
            put("version", version)
            put("group", group)
            put("moved", moved)
            putJsonArray("shown") { shown.forEach(::add) }
        }.toString())

    private suspend fun Device.defaultOrder(version: Long) = send(HttpMethod.Delete, "/api/shopping/order?version=$version", "")

    private suspend fun Device.orderVersion(week: ShoppingWeek) = shopping(week).order().long("version")

    /** Chooses a section for the ingredient of [line], from the section that it shows. */
    private suspend fun Device.chooseSection(line: JsonObject, section: String?) =
        send(HttpMethod.Put, "/api/ingredients/${line["ingredientId"]}/section", buildJsonObject {
            put("section", section)
            put("previous", line.getValue("section"))
        }.toString())

    private suspend fun Device.editItem(item: JsonObject, name: String = item.text("name"), section: String? = null) =
        send(HttpMethod.Put, "/api/shopping/items/${item["id"]}", buildJsonObject {
            put("name", name)
            put("amount", JsonNull)
            put("section", section)
            put("sectionChanged", true)
            put("version", item.getValue("version"))
        }.toString())
}
