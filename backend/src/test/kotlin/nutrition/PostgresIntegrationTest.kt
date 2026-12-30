package nutrition

import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.HttpClient
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.serialization.json.*
import org.flywaydb.core.Flyway
import org.jetbrains.exposed.v1.jdbc.Database
import org.junit.jupiter.api.Tag
import java.util.UUID
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.select
import kotlin.test.*

/** The helpers that the integration tests share. A class that extends this one also gets its tag, so `./gradlew test` excludes it. */
@Tag("postgres")
abstract class PostgresIntegrationTest {
    internal val origin = "http://localhost:8080"

    internal fun JsonObject.order() = getValue("order").jsonObject

    internal fun JsonObject.sections() = getValue("sections").jsonArray.map { it.jsonPrimitive.content }

    internal fun JsonObject.uses() = Triple(text("name"), getValue("lastEaten").jsonPrimitive.contentOrNull, getValue("nextPlanned").jsonPrimitive.contentOrNull)

    internal inner class Device(private val client: HttpClient, val cookie: String, private val csrf: String) {
        suspend fun get(path: String) = client.get(path) { header(HttpHeaders.Cookie, cookie) }

        suspend fun send(method: HttpMethod, path: String, body: String) = client.request(path) {
            this.method = method
            writeHeaders(origin, cookie, csrf)
            setBody(body)
        }

        private suspend fun create(path: String, body: String): JsonObject {
            val response = send(HttpMethod.Post, path, body)
            assertEquals(HttpStatusCode.Created, response.status)
            return response.jsonObject()
        }

        /** A recipe for ten portions that needs 100 g of one ingredient for each portion. */
        suspend fun recipe(name: String, ingredient: String = name) = create("/api/recipes",
            """{"name":"$name","basePortions":10,"ingredients":[{"name":"$ingredient","quantity":"1","unit":"KG"}]}""").long("id")

        suspend fun member(name: String) = create("/api/members", """{"name":"$name","role":"ADULT"}""").long("id")

        suspend fun meal(draft: MealDraft) = create("/api/planner/meals", Json.encodeToString(draft))

        suspend fun editMeal(id: Long, draft: MealDraft, version: Long = 1) =
            send(HttpMethod.Put, "/api/planner/meals/$id", Json.encodeToString(draft.copy(version = version)))

        suspend fun removeMeal(id: Long, version: Long = 1) = send(HttpMethod.Delete, "/api/planner/meals/$id?version=$version", "")

        suspend fun batch(id: Long): JsonObject {
            val response = get("/api/batches/$id")
            assertEquals(HttpStatusCode.OK, response.status)
            return response.jsonObject()
        }

        /** Changes the fixed yield of a planned batch, by default from its latest version. */
        suspend fun planBatch(id: Long, fixed: Int?, version: Long? = null): HttpResponse {
            val current = batch(id)
            return send(HttpMethod.Put, "/api/batches/$id",
                """{"cookDate":${current["cookDate"]},"fixedYield":$fixed,"version":${version ?: current["version"]}}""")
        }

        suspend fun cook(batch: Long, portions: Int) {
            val current = get("/api/batches/$batch").jsonObject()
            assertEquals(HttpStatusCode.OK, send(HttpMethod.Post, "/api/batches/$batch/cook",
                """{"cookDate":${current["cookDate"]},"cookedYield":$portions,"version":${current["version"]}}""").status)
        }

        suspend fun planShopping(date: String) = this@PostgresIntegrationTest.planShopping(client, cookie, csrf, date)

        suspend fun shopping(week: ShoppingWeek): JsonObject {
            val response = get("/api/shopping?start=${week.start}&end=${week.end}")
            assertEquals(HttpStatusCode.OK, response.status)
            return response.jsonObject()
        }

        /** The line with this ingredient name and family. */
        suspend fun line(week: ShoppingWeek, name: String) =
            shopping(week).objects("ingredients").single { "${it.text("name")} ${it.text("family")}" == name }

        /** Ticks the quantity that [line] shows. */
        suspend fun tick(week: ShoppingWeek, line: JsonObject, ticked: Boolean = true) =
            send(HttpMethod.Put, "/api/shopping/tick", buildJsonObject {
                put("start", week.start)
                put("end", week.end)
                for (key in listOf("ingredientId", "family", "toBuy")) put(key, line.getValue(key))
                put("ticked", ticked)
            }.toString())

        suspend fun addItem(week: ShoppingWeek, name: String, amount: JsonObject? = null, section: String? = null) =
            send(HttpMethod.Post, "/api/shopping/items", buildJsonObject {
                put("start", week.start)
                put("end", week.end)
                put("name", name)
                put("amount", amount ?: JsonNull)
                put("section", section)
            }.toString())

        suspend fun moveGroup(moved: String, shown: List<String>, version: Long) =
            send(HttpMethod.Put, "/api/shopping/order/groups", buildJsonObject {
                put("version", version)
                put("moved", moved)
                putJsonArray("shown") { shown.forEach(::add) }
            }.toString())

        suspend fun moveEntry(group: String, moved: JsonObject, shown: List<JsonObject>, version: Long) =
            send(HttpMethod.Put, "/api/shopping/order/entries", buildJsonObject {
                put("version", version)
                put("group", group)
                put("moved", moved)
                putJsonArray("shown") { shown.forEach(::add) }
            }.toString())

        suspend fun defaultOrder(version: Long) = send(HttpMethod.Delete, "/api/shopping/order?version=$version", "")

        suspend fun orderVersion(week: ShoppingWeek) = shopping(week).order().long("version")

        /** Chooses a section for the ingredient of [line], from the section that it shows. */
        suspend fun chooseSection(line: JsonObject, section: String?) =
            send(HttpMethod.Put, "/api/ingredients/${line["ingredientId"]}/section", buildJsonObject {
                put("section", section)
                put("previous", line.getValue("section"))
            }.toString())

        suspend fun editItem(item: JsonObject, name: String = item.text("name"), section: String? = null) =
            send(HttpMethod.Put, "/api/shopping/items/${item["id"]}", buildJsonObject {
                put("name", name)
                put("amount", JsonNull)
                put("section", section)
                put("sectionChanged", true)
                put("version", item.getValue("version"))
            }.toString())

        suspend fun week(date: String) = get("/api/planner?week=$date").jsonObject().objects("meals")

        suspend fun batches(date: String) = get("/api/batches?week=$date").jsonObject().objects("batches")

        suspend fun weekStartsOn() = get("/api/household/settings").jsonObject().text("weekStartsOn")

        suspend fun startWeek(day: String, previous: String) =
            send(HttpMethod.Put, "/api/household/settings", """{"weekStartsOn":"$day","previous":"$previous"}""")

        suspend fun history() = get("/api/planner/recipes").jsonObject().objects("recipes")

        suspend fun preview(from: String, to: String): JsonObject {
            val response = get("/api/planner/copy?from=$from&to=$to")
            assertEquals(HttpStatusCode.OK, response.status)
            return response.jsonObject()
        }

        suspend fun copy(preview: JsonObject, meals: List<JsonObject> = preview.objects("meals")) =
            send(HttpMethod.Post, "/api/planner/copy", buildJsonObject {
                put("from", preview.getValue("from"))
                put("to", preview.getValue("to"))
                putJsonArray("meals") {
                    for (meal in meals) addJsonObject {
                        put("id", meal.getValue("id"))
                        put("version", meal.getValue("version"))
                        put("batchVersion", (meal["batch"] as? JsonObject)?.get("version") ?: JsonNull)
                    }
                }
            }.toString())
    }

