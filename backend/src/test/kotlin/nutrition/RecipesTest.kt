package nutrition

import io.ktor.http.HttpStatusCode
import java.math.BigDecimal
import kotlin.test.*

class RecipesTest {
    private val recipe = RecipeDraft("Bolognese", 12, listOf(IngredientDraft("Onion", "0.5")))

    @Test
    fun `a plain ingredient count preserves fractional quantities`() {
        val ingredient = recipe.validated().ingredients.single()
        assertEquals(IngredientUnit.COUNT, ingredient.unit)
        assertEquals(BigDecimal("0.5"), ingredient.quantity)
    }

    @Test
    fun `ingredient identity uses a case-insensitive normalized name`() {
        val draft = recipe.copy(ingredients = listOf(IngredientDraft("  Zucchini   ", "2"), IngredientDraft("zucchini", "1")))
        assertEquals(listOf("zucchini", "zucchini"), draft.validated().ingredients.map { it.canonicalName })
        assertEquals("Zucchini", draft.validated().ingredients.first().name)
    }

    @Test
    fun `recipe validation preserves the preparation order`() {
        val steps = listOf("  Brown the vegetables.  ", "Simmer the sauce.")
        assertEquals(listOf("Brown the vegetables.", "Simmer the sauce."), recipe.copy(steps = steps).validated().steps)
    }

    @Test
    fun `missing recipe details and invalid quantities are rejected`() {
        val invalidDrafts = listOf(
            recipe.copy(name = " "),
            recipe.copy(basePortions = 0),
            recipe.copy(basePortions = -2),
            recipe.copy(ingredients = emptyList()),
            recipe.copy(steps = listOf(" ")),
        ) + listOf("-1", "0", "2 cups", "0.0000001", "1e9").map {
            recipe.copy(ingredients = listOf(IngredientDraft("Onion", it)))
        }
        invalidDrafts.forEach { draft ->
            assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError> { draft.validated() }.status)
        }
    }
}
