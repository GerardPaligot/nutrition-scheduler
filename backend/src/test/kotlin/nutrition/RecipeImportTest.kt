package nutrition

import io.ktor.http.HttpStatusCode
import nutrition.IngredientUnit.*
import kotlin.test.*

internal fun savedPage(name: String) = checkNotNull(PageFetcherTest::class.java.getResource("/pages/$name")).readBytes()

class RecipeImportTest {
    private fun read(vararg blocks: String, charset: String? = null) = recipeFrom(WebPage(
        blocks.joinToString("", "<html><head>", "</head></html>") { """<script type="application/ld+json">$it</script>""" }.toByteArray(),
        charset,
    ))

    private fun recipe(fields: String) = read("""{"@type":"Recipe",$fields}""")

    @Test
    fun `a French page fills the recipe with plain text`() {
        val expected = RecipeImport(
            "Pâtes à la crème & aux oignons", 4,
            listOf(
                ImportedIngredient("800 g de pâtes", IngredientDraft("pâtes", "800", G)),
                ImportedIngredient("25 cl de crème fraîche", IngredientDraft("crème fraîche", "250", ML)),
                ImportedIngredient("1/2 oignon", IngredientDraft("oignon", "0.5", COUNT)),
                ImportedIngredient("2 cuillères à soupe d'huile d'olive", null),
                ImportedIngredient("sel", null),
            ),
            listOf("Cuire les pâtes.", "Ajouter la crème.", "Servir <b>chaud</b>."),
        )
        // The charset comes from the page when the website does not declare it.
        assertEquals(expected, recipeFrom(WebPage(savedPage("french.html"), null)))
        assertEquals(expected, recipeFrom(WebPage(savedPage("french.html"), "UTF-8")))
    }

    @Test
    fun `an English page is read despite a broken block`() {
        assertEquals(
            RecipeImport(
                "Onion cookies", null,
                listOf(
                    ImportedIngredient("250g of flour", IngredientDraft("flour", "250", G)),
                    ImportedIngredient("1/2 onion", IngredientDraft("onion", "0.5", COUNT)),
                    ImportedIngredient("2 tablespoons of oil", null),
                    ImportedIngredient("salt", null),
                    ImportedIngredient("1/3 l milk", IngredientDraft("milk", "0.333333", L)),
                ),
                listOf("Chop the onion.", "Mix everything.", "Bake for 12 minutes."),
            ),
            recipeFrom(WebPage(savedPage("english.html"), null)),
        )
    }

    @Test
    fun `a page without recipe data is refused`() {
        val pages = listOf(savedPage("no-recipe.html"), ByteArray(0), "not a page".toByteArray(),
            """<script type="application/ld+json">{"@type":"RecipeCollection"}</script>""".toByteArray(),
            """<script type="application/ld+json">{"@type":"Recipe",</script>""".toByteArray())
        pages.forEach {
            val error = assertFailsWith<ApiError> { recipeFrom(WebPage(it, null)) }
            assertEquals(HttpStatusCode.UnprocessableEntity, error.status)
            assertEquals("This page has no recipe data to import.", error.message)
        }
    }