    internal suspend fun ApplicationTestBuilder.device(database: Database, household: String): Device {
        val (cookie, csrf) = pair(database, household)
        return Device(client, cookie, csrf)
    }

    internal data class ShoppingWeek(val start: String, val end: String)

    internal fun amount(quantity: String, unit: String) = buildJsonObject {
        put("quantity", quantity)
        put("unit", unit)
    }

    /** Plans twelve portions that need 800 g of pasta, and onions both by count and by weight. Returns the batch ID. */
    internal suspend fun planShopping(client: HttpClient, cookie: String, csrf: String, date: String): Long {
        suspend fun create(path: String, body: String): JsonObject {
            val response = client.post(path) {
                writeHeaders(origin, cookie, csrf)
                setBody(body)
            }
            assertEquals(HttpStatusCode.Created, response.status)
            return response.jsonObject()
        }
        val recipe = create("/api/recipes", """{"name":"Bolognese","basePortions":12,"ingredients":[
            {"name":"Pasta","quantity":"800","unit":"G"},{"name":"Onion","quantity":"3"},{"name":"Onion","quantity":"200","unit":"G"}]}""")
        val diner = create("/api/members", """{"name":"Lou","role":"CHILD"}""")
        return create("/api/planner/meals", """{"date":"$date","slot":"DINNER","recipeId":${recipe["id"]},"dinerIds":[${diner["id"]}],
            "portionOverride":12,"newCookDate":"$date"}""").getValue("batchId").jsonPrimitive.long
    }

