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
import java.time.Instant
import java.util.Base64
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

internal object Households : Table("households") {
    val id = long("id").autoIncrement()
    val name = text("name")
    override val primaryKey = PrimaryKey(id)
}

private object Accounts : Table("accounts") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val username = varchar("username", 64)
    val passwordHash = text("password_hash")
    override val primaryKey = PrimaryKey(id)
}

private object Sessions : Table("sessions") {
    val tokenHash = varchar("token_hash", 64)
    val accountId = reference("account_id", Accounts.id)
    val csrfToken = varchar("csrf_token", 64)
    val expiresAt = long("expires_at")
    override val primaryKey = PrimaryKey(tokenHash)
}

private const val SESSION_COOKIE = "nutrition_session"
private const val SESSION_SECONDS = 14L * 24 * 60 * 60
private val usernamePattern = Regex("[a-z0-9][a-z0-9_.-]{0,63}")
private val tokenPattern = Regex("[A-Za-z0-9_-]{43}")
private val random = SecureRandom()
private val encoder = Base64.getUrlEncoder().withoutPadding()

internal class ApiError(val status: HttpStatusCode, override val message: String) : RuntimeException(message)

internal fun invalid(message: String): Nothing = throw ApiError(HttpStatusCode.BadRequest, message)

@Serializable
internal data class ErrorResponse(val message: String)

@Serializable
private data class Login(val username: String, val password: String)

@Serializable
internal data class HouseholdSession(val username: String, val householdName: String, val csrfToken: String)

internal data class HouseholdAccess(val householdId: Long, val session: HouseholdSession)

internal data class WebAccess(val origin: String) {
    private val uri = URI(origin)
    val secure = uri.scheme == "https"

    init {
        require(uri.scheme in setOf("http", "https") && uri.host != null &&
            uri.rawPath.isEmpty() && uri.userInfo == null && uri.query == null && uri.fragment == null
        ) { "APP_ORIGIN must be an origin, such as https://meals.example.com" }
    }
}

internal fun hashPassword(password: CharArray): String {
    require(password.size in 12..256) { "Use a password of 12 to 256 characters." }
    val salt = ByteArray(16).also(random::nextBytes)
    return "${encoder.encodeToString(salt)}.${encoder.encodeToString(derivePassword(password, salt))}"
}

internal fun passwordMatches(password: CharArray, stored: String): Boolean {
    if (password.size > 256) return false
    val (salt, hash) = stored.split('.', limit = 2)
    val decoder = Base64.getUrlDecoder()
    return MessageDigest.isEqual(derivePassword(password, decoder.decode(salt)), decoder.decode(hash))
}

private fun derivePassword(password: CharArray, salt: ByteArray): ByteArray {
    val spec = PBEKeySpec(password, salt, 600_000, 256)
    return try {
        SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
    } finally {
        spec.clearPassword()
    }
}

private fun newToken() = encoder.encodeToString(ByteArray(32).also(random::nextBytes))

private fun tokenHash(token: String) =
    encoder.encodeToString(MessageDigest.getInstance("SHA-256").digest(token.toByteArray()))

internal suspend fun <T> Database.query(block: JdbcTransaction.() -> T): T =
    withContext(Dispatchers.IO) { transaction(this@query, statement = block) }

internal fun provision(database: Database, args: List<String>) {
    require(args.size == 3) { """Usage: provision "Household name" username1 username2""" }
    val (name, first, second) = args
    require(name.isNotBlank() && name.length <= 120) { "Enter a household name of 1 to 120 characters." }
    require(first != second && listOf(first, second).all(usernamePattern::matches)) {
        "Enter two distinct usernames using lowercase letters, digits, dots, underscores or hyphens."
    }
    val credentials = listOf(first, second).map { username ->
        val password = System.console()?.readPassword("Password for %s: ", username)
            ?: readlnOrNull()?.toCharArray()
            ?: error("Enter one password per account.")
        try {
            username to hashPassword(password)
        } finally {
            password.fill(' ')
        }
    }

    transaction(database) {
        exec("LOCK TABLE households IN SHARE ROW EXCLUSIVE MODE")
        check(Households.selectAll().empty()) { "A household is already configured." }
        val householdId = Households.insert { it[Households.name] = name.trim() }[Households.id]
        credentials.forEach { (username, hash) ->
            Accounts.insert {
                it[Accounts.householdId] = householdId
                it[Accounts.username] = username
                it[passwordHash] = hash
            }
        }
    }
}

