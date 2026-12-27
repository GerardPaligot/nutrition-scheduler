package nutrition

import java.math.BigDecimal
import java.math.RoundingMode
import java.text.Normalizer

private class Measure(val unit: IngredientUnit, val factor: Long = 1)

private val measures: Map<String, Measure> = buildMap {
    fun add(measure: Measure, vararg names: String) = names.forEach { put(it, measure) }
    add(Measure(IngredientUnit.G), "g", "gr", "grs", "gm", "gms", "gram", "grams", "gramme", "grammes")
    add(Measure(IngredientUnit.KG), "kg", "kgs", "kilo", "kilos", "kilogram", "kilograms", "kilogramme", "kilogrammes")
    add(Measure(IngredientUnit.ML), "ml", "mls", "millilitre", "millilitres", "milliliter", "milliliters")
    add(Measure(IngredientUnit.ML, 10), "cl", "cls", "centilitre", "centilitres", "centiliter", "centiliters")
    add(Measure(IngredientUnit.ML, 100), "dl", "dls", "decilitre", "decilitres", "deciliter", "deciliters")
    add(Measure(IngredientUnit.L), "l", "ltr", "ltrs", "litre", "litres", "liter", "liters")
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

/** Small French measures whose first word alone can be a count: "6 noix", "1 noix de coco", "2 filets de poisson". */
private val uncertainPhrase = Regex("\\b(?:(?:noix|noisettes?) de (?:beurre|margarine)|" +
    "filets? (?:de|d) (?:huile|jus|citron|vinaigre|miel|sirop|creme|lait|eau|vin))\\b")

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
private val clearDenominators = setOf(2, 3, 4, 5, 6, 8, 10).map(Int::toBigDecimal)

private const val LINE_LIMIT = 200
private const val DECIMAL_PLACES = 6
private val quantityLimit = BigDecimal.TEN.pow(9)

/** The value as the API stores it, or null when it is unclear or does not fit. A count has no [measure]. */
private fun quantity(match: MatchResult, measure: Measure?): String? {
    val (whole, top, bottom, integer, decimals) = match.destructured
    val factor = (measure?.factor ?: 1).toBigDecimal()
    val value = if (integer.isNotEmpty()) {
        // "1,500" and "1.500" are one and a half or fifteen hundred, depending on the country.
        if (decimals.length == 3 && integer.any { it != '0' }) return null
        ("$integer.${decimals.ifEmpty { "0" }}".toBigDecimal() * factor).stripTrailingZeros()
            .also { if (it.scale() > DECIMAL_PLACES) return null }
    } else {
        val numerator = top.toBigDecimal()
        val denominator = bottom.toBigDecimal()
        if (denominator !in clearDenominators || numerator.signum() == 0 || numerator >= denominator) return null
        // "2/3 carottes" can also mean two or three.
        if (measure == null && whole.isEmpty() && numerator > BigDecimal.ONE) return null
        // A third has no exact decimal value. It is cut, because three thirds must not exceed one.
        ((whole.ifEmpty { "0" }.toBigDecimal() * denominator + numerator) * factor)
            .divide(denominator, DECIMAL_PLACES, RoundingMode.DOWN)
    }
    return value.takeIf { it.signum() > 0 && it < quantityLimit }?.stripTrailingZeros()?.toPlainString()
}

private fun words(name: String) = Normalizer.normalize(name.replace(elidedArticle, ""), Normalizer.Form.NFD)
    .replace(accents, "").lowercase().split(Regex("""\P{L}+""")).filter { it.isNotEmpty() }

/** Reads "800 g de pâtes" or "1/2 onion". Returns null when the line cannot be converted with certainty. */
internal fun parseIngredientLine(text: String): IngredientDraft? {
    if (text.length > LINE_LIMIT) return null
    val line = collapseSpaces(text.replace(vulgarFraction) { " " + Normalizer.normalize(it.value, Normalizer.Form.NFKD) })
    val match = leadingNumber.matchEntire(line) ?: return null
    val rest = match.groupValues[6]
    val start = leadingUnit.matchEntire(rest)
    val measure = start?.let { measures[it.groupValues[2].lowercase()] }

    val name = if (measure != null) start.groupValues[3].replace(leadingArticle, "") else rest.removePrefix(" ")
    if (name.length > 120 || name.firstOrNull()?.isLetter() != true) return null
    val words = words(name)
    if (words.first() in joiningWords) return null

    if (measure != null) {
        if (secondAmount.containsMatchIn(name)) return null
        return quantity(match, measure)?.let { IngredientDraft(name, it, measure.unit) }
    }
    if (!rest.startsWith(' ') || name.any(Char::isDigit)) return null
    if (words.any { it in uncertainWords } || uncertainPhrase.containsMatchIn(words.joinToString(" "))) return null
    return quantity(match, null)?.let { IngredientDraft(name, it, IngredientUnit.COUNT) }
}
