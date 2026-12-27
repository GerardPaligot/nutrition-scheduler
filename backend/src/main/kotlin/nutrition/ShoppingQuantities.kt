package nutrition

import kotlinx.serialization.Serializable
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode

internal data class ShoppingIngredient(val id: Long, val name: String, val quantity: BigDecimal, val unit: IngredientUnit)

internal data class ShoppingRecipe(val basePortions: Int, val ingredients: List<ShoppingIngredient>)

@Serializable
internal enum class MeasurementFamily { COUNT, MASS, VOLUME }

@Serializable
internal data class ShoppingLine(
    val ingredientId: Long,
    val name: String,
    val family: MeasurementFamily,
    val quantity: String,
    val unit: IngredientUnit,
)

private data class IngredientKey(val ingredientId: Long, val family: MeasurementFamily)
private data class IngredientTotal(val name: String, val quantity: ExactQuantity)

private class ExactQuantity private constructor(val numerator: BigInteger, val denominator: BigInteger) {
    operator fun plus(other: ExactQuantity): ExactQuantity {
        val common = denominator.gcd(other.denominator)
        val left = denominator / common
        val right = other.denominator / common
        return reduced(numerator * right + other.numerator * left, left * other.denominator)
    }

    fun usesLargeUnit(): Boolean = numerator >= denominator * BigInteger.valueOf(1_000)

    fun display(unit: IngredientUnit): String {
        val divisor = if (unit == IngredientUnit.KG || unit == IngredientUnit.L) BigInteger.valueOf(1_000) else BigInteger.ONE
        return numerator.toBigDecimal().divide((denominator * divisor).toBigDecimal(), 3, RoundingMode.CEILING)
            .stripTrailingZeros().toPlainString()
    }

    companion object {
        fun scaled(quantity: BigDecimal, portions: Long, recipeYield: Int): ExactQuantity {
            val decimal = if (quantity.scale() < 0) quantity.setScale(0) else quantity
            return reduced(decimal.unscaledValue() * BigInteger.valueOf(portions),
                BigInteger.TEN.pow(decimal.scale()) * BigInteger.valueOf(recipeYield.toLong()))
        }

        private fun reduced(numerator: BigInteger, denominator: BigInteger): ExactQuantity {
            val common = numerator.gcd(denominator)
            return ExactQuantity(numerator / common, denominator / common)
        }
    }
}

private fun familyOf(unit: IngredientUnit) = when (unit) {
    IngredientUnit.COUNT -> MeasurementFamily.COUNT
    IngredientUnit.G, IngredientUnit.KG -> MeasurementFamily.MASS
    IngredientUnit.ML, IngredientUnit.L -> MeasurementFamily.VOLUME
}

/** The quantity in the base unit of its family: a count, grams, or milliliters. */
private fun scaledQuantity(quantity: BigDecimal, unit: IngredientUnit, portions: Long, basePortions: Int): ExactQuantity {
    val large = unit == IngredientUnit.KG || unit == IngredientUnit.L
    return ExactQuantity.scaled(if (large) quantity.movePointRight(3) else quantity, portions, basePortions)
}

private fun displayUnit(family: MeasurementFamily, quantity: ExactQuantity) = when (family) {
    MeasurementFamily.COUNT -> IngredientUnit.COUNT
    MeasurementFamily.MASS -> if (quantity.usesLargeUnit()) IngredientUnit.KG else IngredientUnit.G
    MeasurementFamily.VOLUME -> if (quantity.usesLargeUnit()) IngredientUnit.L else IngredientUnit.ML
}

/** The lines of a recipe for a batch, in the order of the recipe. Repeated ingredients stay on their own lines. */
internal fun scaledIngredients(ingredients: List<IngredientDraft>, portions: Long, basePortions: Int): List<IngredientDraft> =
    ingredients.map {
        val quantity = scaledQuantity(it.quantity.toBigDecimal(), it.unit, portions, basePortions)
        val unit = displayUnit(familyOf(it.unit), quantity)
        IngredientDraft(it.name, quantity.display(unit), unit)
    }

internal fun shoppingLines(batches: List<ShoppingBatch>, recipes: Map<Long, ShoppingRecipe>): List<ShoppingLine> {
    val totals = mutableMapOf<IngredientKey, IngredientTotal>()
    for (batch in batches) {
        val recipe = recipes.getValue(batch.recipeId)
        for (ingredient in recipe.ingredients) {
            val quantity = scaledQuantity(ingredient.quantity, ingredient.unit, batch.plannedPortions, recipe.basePortions)
            val key = IngredientKey(ingredient.id, familyOf(ingredient.unit))
            val prior = totals[key]
            totals[key] = IngredientTotal(ingredient.name, if (prior == null) quantity else prior.quantity + quantity)
        }
    }
    return totals.map { (key, total) ->
        val unit = displayUnit(key.family, total.quantity)
        ShoppingLine(key.ingredientId, total.name, key.family, total.quantity.display(unit), unit)
    }.sortedWith(compareBy({ it.name.lowercase() }, { it.family }, { it.ingredientId }))
}
