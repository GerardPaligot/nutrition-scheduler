package nutrition

import kotlinx.serialization.Serializable
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode

internal data class ShoppingIngredient(
    val id: Long,
    val name: String,
    val quantity: BigDecimal,
    val unit: IngredientUnit,
    val section: String?,
)

internal data class ShoppingRecipe(val basePortions: Int, val ingredients: List<ShoppingIngredient>)

@Serializable
internal enum class MeasurementFamily { COUNT, MASS, VOLUME }

internal val IngredientUnit.family
    get() = when (this) {
        IngredientUnit.COUNT -> MeasurementFamily.COUNT
        IngredientUnit.G, IngredientUnit.KG -> MeasurementFamily.MASS
        IngredientUnit.ML, IngredientUnit.L -> MeasurementFamily.VOLUME
    }

/** How many grams, milliliters, or counts the unit holds. */
private val IngredientUnit.baseUnits: BigInteger
    get() = when (this) {
        IngredientUnit.KG, IngredientUnit.L -> BigInteger.valueOf(1_000)
        else -> BigInteger.ONE
    }

/** A quantity as a device shows or enters it. */
@Serializable
internal data class Amount(val quantity: String, val unit: IngredientUnit)

@Serializable
internal data class ShoppingLine(
    val ingredientId: Long,
    val name: String,
    val family: MeasurementFamily,
    val required: Amount,
    val atHome: Amount?,
    val toBuy: Amount,
    val version: Long,
    val ticked: Boolean,
    /** The section that a parent chose for the ingredient, or null. */
    val section: String?,
) {
    /** The group that shows the line. */
    val group: String = groupOf(section, name)
}

internal data class IngredientKey(val ingredientId: Long, val family: MeasurementFamily)

/** An exact quantity in base units, and the unit that shows it. */
internal data class MeasuredQuantity(val exact: ExactQuantity, val unit: IngredientUnit)

/** What a parent saved for a line. A cleared entry has no quantity but keeps its version. */
internal data class AtHomeEntry(val quantity: MeasuredQuantity?, val version: Long)

internal class IngredientTotal(val name: String, val section: String?, val quantity: ExactQuantity) {
    /** What a parent can really buy: the exact quantity that is missing, rounded up only once. */
    fun toBuy(entry: AtHomeEntry?): ExactQuantity =
        (entry?.quantity?.let { quantity.minusOrZero(it.exact) } ?: quantity).roundedUp()

    /** [bought] is the quantity to buy that a parent ticked. The line stays ticked until the quantity to buy is larger. */
    fun line(key: IngredientKey, entry: AtHomeEntry?, bought: ExactQuantity?): ShoppingLine {
        val atHome = entry?.quantity
        val toBuy = toBuy(entry)
        // Ticks saved before the quantity to buy was rounded are exact. A tick for 1.25 must still cover the 2 now shown.
        return ShoppingLine(key.ingredientId, name, key.family, quantity.amount(key.family),
            atHome?.let { Amount(it.exact.displayEntry(it.unit), it.unit) }, toBuy.amount(key.family), entry?.version ?: 0,
            bought != null && toBuy <= bought.roundedUp(), section)
    }
}

/** A fraction of grams, milliliters, or counts. */
internal class ExactQuantity private constructor(val numerator: BigInteger, val denominator: BigInteger) {
    operator fun plus(other: ExactQuantity): ExactQuantity {
        val common = denominator.gcd(other.denominator)
        val left = denominator / common
        val right = other.denominator / common
        return reduced(numerator * right + other.numerator * left, left * other.denominator)
    }

    operator fun compareTo(other: ExactQuantity): Int =
        (numerator * other.denominator).compareTo(other.numerator * denominator)

    fun minusOrZero(other: ExactQuantity): ExactQuantity =
        reduced((numerator * other.denominator - other.numerator * denominator).max(BigInteger.ZERO), denominator * other.denominator)