    @Test
    fun `deeply nested data is ignored and does not hide the recipe`() {
        val depth = 200_000
        val deepArray = "[".repeat(depth) + "]".repeat(depth)
        val deepObject = """{"@type":"Recipe","recipeInstructions":""".repeat(depth) + "1" + "}".repeat(depth)
        val good = """{"@type":"Recipe","name":"Soup [{\"[{"}"""
        assertEquals("Soup [{\"[{", read(deepArray, deepObject, """{"open":"""" + "[".repeat(1000), good).name)
        assertFailsWith<ApiError> { read(deepArray, deepObject) }
    }

    @Test
    fun `the first recipe with ingredients is used wherever it is`() {
        val empty = """{"@type":"Recipe","name":"Teaser"}"""
        val full = """{"@type":"http://schema.org/Recipe","name":"Soup","recipeIngredient":["1 leek"]}"""
        assertEquals("Soup", read(empty, """{"@type":"WebPage","mainEntity":$full}""").name)
        assertEquals("Soup", read("""[$empty,{"@graph":[$full]}]""").name)
        assertEquals("Teaser", read(empty, """{"@type":"Recipe","name":"Other"}""").name)
        assertEquals(RecipeImport("", null, emptyList(), emptyList()), read("""{"@type":"Recipe"}"""))
    }

    @Test
    fun `portions are filled only when every value is clear`() {
        val yields = mapOf(
            "4" to 4, "\"4\"" to 4, "\"4 personnes\"" to 4, "\"Pour 6 personnes\"" to 6, "\"Serves 4\"" to 4, "\"For 4 people\"" to 4,
            "\"4 servings\"" to 4, "\"Servings: 8\"" to 8, "\"1 portion\"" to 1, "\"6 parts\"" to 6, "\"2\u00A0convives\"" to 2,
            "[\"4\",\"4 personnes\"]" to 4, "[4,\"4\"]" to 4, "\"2147483647\"" to Int.MAX_VALUE,
            "\"24 cookies\"" to null, "\"4-6\"" to null, "\"4 à 6 personnes\"" to null, "[\"12\",\"12 muffins\"]" to null,
            "[\"4\",\"6\"]" to null, "0" to null, "-4" to null, "4.5" to null, "\"2147483648\"" to null, "\"\"" to null, "[]" to null,
            "null" to null, "{\"value\":4}" to null, "\"quatre\"" to null,
        )
        assertEquals(yields.toList(), yields.keys.map { it to recipe(""""recipeYield":$it""").basePortions })
    }

    @Test
    fun `no ingredient text disappears`() {
        fun texts(fields: String) = recipe(fields).ingredients.map { it.text }
        assertEquals(listOf("1 leek", "2 onions", "salt", """{"amount":"3"}"""),
            texts(""""recipeIngredient":["1 leek"," ","",{"name":"2 onions"},{"text":"salt"},{"amount":"3"},null]"""))
        // Another field can hold the quantity, so the parent sees the whole object.
        val structured = """{"@type":"PropertyValue","name":"flour","value":200,"unitText":"g"}"""
        assertEquals(listOf(ImportedIngredient(structured, null)), recipe(""""recipeIngredient":[$structured]""").ingredients)
        assertEquals(listOf("2 onions"), texts(""""recipeIngredient":[{"@type":"Thing","name":"2 onions"}]"""))
        assertEquals(listOf("1 leek", "2 onions"), texts(""""ingredients":["1 leek","2&nbsp;onions"]"""))
        assertEquals(listOf("1 leek", "2 onions"), texts(""""recipeIngredient":"1 leek<br>2 onions""""))
    }

    @Test
    fun `preparation steps are read from every schema form`() {
        fun steps(json: String) = recipe(""""recipeInstructions":$json""").steps
        assertEquals(listOf("Chop.", "Cook & stir.", "Serve."), steps(""""<p>Chop.</p><p>Cook &amp; <b>stir</b>.</p>\nServe.""""))
        assertEquals(listOf("Chop.", "Cook."), steps(""""<ol><li>Chop.</li><li>Cook.</li></ol>""""))
        assertEquals(listOf("Chop.", "Cook."), steps("""["Chop."," ",null,"Cook."]"""))
        assertEquals(
            listOf("Sauce: Chop.", "Simmer.", "Boil.", "Drain.", "Serve."),
            steps("""[
                {"@type":"HowToSection","name":"Sauce:","itemListElement":[
                    {"@type":"HowToStep","name":"First","text":"Chop."},{"@type":"HowToStep","text":"Simmer."}]},
                {"@type":"HowToStep","name":"Pasta","itemListElement":[
                    {"@type":"HowToDirection","text":"Boil."},{"@type":"HowToTip","text":"Drain."}]},
                {"@type":"HowToStep","name":"Serve."},
                {"@type":"HowToStep"}
            ]"""),
        )
        assertEquals(listOf("Sauce: Use a large pan.", "Chop.", "Simmer."), steps("""{"@type":"HowToSection","name":"Sauce",
            "text":"Use a large pan.","itemListElement":[{"@type":"HowToStep","text":"Chop."},{"@type":"HowToStep","text":"Simmer."}]}"""))
        assertEquals(listOf("Boil. Drain.", "Keep the water."), steps("""{"@type":"HowToStep","text":"Boil. Drain.","itemListElement":[
            {"@type":"HowToDirection","text":"Boil."},{"@type":"HowToDirection","text":"Drain."},{"@type":"HowToTip","text":"Keep the water."}]}"""))
        assertEquals(listOf("Chop.", "Cook."), steps("""{"@type":"ItemList","itemListElement":[
            {"@type":"ListItem","position":1,"item":{"@type":"HowToStep","text":"Chop."}},{"@type":"ListItem","item":"Cook."}]}"""))
        assertEquals(listOf("Chop."), steps("""{"@type":"ItemList","itemListElement":{"@type":"HowToStep","text":"Chop."}}"""))
    }
}
