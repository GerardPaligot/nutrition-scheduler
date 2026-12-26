package nutrition

import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.jdbc.Database
import org.jetbrains.exposed.v1.core.*
import java.time.LocalDate

internal data class ShoppingRange(val start: LocalDate, val end: LocalDate)

internal fun shoppingRange(start: String?, end: String?, calendar: PlannerCalendar): ShoppingRange {
    if (start == null && end == null) {
        val monday = calendar.weekStart(null, calendar.today())
        return ShoppingRange(monday, monday.plusDays(6))
    }
    if (start.isNullOrBlank() || end.isNullOrBlank()) invalid("Enter a start and end date for the shopping list.")
    val first = mealDate(start)
    val last = mealDate(end)
    if (last < first) invalid("The end date must be on or after the start date.")
    return ShoppingRange(first, last)
}

@Serializable
internal data class ShoppingBatch(
    val id: Long,
    val recipeId: Long,
    val name: String,
    val cookDate: String,
    val plannedPortions: Long,
    val shortage: Long,
)

@Serializable
internal data class UnbatchedMeal(val date: String, val slot: MealSlot, val recipeName: String)

internal data class ShoppingInputs(val batches: List<ShoppingBatch>, val unbatchedMeals: List<UnbatchedMeal>)

// Call from a repeatable-read transaction so edits cannot split the batch and meal reads.
internal fun shoppingInputs(household: Long, range: ShoppingRange): ShoppingInputs {
    val batches = batchViews(household,
        CookingBatches.recipeId.isNotNull() and (CookingBatches.cookDate.between(range.start, range.end)))
        .filter { it.portions.yield > 0 }
        .map { ShoppingBatch(it.id, checkNotNull(it.recipeId), it.name, it.cookDate, it.portions.yield, it.portions.shortage) }
    val unbatched = mealAssignments(household,
        MealAssignments.batchId.isNull() and (MealAssignments.mealDate.between(range.start, range.end)))
        .map { UnbatchedMeal(it.date, it.slot, it.recipeName) }
    return ShoppingInputs(batches, unbatched)
}

@Serializable
private data class ShoppingList(
    val start: String,
    val end: String,
    val ingredients: List<ShoppingLine>,
    val batches: List<ShoppingBatch>,
    val unbatchedMeals: List<UnbatchedMeal>,
)

internal fun Route.shoppingRoutes(database: Database, web: WebAccess, calendar: PlannerCalendar) {
    get("/shopping") {
        val access = call.requireHousehold(database, web)
        val range = shoppingRange(call.request.queryParameters["start"], call.request.queryParameters["end"], calendar)
        val (inputs, recipes) = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            val inputs = shoppingInputs(access.householdId, range)
            inputs to shoppingRecipes(access.householdId, inputs.batches.map { it.recipeId }.toSet())
        }
        call.respond(ShoppingList(range.start.toString(), range.end.toString(), shoppingLines(inputs.batches, recipes),
            inputs.batches, inputs.unbatchedMeals))
    }
}