    /** The next whole number of grams, milliliters, or counts. */
    fun roundedUp(): ExactQuantity = ExactQuantity((numerator + denominator - BigInteger.ONE) / denominator, BigInteger.ONE)

    fun amount(family: MeasurementFamily): Amount {
        val large = numerator >= denominator * BigInteger.valueOf(1_000)
        val unit = when (family) {
            MeasurementFamily.COUNT -> IngredientUnit.COUNT
            MeasurementFamily.MASS -> if (large) IngredientUnit.KG else IngredientUnit.G
            MeasurementFamily.VOLUME -> if (large) IngredientUnit.L else IngredientUnit.ML
        }
        return Amount(display(unit), unit)
    }

    private fun display(unit: IngredientUnit): String =
        numerator.toBigDecimal().divide((denominator * unit.baseUnits).toBigDecimal(), 3, RoundingMode.CEILING)
            .stripTrailingZeros().toPlainString()

    /** Shows a quantity that a parent typed without rounding it. */
    fun displayEntry(unit: IngredientUnit): String {
        val (millionths, rest) = numerator.multiply(BigInteger.TEN.pow(6)).divideAndRemainder(denominator * unit.baseUnits)
        return if (rest.signum() == 0) BigDecimal(millionths, 6).stripTrailingZeros().toPlainString() else display(unit)
    }

    companion object {
        /** Rebuilds a quantity that was saved from its [numerator] and [denominator]. */
        fun saved(numerator: BigDecimal, denominator: BigDecimal) = reduced(numerator.toBigIntegerExact(), denominator.toBigIntegerExact())

        fun scaled(quantity: BigDecimal, unit: IngredientUnit, portions: Long = 1, recipeYield: Int = 1): ExactQuantity {
            val decimal = if (quantity.scale() < 0) quantity.setScale(0) else quantity
            return reduced(decimal.unscaledValue() * unit.baseUnits * BigInteger.valueOf(portions),
                BigInteger.TEN.pow(decimal.scale()) * BigInteger.valueOf(recipeYield.toLong()))
        }

        private fun reduced(numerator: BigInteger, denominator: BigInteger): ExactQuantity {
            val common = numerator.gcd(denominator)
            return ExactQuantity(numerator / common, denominator / common)
        }
    }
}

/** The lines of a recipe for a batch, in the order of the recipe. Repeated ingredients stay on their own lines. */
internal fun scaledIngredients(ingredients: List<IngredientDraft>, portions: Long, basePortions: Int): List<IngredientDraft> =
    ingredients.map {
        val scaled = ExactQuantity.scaled(it.quantity.toBigDecimal(), it.unit, portions, basePortions).amount(it.unit.family)
        IngredientDraft(it.name, scaled.quantity, scaled.unit)
    }

internal fun ingredientTotals(batches: List<ShoppingBatch>, recipes: Map<Long, ShoppingRecipe>): Map<IngredientKey, IngredientTotal> {
    val totals = mutableMapOf<IngredientKey, IngredientTotal>()
    for (batch in batches) {
        val recipe = recipes.getValue(batch.recipeId)
        for (ingredient in recipe.ingredients) {
            val quantity = ExactQuantity.scaled(ingredient.quantity, ingredient.unit, batch.plannedPortions, recipe.basePortions)
            val key = IngredientKey(ingredient.id, ingredient.unit.family)
            val prior = totals[key]
            totals[key] = IngredientTotal(ingredient.name, ingredient.section, if (prior == null) quantity else prior.quantity + quantity)
        }
    }
    return totals
}

internal fun shoppingLines(
    totals: Map<IngredientKey, IngredientTotal>, atHome: Map<IngredientKey, AtHomeEntry>, ticks: Map<IngredientKey, ExactQuantity>,
): List<ShoppingLine> =
    totals.map { (key, total) -> total.line(key, atHome[key], ticks[key]) }
        .sortedWith(compareBy({ it.name.lowercase() }, { it.family }, { it.ingredientId }))
