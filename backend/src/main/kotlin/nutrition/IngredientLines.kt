package nutrition

import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode
import java.text.Normalizer

private class Measure(val unit: IngredientUnit, val factor: Long = 1)

private val measures: Map<String, Measure> = buildMap {
    fun add(measure: Measure, vararg names: String) = names.forEach { put(it, measure) }
    add(Measure(IngredientUnit.G), "g", "gr", "gram", "grams", "gramme", "grammes")
    add(Measure(IngredientUnit.KG), "kg", "kilo", "kilos", "kilogram", "kilograms", "kilogramme", "kilogrammes")
    add(Measure(IngredientUnit.ML), "ml", "millilitre", "millilitres", "milliliter", "milliliters")
    add(Measure(IngredientUnit.ML, 10), "cl", "centilitre", "centilitres", "centiliter", "centiliters")
    add(Measure(IngredientUnit.ML, 100), "dl", "decilitre", "decilitres", "deciliter", "deciliters")
    add(Measure(IngredientUnit.L), "l", "litre", "litres", "liter", "liters")
}

/** Words that make a count uncertain, without accents. A count of "tablespoons of oil" is not an ingredient. */
private val uncertainWords: Set<String> = measures.keys + setOf("c", "t", "halves") + listOf(
    "tablespoon", "tbsp", "tbs", "teaspoon", "tsp", "cup", "cuillere", "cuilleree", "cuil", "cuill", "cas", "cac", "cs", "cc",
    "oz", "ounce", "lb", "pound", "livre", "pint", "pinte", "quart", "gallon", "fl",
    "tasse", "verre", "glass", "bol", "bowl", "pinch", "pincee", "handful", "poignee",
    "dash", "splash", "drizzle", "drop", "goutte", "trait", "knob",
    "half", "demi", "demie", "quarter", "third", "tiers", "dozen", "douzaine",
    "mg", "milligram", "milligramme", "cm", "centimetre", "centimeter", "mm", "millimetre", "millimeter", "inch",
).flatMap { listOf(it, "${it}s", "${it}es") }

/** Words that join the number to something else: "2 or three onions", "2 x onions". */
private val joiningWords = setOf("a", "to", "or", "ou", "et", "and", "plus", "x")

private val vulgarFraction = Regex("[\u00BC-\u00BE\u2150-\u215E]")
private val leadingNumber = Regex("""(?:(?:([0-9]+) )?([0-9]+) ?[/⁄] ?([0-9]+)|([0-9]+)(?:[.,]([0-9]+))?)(.*)""")
private val leadingUnit = Regex("""( ?)(\p{L}+)(?: (.*))?""")
private val leadingArticle = Regex("""^(?:de l['’] ?|d['’] ?|(?:de la|of|des|du|de)(?: |$))""", RegexOption.IGNORE_CASE)
// "T55" and "70 %" describe an ingredient. Any other number can be a second amount.
private val secondAmount = Regex("""(?<![\p{L}°0-9])[0-9]++(?:[.,][0-9]++)?+(?! ?%)""")
private val elidedArticle = Regex("""(?<!\p{L})l['’]""", RegexOption.IGNORE_CASE)
private val accents = Regex("""\p{M}+""")
private val clearDenominators = setOf(2, 3, 4, 5, 6, 8, 10).map(Int::toBigInteger)

private const val LINE_LIMIT = 200
private const val DECIMAL_PLACES = 6
private val quantityLimit = BigDecimal.TEN.pow(9)

private class Amount(
    val numerator: BigInteger,
    val denominator: BigInteger,
    val written: Written,
) {
    enum class Written { DECIMAL, FRACTION, SEVERAL_PARTS }

    /** The value as the API stores it, or null when it does not fit. */
    fun quantity(factor: Long = 1): String? {
        val dividend = (numerator * factor.toBigInteger()).toBigDecimal()
        // A third has no exact decimal value. It is cut, because three thirds must not exceed one.
        val value = dividend.divide(denominator.toBigDecimal(), DECIMAL_PLACES, RoundingMode.DOWN)
        val exact = (value * denominator.toBigDecimal()).compareTo(dividend) == 0
        if (written == Written.DECIMAL && !exact) return null
        return value.takeIf { it.signum() > 0 && it < quantityLimit }?.stripTrailingZeros()?.toPlainString()
    }
}

private fun amount(match: MatchResult): Amount? {
    val (whole, top, bottom, integer, decimals) = match.destructured
    if (integer.isNotEmpty()) {
        val units = integer.toBigInteger()
        // "1,500" and "1.500" are one and a half or fifteen hundred, depending on the country.
        if (decimals.length == 3 && units.signum() > 0) return null
        return Amount((integer + decimals).toBigInteger(), BigInteger.TEN.pow(decimals.length), Amount.Written.DECIMAL)
    }
    val numerator = top.toBigInteger()
    val denominator = bottom.toBigInteger()
    if (denominator !in clearDenominators || numerator.signum() == 0 || numerator >= denominator) return null
    val several = whole.isEmpty() && numerator > BigInteger.ONE
    return Amount((whole.toBigIntegerOrNull() ?: BigInteger.ZERO) * denominator + numerator, denominator,
        if (several) Amount.Written.SEVERAL_PARTS else Amount.Written.FRACTION)
}

private fun words(name: String) = Normalizer.normalize(name.replace(elidedArticle, ""), Normalizer.Form.NFD)
    .replace(accents, "").lowercase().split(Regex("""\P{L}+""")).filter { it.isNotEmpty() }

/** Reads "800 g de pâtes" or "1/2 onion". Returns null when the line cannot be converted with certainty. */
internal fun parseIngredientLine(text: String): IngredientDraft? {
    if (text.length > LINE_LIMIT) return null
    val line = collapseSpaces(text.replace(vulgarFraction) { " " + Normalizer.normalize(it.value, Normalizer.Form.NFKD) })
    val match = leadingNumber.matchEntire(line) ?: return null
    val amount = amount(match) ?: return null
    val rest = match.groupValues[6]
    val start = leadingUnit.matchEntire(rest)
    val measure = start?.let { measures[it.groupValues[2].lowercase()] }

    val name = if (measure != null) start.groupValues[3].replace(leadingArticle, "") else rest.removePrefix(" ")
    if (name.length > 120 || name.firstOrNull()?.isLetter() != true) return null
    val words = words(name)
    if (words.first() in joiningWords) return null

    if (measure != null) {
        if (secondAmount.containsMatchIn(name)) return null
        return amount.quantity(measure.factor)?.let { IngredientDraft(name, it, measure.unit) }
    }
    // "2/3 carottes" can also mean two or three.
    if (!rest.startsWith(' ') || amount.written == Amount.Written.SEVERAL_PARTS) return null
    if (name.any(Char::isDigit) || words.any { it in uncertainWords }) return null
    return amount.quantity()?.let { IngredientDraft(name, it, IngredientUnit.COUNT) }
}
