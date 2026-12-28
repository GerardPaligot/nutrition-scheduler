package nutrition

import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.jdbc.*
import java.time.LocalDate

/** The dates of the meals, never the cook dates. A meal counts as eaten from the start of its day. */
@Serializable
private data class RecipeUse(val id: Long, val name: String, val lastEaten: String?, val nextPlanned: String?)

@Serializable
private data class RecipeHistory(val today: String, val recipes: List<RecipeUse>)

/** The aggregated `date` of the matching meals, by recipe ID. A recipe has several dates when it has several batches. */
private fun mealDates(
    household: Long, recipes: Map<Long, CurrentRecipe>, filter: Op<Boolean>, date: ExpressionWithColumnType<LocalDate?>,
): Map<Long, List<LocalDate>> =
    MealAssignments.select(MealAssignments.recipeId, MealAssignments.batchId, date)
        .where { (MealAssignments.householdId eq household) and filter }
        .groupBy(MealAssignments.recipeId, MealAssignments.batchId)
        .mapNotNull { row ->
            val recipe = row[MealAssignments.recipeId] ?: recipes[row[MealAssignments.batchId]]?.id
            recipe?.let { it to checkNotNull(row[date]) }
        }.groupBy({ it.first }, { it.second })

// Call from a repeatable-read transaction so edits cannot split the meal, batch, and recipe reads.
private fun recipeHistory(household: Long, today: LocalDate): List<RecipeUse> {
    val batches = currentRecipes(household, batchRecords(household))
    val eaten = mealDates(household, batches, MealAssignments.mealDate lessEq today, MealAssignments.mealDate.max())
    val planned = mealDates(household, batches, MealAssignments.mealDate greater today, MealAssignments.mealDate.min())
    return Recipes.select(Recipes.id, Recipes.name).where { Recipes.householdId eq household }
        .orderBy(Recipes.name to SortOrder.ASC, Recipes.id to SortOrder.ASC)
        .map {
            val id = it[Recipes.id]
            RecipeUse(id, it[Recipes.name], eaten[id]?.max()?.toString(), planned[id]?.min()?.toString())
        }.sortedWith(compareBy(nullsLast<String>()) { it.lastEaten })
}

internal fun Route.recipeHistoryRoutes(database: Database, web: WebAccess, calendar: PlannerCalendar) {
    get("/planner/recipes") {
        val access = call.requireHousehold(database, web)
        val today = calendar.today()
        val recipes = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            recipeHistory(access.householdId, today)
        }
        call.respond(RecipeHistory(today.toString(), recipes))
    }
}
