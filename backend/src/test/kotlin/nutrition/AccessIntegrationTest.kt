package nutrition

import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.*
import kotlin.test.*

class AccessIntegrationTest : PostgresIntegrationTest() {
    @Test
    fun `pairing keys expire work once and only managers handle the devices of their household`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            suspend fun offer(name: String, manager: Boolean) = database.query { offerKey(householdId(name), manager).key }
            suspend fun devices(cookie: String) = client.get("/api/devices") { header(HttpHeaders.Cookie, cookie) }
            suspend fun remove(id: Long, cookie: String, csrf: String) =
                client.delete("/api/devices/$id") { writeHeaders(origin, cookie, csrf) }.status

            val raced = offer("Main household", manager = false)
            val attempts = coroutineScope { awaitAll(async { usePairingKey(raced) }, async { usePairingKey(raced) }) }
            assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.BadRequest), attempts.map { it.status }.toSet())
            val expired = offer("Main household", manager = false)
            database.query { exec("UPDATE pairing_keys SET expires_at = 0") }
            assertEquals(HttpStatusCode.BadRequest, usePairingKey(expired).status)

            val (manager, managerCsrf) = pair(database, "Main household", manager = true)
            val (member, memberCsrf) = pair(database, "Main household")
            val (foreign, foreignCsrf) = pair(database, "Other household", manager = true)
            assertEquals(HttpStatusCode.Forbidden, devices(member).status)
            assertEquals(HttpStatusCode.Forbidden, client.post("/api/devices/key") { writeHeaders(origin, member, memberCsrf) }.status)
            assertEquals(HttpStatusCode.Forbidden, client.post("/api/devices/key") { writeHeaders(origin, manager, "wrong") }.status)

            val listed = Json.parseToJsonElement(devices(manager).bodyAsText()).jsonArray.map { it.jsonObject }
            assertEquals(3, listed.size)
            val own = listed.single { it.getValue("current").jsonPrimitive.boolean }.getValue("id").jsonPrimitive.long
            assertEquals(HttpStatusCode.BadRequest, remove(own, manager, managerCsrf))
            assertEquals(HttpStatusCode.NotFound, remove(own, foreign, foreignCsrf))
            val memberId = listed.first().getValue("id").jsonPrimitive.long
            assertEquals(HttpStatusCode.Forbidden, remove(own, member, memberCsrf))
            assertEquals(HttpStatusCode.NoContent, remove(memberId, manager, managerCsrf))
            assertEquals(HttpStatusCode.Unauthorized, client.get("/api/recipes") { header(HttpHeaders.Cookie, member) }.status)

            val again = usePairingKey(offer("Main household", manager = false), manager)
            assertEquals(true, again.jsonObject().getValue("managesDevices").jsonPrimitive.boolean)
            assertEquals(HttpStatusCode.Unauthorized, devices(manager).status)
        }
    }

    @Test
    fun `an outdated edit never replaces a newer name or role of a member`() = withHouseholds { database ->
        testApplication {
            application { module(database, WebAccess(origin)) }
            val parent = device(database, "Main household")
            val partner = device(database, "Main household")
            val foreign = device(database, "Other household")
            val id = parent.member("Alex")
            suspend fun edit(device: Device, name: String, role: String, previous: String) = device.send(HttpMethod.Put, "/api/members/$id",
                """{"name":"$name","role":"$role","previous":$previous}""").status

            val first = """{"name":"Alex","role":"ADULT"}"""
            assertEquals(HttpStatusCode.OK, edit(parent, "Sasha", "ADULT", first))
            assertEquals(HttpStatusCode.Conflict, edit(partner, "Alexis", "ADULT", first))
            val second = """{"name":"Sasha","role":"ADULT"}"""
            assertEquals(HttpStatusCode.OK, edit(parent, "Sasha", "CHILD", second))
            assertEquals(HttpStatusCode.Conflict, edit(partner, "Alexis", "ADULT", second))
            val latest = """{"name":"Sasha","role":"CHILD"}"""
            assertEquals(HttpStatusCode.NotFound, edit(foreign, "Theirs", "ADULT", latest))
            // A page from before the check does not send the member that it saw.
            assertEquals(HttpStatusCode.BadRequest,
                partner.send(HttpMethod.Put, "/api/members/$id", """{"name":"Alexis","role":"ADULT"}""").status)
            assertEquals("""[{"id":$id,"name":"Sasha","role":"CHILD"}]""", partner.get("/api/members").bodyAsText())
        }
    }
}
