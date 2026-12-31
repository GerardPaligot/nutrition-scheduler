package nutrition

import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.serialization.json.*
import kotlin.test.*

class RecipesIntegrationTest : PostgresIntegrationTest() {
    @Test
    fun `recipe writes are private transactional and protected against stale versions`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val (cookie, csrf) = pair(database, "Main household")
            val (otherCookie, otherCsrf) = pair(database, "Other household")
            val recipe = """{"name":"Bolognese","basePortions":12,"ingredients":[{"name":"Onion","quantity":"0.5"}],"steps":["First","Second"]}"""
            val saved = client.post("/api/recipes") {
                writeHeaders(origin, cookie, csrf)
                setBody(recipe)
            }
            assertEquals(HttpStatusCode.Created, saved.status)
            val id = Json.parseToJsonElement(saved.bodyAsText()).jsonObject.getValue("id").jsonPrimitive.long
            val path = "/api/recipes/$id"

            val hidden = client.get(path) { header(HttpHeaders.Cookie, otherCookie) }
            assertEquals(HttpStatusCode.NotFound, hidden.status)
            val forbiddenEdit = client.put(path) {
                writeHeaders(origin, otherCookie, otherCsrf)
                setBody(recipe.dropLast(1) + ""","version":1}""")
            }
            assertEquals(HttpStatusCode.NotFound, forbiddenEdit.status)
            val otherCatalog = client.get("/api/ingredients") { header(HttpHeaders.Cookie, otherCookie) }
            assertEquals("[]", otherCatalog.bodyAsText())

            val invalid = client.put(path) {
                writeHeaders(origin, cookie, csrf)
                setBody(recipe.dropLast(1).replace("\"0.5\"", "\"0\"") + ""","version":1}""")
            }
            assertEquals(HttpStatusCode.BadRequest, invalid.status)
            val update = client.put(path) {
                writeHeaders(origin, cookie, csrf)
                setBody(recipe.dropLast(1).replace("12", "6") + ""","version":1}""")
            }
            assertEquals(HttpStatusCode.OK, update.status)
            val stale = client.put(path) {
                writeHeaders(origin, cookie, csrf)
                setBody(recipe.dropLast(1) + ""","version":1}""")
            }
            assertEquals(HttpStatusCode.Conflict, stale.status)
            val detail = client.get(path) { header(HttpHeaders.Cookie, cookie) }
            val current = Json.parseToJsonElement(detail.bodyAsText()).jsonObject
            assertEquals(6, current.getValue("basePortions").jsonPrimitive.int)
            assertEquals("0.5", current.getValue("ingredients").jsonArray.single().jsonObject.getValue("quantity").jsonPrimitive.content)
            assertEquals(listOf("First", "Second"), current.getValue("steps").jsonArray.map { it.jsonPrimitive.content })
        }
    }
}