internal fun ApplicationCall.checkOrigin(web: WebAccess) {
    if (request.header(HttpHeaders.Origin) != web.origin) {
        throw ApiError(HttpStatusCode.Forbidden, "Request origin is not allowed.")
    }
}

internal suspend fun ApplicationCall.requireHousehold(database: Database, web: WebAccess, write: Boolean = false): HouseholdAccess {
    if (write) checkOrigin(web)
    val token = request.cookies[SESSION_COOKIE]?.takeIf(tokenPattern::matches) ?: unauthorized()
    val key = tokenHash(token)
    val access = database.query {
        (Sessions innerJoin Accounts innerJoin Households).selectAll()
            .where { (Sessions.tokenHash eq key) and (Sessions.expiresAt greater Instant.now().epochSecond) }
            .singleOrNull()
            ?.let {
                HouseholdAccess(it[Accounts.householdId],
                    HouseholdSession(it[Accounts.username], it[Households.name], it[Sessions.csrfToken]))
            }
    } ?: unauthorized()
    if (write && request.header("X-CSRF-Token") != access.session.csrfToken) {
        throw ApiError(HttpStatusCode.Forbidden, "Invalid request token.")
    }
    return access
}

private fun unauthorized(): Nothing = throw ApiError(HttpStatusCode.Unauthorized, "Sign in to continue.")

internal fun Route.accessRoutes(database: Database, web: WebAccess) {
    val dummyHash = hashPassword(newToken().toCharArray())

    get("/session") {
        call.respond(call.requireHousehold(database, web).session)
    }

    post("/session") {
        call.checkOrigin(web)
        val login = call.receive<Login>()
        val username = login.username.trim().lowercase()
        val account = database.query {
            (Accounts innerJoin Households).selectAll().where { Accounts.username eq username }.singleOrNull()
        }
        val valid = withContext(Dispatchers.Default) {
            passwordMatches(login.password.toCharArray(), account?.get(Accounts.passwordHash) ?: dummyHash)
        }
        if (!valid || account == null) throw ApiError(HttpStatusCode.Unauthorized, "Incorrect username or password.")

        val token = newToken()
        val csrfToken = newToken()
        val now = Instant.now().epochSecond
        val previous = call.request.cookies[SESSION_COOKIE]?.takeIf(tokenPattern::matches)?.let(::tokenHash)
        database.query {
            Sessions.deleteWhere { expiresAt lessEq now }
            if (previous != null) Sessions.deleteWhere { tokenHash eq previous }
            Sessions.insert {
                it[Sessions.tokenHash] = tokenHash(token)
                it[accountId] = account[Accounts.id]
                it[Sessions.csrfToken] = csrfToken
                it[expiresAt] = now + SESSION_SECONDS
            }
        }
        call.response.cookies.append(SESSION_COOKIE, token, maxAge = SESSION_SECONDS, path = "/api",
            secure = web.secure, httpOnly = true, extensions = mapOf("SameSite" to "Lax"))
        call.respond(HouseholdSession(username, account[Households.name], csrfToken))
    }

    delete("/session") {
        call.requireHousehold(database, web, write = true)
        val key = tokenHash(checkNotNull(call.request.cookies[SESSION_COOKIE]))
        database.query { Sessions.deleteWhere { tokenHash eq key } }
        call.response.cookies.append(SESSION_COOKIE, "", maxAge = 0, path = "/api",
            secure = web.secure, httpOnly = true, extensions = mapOf("SameSite" to "Lax"))
        call.respond(HttpStatusCode.NoContent)
    }
}
