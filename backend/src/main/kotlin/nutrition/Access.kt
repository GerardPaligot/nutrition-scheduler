package nutrition

import io.ktor.http.*
import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.jdbc.*
import org.jetbrains.exposed.v1.jdbc.transactions.transaction
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.DayOfWeek
import java.time.Instant
import java.util.Base64

internal object Households : Table("households") {
    val id = long("id").autoIncrement()
    val name = text("name")
    val weekStartsOn = enumerationByName<DayOfWeek>("week_starts_on", 9).default(DayOfWeek.MONDAY)
    val shoppingOrderVersion = long("shopping_order_version").default(0)
    override val primaryKey = PrimaryKey(id)
}

private object Devices : Table("devices") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val name = text("name")
    val manager = bool("manager")
    val tokenHash = varchar("token_hash", 64)
    val csrfToken = varchar("csrf_token", 64)
    val pairedAt = long("paired_at")
    override val primaryKey = PrimaryKey(id)
}

private object PairingKeys : Table("pairing_keys") {
    val keyHash = varchar("key_hash", 64)
    val householdId = reference("household_id", Households.id)
    val manager = bool("manager")
    val expiresAt = long("expires_at")
    override val primaryKey = PrimaryKey(keyHash)
}

private const val DEVICE_COOKIE = "nutrition_device"
// Browsers keep a cookie for 400 days at most. Each page load renews it.
private const val DEVICE_SECONDS = 400L * 24 * 60 * 60
private const val KEY_SECONDS = 10L * 60
// No I, L, O or U, which are easy to misread.
private const val KEY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
private const val KEY_LENGTH = 10
private val tokenPattern = Regex("[A-Za-z0-9_-]{43}")
private val random = SecureRandom()
private val encoder = Base64.getUrlEncoder().withoutPadding()

internal class ApiError(val status: HttpStatusCode, override val message: String) : RuntimeException(message)

internal fun invalid(message: String): Nothing = throw ApiError(HttpStatusCode.BadRequest, message)

@Serializable
internal data class ErrorResponse(val message: String)

@Serializable
private data class PairRequest(val key: String)

@Serializable
internal data class PairingKey(val key: String, val expiresAt: Long)

@Serializable
private data class PairedDevice(val id: Long, val name: String, val pairedAt: Long, val current: Boolean)

@Serializable
internal data class DeviceSession(val householdName: String, val managesDevices: Boolean, val csrfToken: String)

internal data class HouseholdAccess(
    val householdId: Long,
    val deviceId: Long,
    val session: DeviceSession,
    val weekStartsOn: DayOfWeek,
)

internal data class WebAccess(val origin: String) {
    private val uri = URI(origin)
    val secure = uri.scheme == "https"

    init {
        require(uri.scheme in setOf("http", "https") && uri.host != null &&
            uri.rawPath.isEmpty() && uri.userInfo == null && uri.query == null && uri.fragment == null
        ) { "APP_ORIGIN must be an origin, such as https://meals.example.com" }
    }
}

private fun newToken() = encoder.encodeToString(ByteArray(32).also(random::nextBytes))

private fun sha256(value: String) =
    encoder.encodeToString(MessageDigest.getInstance("SHA-256").digest(value.toByteArray()))

private fun newPairingKey() = String(CharArray(KEY_LENGTH) { KEY_ALPHABET[random.nextInt(KEY_ALPHABET.length)] })

internal fun normalizeKey(key: String) = key.uppercase().filter { it in '0'..'9' || it in 'A'..'Z' }

internal fun deviceName(userAgent: String?): String = when {
    userAgent.orEmpty().startsWith("nutrition-command/") -> "Command line"
    else -> listOf("iPhone", "iPad", "Android", "Macintosh", "Windows", "Linux")
        .find { userAgent.orEmpty().contains(it) }
        ?.replace("Macintosh", "Mac or iPad") ?: "Unknown device"
}

internal suspend fun <T> Database.query(block: JdbcTransaction.() -> T): T =
    withContext(Dispatchers.IO) { transaction(this@query, statement = block) }

/**
 * A transaction in which every read sees the same data, so that a concurrent edit cannot mix old and new rows.
 * A function that takes it as its receiver runs only inside [Database.snapshot].
 */
internal class Snapshot private constructor() {
    companion object {
        suspend fun <T> run(database: Database, block: Snapshot.() -> T): T = database.query {
            // PostgreSQL accepts this only before the first query. Exposed runs it again with the block after a conflict.
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            Snapshot().block()
        }
    }
}

internal suspend fun <T> Database.snapshot(block: Snapshot.() -> T): T = Snapshot.run(this, block)

