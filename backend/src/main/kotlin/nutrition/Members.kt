package nutrition

import io.ktor.http.*
import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.jdbc.*

internal object Members : Table("members") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val name = varchar("name", 120)
    val role = enumerationByName<MemberRole>("role", 5)
    override val primaryKey = PrimaryKey(id)
}

@Serializable
internal enum class MemberRole { ADULT, CHILD }

@Serializable
internal data class MemberDraft(val name: String, val role: MemberRole) {
    fun validated() = copy(name = requiredName(name, "member"))
}

/** `previous` is the member that the parent saw. Without a version, it shows whether another device saved since. */
@Serializable
private data class MemberEdit(val name: String, val role: MemberRole, val previous: MemberDraft)

@Serializable
private data class Member(val id: Long, val name: String, val role: MemberRole)

internal fun requiredName(value: String, label: String): String {
    val name = value.trim()
    if (name.isEmpty() || name.length > 120 || name.any { it.isISOControl() }) {
        invalid("Enter a $label name of 1 to 120 characters.")
    }
    return name
}

internal fun ApplicationCall.resourceId(): Long =
    parameters["id"]?.toLongOrNull()?.takeIf { it > 0 } ?: invalid("Invalid identifier.")

internal fun missing(label: String): Nothing = throw ApiError(HttpStatusCode.NotFound, "$label was not found.")

internal fun Route.memberRoutes(database: Database, web: WebAccess) {
    route("/members") {
        get {
            val access = call.requireHousehold(database, web)
            val items = database.query {
                Members.selectAll().where { Members.householdId eq access.householdId }
                    .orderBy(Members.id).map { Member(it[Members.id], it[Members.name], it[Members.role]) }
            }
            call.respond(items)
        }

        post {
            val access = call.requireHousehold(database, web, write = true)
            val draft = call.receive<MemberDraft>().validated()
            val member = database.query {
                val id = Members.insert {
                    it[householdId] = access.householdId
                    it[name] = draft.name
                    it[role] = draft.role
                }[Members.id]
                Member(id, draft.name, draft.role)
            }
            call.respond(HttpStatusCode.Created, member)
        }

        put("/{id}") {
            val access = call.requireHousehold(database, web, write = true)
            val id = call.resourceId()
            val edit = call.receive<MemberEdit>()
            val draft = MemberDraft(edit.name, edit.role).validated()
            database.query {
                val scope = (Members.id eq id) and (Members.householdId eq access.householdId)
                val seen = (Members.name eq edit.previous.name) and (Members.role eq edit.previous.role)
                val updated = Members.update({ scope and seen }) {
                    it[name] = draft.name
                    it[role] = draft.role
                }
                if (updated == 0) {
                    if (Members.select(Members.id).where { scope }.empty()) missing("Member")
                    throw ApiError(HttpStatusCode.Conflict, "This member changed on another device. Reload the member.")
                }
            }
            call.respond(Member(id, draft.name, draft.role))
        }
    }
}
