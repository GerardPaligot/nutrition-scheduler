package nutrition

import io.ktor.http.HttpStatusCode
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.test.*

class ShoppingTest {
    private fun batch(id: Long, recipeId: Long, portions: Long) =
        ShoppingBatch(id, recipeId, "Test batch", "2026-11-30", portions, 0)

    private fun ingredient(id: Long, name: String, amount: String, unit: IngredientUnit = IngredientUnit.COUNT) =
        ShoppingIngredient(id, name, amount.toBigDecimal(), unit)

    @Test
    fun `default range uses the household calendar and supports inclusive one-day ranges`() {
        val calendar = PlannerCalendar(clock = Clock.fixed(Instant.parse("2026-11-29T23:30:00Z"), ZoneOffset.UTC))
        assertEquals(ShoppingRange(LocalDate.of(2026, 11, 30), LocalDate.of(2026, 12, 6)), shoppingRange(null, null, calendar))
        val day = LocalDate.of(2027, 2, 2)
        assertEquals(ShoppingRange(day, day), shoppingRange(day.toString(), day.toString(), calendar))
        for ((start, end) in listOf("2027-02-02" to null, null to "2027-01-01", "2027-02-02" to "2027-02-01")) {
            assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError> { shoppingRange(start, end, calendar) }.status)
        }
    }

    @Test
    fun `six portions scale the bolognese ingredients and retain fractional counts`() {
        val recipe = ShoppingRecipe(12, listOf(ingredient(1, "Pasta", "800", IngredientUnit.G),
            ingredient(2, "Onion", "1"), ingredient(3, "Diced vegetables", "3")))
        val amounts = shoppingLines(listOf(batch(1, 1, 6)), mapOf(1L to recipe)).associate { it.name to it.quantity }
        assertEquals(mapOf("Pasta" to "400", "Onion" to "0.5", "Diced vegetables" to "1.5"), amounts)
    }

    @Test
    fun `compatible units combine by ingredient ID and measurement family`() {
        val fullBolognese = ShoppingRecipe(12, listOf(ingredient(1, "Pasta", "800", IngredientUnit.G),
            ingredient(2, "Milk", "900", IngredientUnit.ML), ingredient(1, "Pasta", "2")))
        val secondRecipe = ShoppingRecipe(1, listOf(ingredient(1, "Pasta", "0.2", IngredientUnit.KG),
            ingredient(2, "Milk", "0.1", IngredientUnit.L), ingredient(3, "Pasta", "50", IngredientUnit.G)))
        val lines = shoppingLines(listOf(batch(1, 1, 12), batch(2, 2, 1)), mapOf(1L to fullBolognese, 2L to secondRecipe))
        assertEquals(listOf(
            ShoppingLine(2, "Milk", MeasurementFamily.VOLUME, "1", IngredientUnit.L),
            ShoppingLine(1, "Pasta", MeasurementFamily.COUNT, "2", IngredientUnit.COUNT),
            ShoppingLine(1, "Pasta", MeasurementFamily.MASS, "1", IngredientUnit.KG),
            ShoppingLine(3, "Pasta", MeasurementFamily.MASS, "50", IngredientUnit.G),
        ), lines)
    }

    @Test
    fun `repeating decimal contributions are added exactly before display rounding`() {
        val recipe = ShoppingRecipe(3, listOf(ingredient(1, "Onion", "1")))
        val recipes = mapOf(1L to recipe)
        val batches = (1L..3L).map { batch(it, 1, 1) }
        assertEquals("0.334", shoppingLines(batches.take(1), recipes).single().quantity)
        assertEquals("0.667", shoppingLines(batches.take(2), recipes).single().quantity)
        assertEquals("1", shoppingLines(batches, recipes).single().quantity)
    }

    @Test
    fun `cooking quantities keep the recipe lines and use the units of the shopping list`() {
        val recipe = listOf(IngredientDraft("Pasta", "800", IngredientUnit.G), IngredientDraft("Onion", "1"),
            IngredientDraft("Flour", "1.5", IngredientUnit.KG), IngredientDraft("Milk", "2400", IngredientUnit.ML),
            IngredientDraft("Pasta", "50", IngredientUnit.G))
        assertEquals(listOf(IngredientDraft("Pasta", "400", IngredientUnit.G), IngredientDraft("Onion", "0.5"),
            IngredientDraft("Flour", "750", IngredientUnit.G), IngredientDraft("Milk", "1.2", IngredientUnit.L),
            IngredientDraft("Pasta", "25", IngredientUnit.G)), scaledIngredients(recipe, 6, 12))
    }

    @Test
    fun `cooking quantities are rounded up only for display`() {
        val recipe = listOf(IngredientDraft("Onion", "1"), IngredientDraft("Flour", "1", IngredientUnit.KG))
        assertEquals(listOf("0.334", "333.334"), scaledIngredients(recipe, 1, 3).map { it.quantity })
        assertEquals(recipe, scaledIngredients(recipe, 3, 3))
    }
}