internal fun provision(database: Database, args: List<String>): PairingKey {
    require(args.size == 1) { """Usage: provision "Household name"""" }
    val name = args.single()
    require(name.isNotBlank() && name.length <= 120) { "Enter a household name of 1 to 120 characters." }
    return transaction(database) {
        exec("LOCK TABLE households IN SHARE ROW EXCLUSIVE MODE")
        check(Households.selectAll().empty()) { "A household is already configured." }
        offerKey(Households.insert { it[Households.name] = name.trim() }[Households.id], manager = true)
    }
}

/** Gives access again when the managing device is lost. */
internal fun managerKey(database: Database): PairingKey = transaction(database) {
    val household = checkNotNull(Households.selectAll().singleOrNull()) { "Provision the household first." }
    offerKey(household[Households.id], manager = true)
}

internal fun JdbcTransaction.offerKey(householdId: Long, manager: Boolean): PairingKey {
    val now = Instant.now().epochSecond
    val key = newPairingKey()
    PairingKeys.deleteWhere { expiresAt lessEq now }
    PairingKeys.insert {
        it[keyHash] = sha256(key)
        it[PairingKeys.householdId] = householdId
        it[PairingKeys.manager] = manager
        it[expiresAt] = now + KEY_SECONDS
    }
    return PairingKey(key.chunked(KEY_LENGTH / 2).joinToString("-"), now + KEY_SECONDS)
}

internal fun ApplicationCall.checkOrigin(web: WebAccess) {
    if (request.header(HttpHeaders.Origin) != web.origin) {
        throw ApiError(HttpStatusCode.Forbidden, "Request origin is not allowed.")
    }
}

internal suspend fun ApplicationCall.requireHousehold(database: Database, web: WebAccess, write: Boolean = false): HouseholdAccess {
    if (write) checkOrigin(web)
    val token = deviceToken() ?: unauthorized()
    val access = database.query {
        (Devices innerJoin Households).selectAll()
            .where { Devices.tokenHash eq sha256(token) }
            .singleOrNull()
            ?.let {
                HouseholdAccess(it[Devices.householdId], it[Devices.id],
                    DeviceSession(it[Households.name], it[Devices.manager], it[Devices.csrfToken]),
                    it[Households.weekStartsOn])
            }
    } ?: unauthorized()
    if (write && request.header("X-CSRF-Token") != access.session.csrfToken) {
        throw ApiError(HttpStatusCode.Forbidden, "Invalid request token.")
    }
    return access
}

private suspend fun ApplicationCall.requireManager(database: Database, web: WebAccess, write: Boolean = false): HouseholdAccess {
    val access = requireHousehold(database, web, write)
    if (!access.session.managesDevices) {
        throw ApiError(HttpStatusCode.Forbidden, "Manage devices on the device that manages the household.")
    }
    return access
}

private fun ApplicationCall.deviceToken() = request.cookies[DEVICE_COOKIE]?.takeIf(tokenPattern::matches)

private fun ApplicationCall.rememberDevice(token: String, web: WebAccess) =
    response.cookies.append(DEVICE_COOKIE, token, maxAge = DEVICE_SECONDS, path = "/api",
        secure = web.secure, httpOnly = true, extensions = mapOf("SameSite" to "Lax"))

private fun unauthorized(): Nothing = throw ApiError(HttpStatusCode.Unauthorized, "Pair this device to continue.")

internal fun Route.accessRoutes(database: Database, web: WebAccess) {
    get("/session") {
        val session = call.requireHousehold(database, web).session
        call.rememberDevice(checkNotNull(call.deviceToken()), web)
        call.respond(session)
    }

    post("/pair") {
        call.checkOrigin(web)
        val key = sha256(normalizeKey(call.receive<PairRequest>().key))
        val previous = call.deviceToken()?.let(::sha256)
        val userAgent = call.request.header(HttpHeaders.UserAgent)
        val token = newToken()
        val session = database.query {
            val now = Instant.now().epochSecond
            val offered = (PairingKeys innerJoin Households).selectAll()
                .where { (PairingKeys.keyHash eq key) and (PairingKeys.expiresAt greater now) }.singleOrNull()
            // The deletion decides which of two simultaneous requests may use the key.
            if (offered == null || PairingKeys.deleteWhere { keyHash eq key } == 0) return@query null
            val household = offered[PairingKeys.householdId]
            // Pairing a browser again replaces its device and never takes the management away from it.
            val replaced = previous?.let { hash ->
                Devices.selectAll().where { (Devices.tokenHash eq hash) and (Devices.householdId eq household) }.singleOrNull()
            }
            if (replaced != null) Devices.deleteWhere { id eq replaced[Devices.id] }
            val session = DeviceSession(offered[Households.name],
                offered[PairingKeys.manager] || replaced?.get(Devices.manager) == true, newToken())
            Devices.insert {
                it[householdId] = household
                it[name] = deviceName(userAgent)
                it[manager] = session.managesDevices
                it[tokenHash] = sha256(token)
                it[csrfToken] = session.csrfToken
                it[pairedAt] = now
            }
            session
        } ?: throw ApiError(HttpStatusCode.BadRequest, "This key is wrong, used or expired. Create another one.")
        call.rememberDevice(token, web)
        call.respond(session)
    }

    route("/devices") {
        get {
            val access = call.requireManager(database, web)
            call.respond(database.query {
                Devices.selectAll().where { Devices.householdId eq access.householdId }
                    .orderBy(Devices.pairedAt to SortOrder.DESC, Devices.id to SortOrder.DESC)
                    .map { PairedDevice(it[Devices.id], it[Devices.name], it[Devices.pairedAt], it[Devices.id] == access.deviceId) }
            })
        }

        post("/key") {
            val access = call.requireManager(database, web, write = true)
            call.respond(database.query { offerKey(access.householdId, manager = false) })
        }

        delete("/{id}") {
            val access = call.requireManager(database, web, write = true)
            val device = call.resourceId()
            if (device == access.deviceId) invalid("You cannot remove the device you are using.")
            val removed = database.query {
                Devices.deleteWhere { (id eq device) and (householdId eq access.householdId) }
            }
            if (removed == 0) missing("Device")
            call.respond(HttpStatusCode.NoContent)
        }
    }
}
