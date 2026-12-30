package nutrition

import io.ktor.http.HttpStatusCode
import java.time.Clock
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.test.*

class ShoppingTest {
    private fun batch(id: Long, recipeId: Long, portions: Long) =
        ShoppingBatch(id, recipeId, "Test batch", "2026-11-30", portions, 0)

    private fun ingredient(id: Long, name: String, amount: String, unit: IngredientUnit = IngredientUnit.COUNT) =
        ShoppingIngredient(id, name, amount.toBigDecimal(), unit, null)

    private fun shoppingLines(batches: List<ShoppingBatch>, recipes: Map<Long, ShoppingRecipe>) =
        shoppingLines(ingredientTotals(batches, recipes), emptyMap(), emptyMap())

    /** The line of a single ingredient, with [atHome] as the saved entry. */
    private fun line(required: String, unit: IngredientUnit, atHome: MeasuredQuantity?) = shoppingLines(
        ingredientTotals(listOf(batch(1, 1, 1)), mapOf(1L to ShoppingRecipe(1, listOf(ingredient(1, "Pasta", required, unit))))),
        mapOf(IngredientKey(1, unit.family) to AtHomeEntry(atHome, 1)), emptyMap(),
    ).single()

    private fun entry(quantity: String, unit: IngredientUnit) = atHomeQuantity(Amount(quantity, unit), unit.family)

