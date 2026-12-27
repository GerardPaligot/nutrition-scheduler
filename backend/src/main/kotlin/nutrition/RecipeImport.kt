package nutrition

import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.*
import org.jetbrains.exposed.v1.jdbc.Database
import org.jsoup.Jsoup

@Serializable
private data class RecipeLink(val url: String)

/** The [line] is null when the text of the website needs a correction. */
@Serializable
internal data class ImportedIngredient(val text: String, val line: IngredientDraft?)

/** Fills the recipe editor. Nothing is saved until the parent saves the form. */
@Serializable
internal data class RecipeImport(
    val name: String,
    val basePortions: Int?,
    val ingredients: List<ImportedIngredient>,
    val steps: List<String>,
)

// Recipe data is a few levels deep. The limit keeps the recursive functions below, and the JSON library, safe.
private const val NESTING_LIMIT = 100

// In Unicode mode, \s also matches the no-break spaces.
private val spaces = Regex("(?U)\\s+")
private const val SERVINGS =
    "servings?|serves|portions?|personnes?|people|persons?|parts?|convives?"
private val clearYield = Regex("(?:(?:pour|for|$SERVINGS)\\s*:?\\s*)?([0-9]+)(?:\\s*(?:$SERVINGS))?", RegexOption.IGNORE_CASE)

internal fun collapseSpaces(text: String) = text.replace(spaces, " ").trim()

private fun plainText(html: String) = collapseSpaces(Jsoup.parseBodyFragment(html).text())

private fun plainLines(html: String): List<String> {
    val body = Jsoup.parseBodyFragment(html).body()
    body.allElements.filter { it.isBlock }.forEach { it.prependText("\n").appendText("\n") }
    return body.wholeText().lines().map(::collapseSpaces).filter { it.isNotEmpty() }
}

private fun JsonElement?.string() = (this as? JsonPrimitive)?.contentOrNull

private fun JsonElement?.plain() = string()?.let(::plainText).orEmpty()

private fun JsonElement?.items(): List<JsonElement> = when (this) {
    null, JsonNull -> emptyList()
    is JsonArray -> this
    else -> listOf(this)
}

private fun JsonObject.isA(type: String) =
    get("@type").items().any { it.string()?.substringAfterLast('/') == type }

private fun nesting(json: String): Int {
    var depth = 0
    var deepest = 0
    var quoted = false
    var index = 0
    while (index < json.length) {
        when (json[index]) {
            '"' -> quoted = !quoted
            '\\' -> index++
            '{', '[' -> if (!quoted) deepest = maxOf(deepest, ++depth)
            '}', ']' -> if (!quoted) depth--
        }
        index++
    }
    return deepest
}

private fun parseBlock(json: String): JsonElement? = try {
    if (nesting(json) > NESTING_LIMIT) null else Json.parseToJsonElement(json)
} catch (_: SerializationException) {
    null
}

/** Finds the recipes in arrays, in a graph, or inside another object. The outermost ones come first. */
private fun recipesIn(blocks: List<JsonElement>): List<JsonObject> = buildList {
    val queue = ArrayDeque(blocks)
    while (queue.isNotEmpty()) {
        when (val element = queue.removeFirst()) {
            is JsonArray -> queue.addAll(element)
            is JsonObject -> {
                if (element.isA("Recipe")) add(element)
                queue.addAll(element.values)
            }
            is JsonPrimitive -> Unit
        }
    }
}

/** The name or text of an object that holds nothing else. Another field can hold the quantity. */
private fun soleText(entry: JsonObject): String =
    entry.filterKeys { !it.startsWith('@') }.entries.singleOrNull()
        ?.takeIf { it.key == "name" || it.key == "text" }?.value.plain()

private fun ingredientTexts(recipe: JsonObject): List<String> =
    listOf("recipeIngredient", "ingredients").map { key ->
        when (val value = recipe[key]) {
            is JsonPrimitive -> value.contentOrNull?.let(::plainLines).orEmpty()
            else -> value.items().map { entry ->
                when (entry) {
                    is JsonPrimitive -> entry.plain()
                    is JsonObject -> soleText(entry).ifEmpty { entry.toString() }
                    is JsonArray -> entry.toString()
                }
            }.filter { it.isNotEmpty() }
        }
    }.firstOrNull { it.isNotEmpty() }.orEmpty()

private fun basePortions(recipe: JsonObject): Int? = recipe["recipeYield"].items()
    .map { clearYield.matchEntire(it.plain())?.groupValues?.get(1)?.toIntOrNull()?.takeIf { count -> count > 0 } }
    .distinct().singleOrNull()

private fun steps(instructions: JsonElement?): List<String> = when (instructions) {
    null, JsonNull -> emptyList()
    is JsonPrimitive -> plainLines(instructions.content)
    is JsonArray -> instructions.flatMap { if (it is JsonPrimitive) listOf(it.plain()) else steps(it) }
    is JsonObject -> {
        val name = instructions["name"].plain()
        val text = instructions["text"].plain()
        val parts = steps(instructions["itemListElement"]) + steps(instructions["item"])
        // The text of a step often repeats its parts.
        val content = listOf(text).filter { it.isNotEmpty() } +
            if (instructions.isA("HowToStep")) parts.filter { it !in text } else parts
        when {
            content.isEmpty() -> listOf(name)
            name.isNotEmpty() && instructions.isA("HowToSection") ->
                listOf("${name.trimEnd(':', ' ')}: ${content.first()}") + content.drop(1)
            else -> content
        }
    }
}.filter { it.isNotEmpty() }

internal fun recipeFrom(page: WebPage): RecipeImport {
    val document = Jsoup.parse(page.bytes.inputStream(), page.charset, "")
    val recipes = recipesIn(document.select("script[type^=application/ld+json]").mapNotNull { parseBlock(it.data()) })
    val recipe = recipes.firstOrNull { ingredientTexts(it).isNotEmpty() } ?: recipes.firstOrNull()
        ?: unusablePage("This page has no recipe data to import.")
    return RecipeImport(
        recipe["name"].plain(),
        basePortions(recipe),
        ingredientTexts(recipe).map { ImportedIngredient(it, parseIngredientLine(it)) },
        steps(recipe["recipeInstructions"]),
    )
}

internal fun Route.recipeImportRoutes(database: Database, web: WebAccess, pages: PageFetcher) {
    post("/recipes/import") {
        call.requireHousehold(database, web, write = true)
        val page = pages.fetch(call.receive<RecipeLink>().url)
        call.respond(withContext(Dispatchers.Default) { recipeFrom(page) })
    }
}
