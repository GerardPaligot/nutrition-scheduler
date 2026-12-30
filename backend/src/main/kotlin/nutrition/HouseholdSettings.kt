package nutrition

import io.ktor.http.HttpStatusCode
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.jdbc.*
import java.time.DayOfWeek

@Serializable
private data class HouseholdSettings(val weekStartsOn: DayOfWeek)

/** `previous` is the day that the parent saw. Without a version, it shows whether another device saved since. */
@Serializable
private data class HouseholdSettingsEdit(val weekStartsOn: DayOfWeek, val previous: DayOfWeek)

internal fun Route.householdSettingsRoutes(database: Database, web: WebAccess) {
    route("/household/settings") {
        get {
            call.respond(HouseholdSettings(call.requireHousehold(database, web).weekStartsOn))
        }

        put {
            val access = call.requireHousehold(database, web, write = true)
            val edit = call.receive<HouseholdSettingsEdit>()
            val updated = database.query {
                Households.update({ (Households.id eq access.householdId) and (Households.weekStartsOn eq edit.previous) }) {
                    it[weekStartsOn] = edit.weekStartsOn
                }
            }
            if (updated == 0) {
                throw ApiError(HttpStatusCode.Conflict, "The first day of the week changed on another device. Reload the setting.")
            }
            call.respond(HouseholdSettings(edit.weekStartsOn))
        }
    }
}
