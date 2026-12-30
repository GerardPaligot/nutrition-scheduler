package nutrition

import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.*
import io.ktor.server.engine.*
import io.ktor.server.netty.*
import io.ktor.server.plugins.contentnegotiation.*
import io.ktor.server.plugins.statuspages.*
import io.ktor.server.plugins.BadRequestException
import io.ktor.server.request.*
import io.ktor.http.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import org.flywaydb.core.Flyway
import org.jetbrains.exposed.v1.jdbc.Database
import java.time.ZoneId

fun main(args: Array<String>) {
    val env = System.getenv()
    val dataSource = HikariDataSource(HikariConfig().apply {
        jdbcUrl = env.getValue("DATABASE_URL")
        username = env.getValue("DATABASE_USER")
        password = env.getValue("DATABASE_PASSWORD")
        maximumPoolSize = 5
    })
    Flyway.configure().dataSource(dataSource).load().migrate()
    val database = Database.connect(dataSource)
    if (args.isNotEmpty()) {
        val origin = env.getValue("APP_ORIGIN")
        val key = dataSource.use {
            when (args.first()) {
                "provision" -> provision(database, args.drop(1))
                "manager-key" -> managerKey(database)
                else -> error("Unknown command.")
            }
        }
        println("Open this link within ten minutes, on the device that will manage the others. It works once.")
        println("$origin/#pair/${key.key}")
        return
    }
    val web = WebAccess(env.getValue("APP_ORIGIN"))
    val plannerCalendar = PlannerCalendar(ZoneId.of(env["HOUSEHOLD_TIMEZONE"] ?: "Europe/Paris"))
    embeddedServer(Netty, host = env["BACKEND_HOST"] ?: "0.0.0.0", port = env["PORT"]?.toInt() ?: 8081) {
        monitor.subscribe(ApplicationStopped) { dataSource.close() }
        module(database, web, plannerCalendar)
    }.start(wait = true)
}

internal fun Application.module(database: Database, web: WebAccess, plannerCalendar: PlannerCalendar = PlannerCalendar()) {
    install(ContentNegotiation) { json(kotlinx.serialization.json.Json { encodeDefaults = true }) }
    install(StatusPages) {
        exception<ApiError> { call, error -> call.respond(error.status, ErrorResponse(error.message)) }
        exception<BadRequestException> { call, _ ->
            call.respond(HttpStatusCode.BadRequest, ErrorResponse("The request data is invalid."))
        }
    }
    intercept(ApplicationCallPipeline.Plugins) {
        if (call.request.path().startsWith("/api/")) {
            call.response.header(HttpHeaders.CacheControl, "no-store")
        }
    }
    routing {
        route("/api") {
            get("/health") {
                val ready = database.query { exec("SELECT 1") { it.next() } == true }
                if (ready) call.respond(mapOf("status" to "ok"))
                else call.respond(HttpStatusCode.ServiceUnavailable)
            }
            accessRoutes(database, web)
            memberRoutes(database, web)
            householdSettingsRoutes(database, web)
            recipeRoutes(database, web)
            plannerRoutes(database, web, plannerCalendar)
            weekCopyRoutes(database, web, plannerCalendar)
            recipeHistoryRoutes(database, web, plannerCalendar)
            batchRoutes(database, web, plannerCalendar)
            shoppingRoutes(database, web, plannerCalendar)
            shoppingItemRoutes(database, web, plannerCalendar)
            shoppingOrderRoutes(database, web)
        }
    }
}