    internal fun lineRequest(week: ShoppingWeek, line: JsonObject): Map<String, JsonElement> =
        mapOf("start" to JsonPrimitive(week.start), "end" to JsonPrimitive(week.end)) +
            line.filterKeys { it in setOf("ingredientId", "family", "version") }

    internal suspend fun ApplicationTestBuilder.usePairingKey(key: String, cookie: String? = null) = client.post("/api/pair") {
        header(HttpHeaders.Origin, origin)
        if (cookie != null) header(HttpHeaders.Cookie, cookie)
        contentType(ContentType.Application.Json)
        setBody("""{"key":"$key"}""")
    }

    internal fun householdId(name: String) = Households.select(Households.id).where { Households.name eq name }.single()[Households.id]

    internal suspend fun ApplicationTestBuilder.pair(database: Database, household: String, manager: Boolean = false): Pair<String, String> {
        val response = usePairingKey(database.query { offerKey(householdId(household), manager).key })
        assertEquals(HttpStatusCode.OK, response.status)
        val token = response.jsonObject().getValue("csrfToken").jsonPrimitive.content
        return checkNotNull(response.headers[HttpHeaders.SetCookie]).substringBefore(';') to token
    }

    internal fun withHouseholds(checkDatabase: (Database) -> Unit) = withSchema { source, migrate ->
        migrate("latest")
        source.connection.use { connection ->
            connection.createStatement().use {
                it.executeUpdate("INSERT INTO households (name) VALUES ('Main household'), ('Other household')")
            }
        }
        checkDatabase(Database.connect(source))
    }

    /** Gives an empty schema, and a function that migrates it to a version. */
    internal fun withSchema(check: (HikariDataSource, (String) -> Unit) -> Unit) {
        val schema = "integration_" + UUID.randomUUID().toString().replace("-", "")
        val baseUrl = System.getenv("TEST_DATABASE_URL") ?: error("Set TEST_DATABASE_URL for integrationTest.")
        val separator = if ('?' in baseUrl) "&" else "?"
        HikariDataSource(HikariConfig().apply {
            jdbcUrl = "$baseUrl${separator}currentSchema=$schema"
            username = System.getenv("TEST_DATABASE_USER") ?: "nutrition"
            password = System.getenv("TEST_DATABASE_PASSWORD") ?: ""
            maximumPoolSize = 3
        }).use { source ->
            try {
                check(source) { target -> Flyway.configure().dataSource(source).schemas(schema).target(target).load().migrate() }
            } finally {
                source.connection.use { connection ->
                    connection.createStatement().use { it.execute("DROP SCHEMA IF EXISTS \"$schema\" CASCADE") }
                }
            }
        }
    }
}

internal fun HttpRequestBuilder.writeHeaders(origin: String, cookie: String, csrf: String) {
    header(HttpHeaders.Origin, origin)
    header(HttpHeaders.Cookie, cookie)
    header("X-CSRF-Token", csrf)
    contentType(ContentType.Application.Json)
}

internal suspend fun HttpResponse.jsonObject() = Json.parseToJsonElement(bodyAsText()).jsonObject

internal fun JsonObject.long(key: String) = getValue(key).jsonPrimitive.long

internal fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

internal fun JsonObject.flag(key: String) = getValue(key).jsonPrimitive.boolean

internal fun JsonObject.objects(key: String) = getValue(key).jsonArray.map { it.jsonObject }