    @Test
    fun `default range uses the household calendar and supports inclusive one-day ranges`() {
        val calendar = PlannerCalendar(clock = Clock.fixed(Instant.parse("2026-11-29T23:30:00Z"), ZoneOffset.UTC))
        assertEquals(ShoppingRange(LocalDate.of(2026, 11, 30), LocalDate.of(2026, 12, 6)), shoppingRange(null, null, calendar, DayOfWeek.MONDAY))
        val day = LocalDate.of(2027, 2, 2)
        assertEquals(ShoppingRange(day, day), shoppingRange(day.toString(), day.toString(), calendar, DayOfWeek.MONDAY))
        for ((start, end) in listOf("2027-02-02" to null, null to "2027-01-01", "2027-02-02" to "2027-02-01")) {
            assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError> { shoppingRange(start, end, calendar, DayOfWeek.MONDAY) }.status)
        }
    }

    @Test
    fun `the default range starts on the first day of the household week`() {
        val calendar = PlannerCalendar(clock = Clock.fixed(Instant.parse("2027-01-03T10:00:00Z"), ZoneOffset.UTC))
        assertEquals(ShoppingRange(LocalDate.of(2027, 1, 3), LocalDate.of(2027, 1, 9)), shoppingRange(null, null, calendar, DayOfWeek.SUNDAY))
        assertEquals(ShoppingRange(LocalDate.of(2026, 12, 28), LocalDate.of(2027, 1, 3)), shoppingRange(null, null, calendar, DayOfWeek.MONDAY))
    }

    @Test
    fun `six portions scale the bolognese ingredients and retain fractional counts`() {
        val recipe = ShoppingRecipe(12, listOf(ingredient(1, "Pasta", "800", IngredientUnit.G),
            ingredient(2, "Onion", "1"), ingredient(3, "Diced vegetables", "3")))
        val amounts = shoppingLines(listOf(batch(1, 1, 6)), mapOf(1L to recipe)).associate { it.name to it.required.quantity }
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
            ShoppingLine(2, "Milk", MeasurementFamily.VOLUME, Amount("1", IngredientUnit.L), null, Amount("1", IngredientUnit.L), 0, false, null),
            ShoppingLine(1, "Pasta", MeasurementFamily.COUNT, Amount("2", IngredientUnit.COUNT), null, Amount("2", IngredientUnit.COUNT), 0, false, null),
            ShoppingLine(1, "Pasta", MeasurementFamily.MASS, Amount("1", IngredientUnit.KG), null, Amount("1", IngredientUnit.KG), 0, false, null),
            ShoppingLine(3, "Pasta", MeasurementFamily.MASS, Amount("50", IngredientUnit.G), null, Amount("50", IngredientUnit.G), 0, false, null),
        ), lines)
    }

    @Test
    fun `repeating decimal contributions are added exactly before display rounding`() {
        val recipe = ShoppingRecipe(3, listOf(ingredient(1, "Onion", "1")))
        val recipes = mapOf(1L to recipe)
        val batches = (1L..3L).map { batch(it, 1, 1) }
        assertEquals("0.334", shoppingLines(batches.take(1), recipes).single().required.quantity)
        assertEquals("0.667", shoppingLines(batches.take(2), recipes).single().required.quantity)
        assertEquals("1", shoppingLines(batches, recipes).single().required.quantity)
    }

    @Test
    fun `the quantity at home reduces what is left to buy and keeps the unit that the parent chose`() {
        for (atHome in listOf(Amount("300", IngredientUnit.G), Amount("0.3", IngredientUnit.KG))) {
            val saved = entry(atHome.quantity, atHome.unit)
            assertEquals(ShoppingLine(1, "Pasta", MeasurementFamily.MASS, Amount("800", IngredientUnit.G), atHome,
                Amount("500", IngredientUnit.G), 1, false, null), line("800", IngredientUnit.G, saved))
            val grown = line("1", IngredientUnit.KG, saved)
            assertEquals(Amount("1", IngredientUnit.KG), grown.required)
            assertEquals(Amount("700", IngredientUnit.G), grown.toBuy)
        }
        assertEquals(Amount("0", IngredientUnit.G), line("800", IngredientUnit.G, entry("2", IngredientUnit.KG)).toBuy)
        val cleared = line("800", IngredientUnit.G, null)
        assertNull(cleared.atHome)
        assertEquals(Amount("800", IngredientUnit.G), cleared.toBuy)
        assertEquals(1, cleared.version)
    }

    @Test
    fun `a credited third stays exact when the requirement grows`() {
        val recipes = mapOf(1L to ShoppingRecipe(3, listOf(ingredient(1, "Onion", "1"))))
        val key = IngredientKey(1, MeasurementFamily.COUNT)
        val third = ingredientTotals(listOf(batch(1, 1, 1)), recipes)
        val credited = mapOf(key to AtHomeEntry(MeasuredQuantity(third.getValue(key).quantity, IngredientUnit.COUNT), 1))
        val covered = shoppingLines(third, credited, emptyMap()).single()
        assertEquals("0.334", covered.atHome?.quantity)
        assertEquals("0", covered.toBuy.quantity)
        // A credit of 0.334 would leave nothing to buy.
        val grown = ingredientTotals(listOf(batch(1, 1, 1)), mapOf(1L to ShoppingRecipe(1, listOf(ingredient(1, "Onion", "0.3335")))))
        assertEquals("1", shoppingLines(grown, credited, emptyMap()).single().toBuy.quantity)
    }

    @Test
    fun `the quantity to buy is rounded up to a whole count and the required one stays exact`() {
        for ((required, toBuy) in listOf("0.75" to "1", "1.5" to "2", "2" to "2")) {
            val line = line(required, IngredientUnit.COUNT, null)
            assertEquals(Amount(required, IngredientUnit.COUNT), line.required)
            assertEquals(Amount(toBuy, IngredientUnit.COUNT), line.toBuy)
        }
    }

    @Test
    fun `the quantity to buy is rounded up to a whole gram or milliliter`() {
        for ((small, large) in listOf(IngredientUnit.G to IngredientUnit.KG, IngredientUnit.ML to IngredientUnit.L)) {
            val recipes = mapOf(1L to ShoppingRecipe(12, listOf(ingredient(1, "Potatoes", "800", small))))
            val fraction = shoppingLines(listOf(batch(1, 1, 7)), recipes).single()
            assertEquals(Amount("466.667", small), fraction.required)
            assertEquals(Amount("467", small), fraction.toBuy)
            assertEquals(Amount("1.25", large), line("1.25", large, null).toBuy)
            val almostLarge = line("999.5", small, null)
            assertEquals(Amount("999.5", small), almostLarge.required)
            assertEquals(Amount("1", large), almostLarge.toBuy)
        }
    }

    @Test
    fun `the quantity to buy is rounded once after the batches are added and the quantity at home is subtracted`() {
        for ((each, toBuy) in listOf("0.75" to "2", "0.5" to "1")) {
            val recipes = mapOf(1L to ShoppingRecipe(1, listOf(ingredient(1, "Lemon", each))))
            assertEquals(toBuy, shoppingLines(listOf(batch(1, 1, 1), batch(2, 1, 1)), recipes).single().toBuy.quantity)
        }
        for ((atHome, toBuy) in listOf("1" to "1", "0.5" to "1", "1.5" to "0")) {
            val line = line("1.5", IngredientUnit.COUNT, entry(atHome, IngredientUnit.COUNT))
            assertEquals(listOf("1.5", atHome, toBuy), listOf(line.required.quantity, line.atHome?.quantity, line.toBuy.quantity))
        }
    }

    @Test
    fun `a count and a weight of the same ingredient have separate entries`() {
        val recipe = ShoppingRecipe(1, listOf(ingredient(1, "Onion", "3"), ingredient(1, "Onion", "200", IngredientUnit.G)))
        val atHome = mapOf(IngredientKey(1, MeasurementFamily.COUNT) to AtHomeEntry(entry("2", IngredientUnit.COUNT), 4))
        val lines = shoppingLines(ingredientTotals(listOf(batch(1, 1, 1)), mapOf(1L to recipe)), atHome, emptyMap())
        assertEquals(listOf(Amount("1", IngredientUnit.COUNT), Amount("200", IngredientUnit.G)), lines.map { it.toBuy })
        assertEquals(listOf(4L, 0L), lines.map { it.version })
    }

    /** Whether a line that needs [required] with [atHome] stays ticked after a parent bought [bought]. */
    private fun ticked(bought: ExactQuantity, required: ExactQuantity, atHome: MeasuredQuantity? = null): Boolean {
        val key = IngredientKey(1, MeasurementFamily.MASS)
        val entries = if (atHome == null) emptyMap() else mapOf(key to AtHomeEntry(atHome, 1))
        return shoppingLines(mapOf(key to IngredientTotal("Pasta", null, required)), entries, mapOf(key to bought)).single().ticked
    }

    private fun grams(quantity: String, portions: Long = 1, recipeYield: Int = 1) =
        ExactQuantity.scaled(quantity.toBigDecimal(), IngredientUnit.G, portions, recipeYield)

    @Test
    fun `a tick lasts until more than the ticked quantity is needed`() {
        assertTrue(ticked(grams("800"), grams("800")))
        assertTrue(ticked(grams("800"), grams("799.999999")))
        assertFalse(ticked(grams("800"), grams("800.000001")))
        assertTrue(ticked(grams("1000"), ExactQuantity.scaled("1".toBigDecimal(), IngredientUnit.KG)))
        assertFalse(line("800", IngredientUnit.G, null).ticked)
    }

    @Test
    fun `a tick covers the rounded quantity to buy`() {
        // The list showed 2 for a need of 1.25. A tick from before the rounding holds the exact 1.25.
        for (bought in listOf(grams("2"), grams("1.25"))) {
            assertTrue(ticked(bought, grams("1.25")))
            assertTrue(ticked(bought, grams("1.75")))
            assertFalse(ticked(bought, grams("2.25")))
        }
    }

    @Test
    fun `a tick follows the quantity to buy and not the required one`() {
        val home = entry("300", IngredientUnit.G)
        assertTrue(ticked(grams("500"), grams("800"), home))
        assertFalse(ticked(grams("500"), grams("801"), home))
        assertFalse(ticked(grams("500"), grams("800"), entry("299", IngredientUnit.G)))
        assertTrue(ticked(grams("500"), grams("800"), entry("2", IngredientUnit.KG)))
        val nothing = grams("0")
        assertTrue(ticked(nothing, grams("300"), home))
        assertFalse(ticked(nothing, grams("301"), home))
    }

    @Test
    fun `an entry shows every decimal that the parent typed`() {
        for ((typed, unit) in listOf("0.123456" to IngredientUnit.KG, "0.000001" to IngredientUnit.G, "0" to IngredientUnit.G,
            "1500" to IngredientUnit.G)) {
            assertEquals(Amount(typed, unit), line("800", IngredientUnit.G, entry(typed, unit)).atHome)
        }
        assertEquals("0.5", line("800", IngredientUnit.G, entry("0.500", IngredientUnit.KG)).atHome?.quantity)
    }

    @Test
    fun `a quantity at home must be a plain decimal in a unit of the line`() {
        for (quantity in listOf("-1", "", "abc", "1,5", ".5", "1e3", "0.1234567", "1234567890")) {
            assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError>(quantity) { entry(quantity, IngredientUnit.G) }.status)
        }
        val volume = assertFailsWith<ApiError> { atHomeQuantity(Amount("1", IngredientUnit.L), MeasurementFamily.MASS) }
        assertEquals(HttpStatusCode.BadRequest, volume.status)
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
