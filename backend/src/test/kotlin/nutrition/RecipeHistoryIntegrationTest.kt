package nutrition

import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.*

class RecipeHistoryIntegrationTest : PostgresIntegrationTest() {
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
}
