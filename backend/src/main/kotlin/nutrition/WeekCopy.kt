package nutrition

import io.ktor.http.HttpStatusCode
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.jdbc.*
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.ChronoUnit

/** A meal of the earlier week as its copy will be. Only the IDs and the versions are those of the source. */
@Serializable
private data class CopyableMeal(
    val id: Long,
    val version: Long,
    val date: String,
    val slot: MealSlot,
    /** Null when no recipe matches a batch that was cooked before the source recipe was recorded. */
    val recipeId: Long?,
    val recipeName: String,
    val diners: List<MealDiner>,
    val portionOverride: Int?,
    val portions: Int,
    val batch: CopyableBatch?,
)

@Serializable
private data class CopyableBatch(val id: Long, val version: Long, val cookDate: String, val fixedYield: Int?)

@Serializable
private data class WeekCopyPreview(
    val from: String,
    val to: String,
    val meals: List<CopyableMeal>,
    /** The meals that the target week already has. */
    val planned: List<MealAssignment>,
)

@Serializable
private data class SelectedMeal(val id: Long, val version: Long, val batchVersion: Long? = null)

@Serializable
private data class WeekCopyDraft(val from: String, val to: String, val meals: List<SelectedMeal>)

private data class CopyWeeks(val from: LocalDate, val to: LocalDate)

private fun copyWeeks(from: String?, to: String?, calendar: PlannerCalendar, firstDay: DayOfWeek): CopyWeeks {
    if (from == null || to == null) invalid("Choose the week to copy and the week to fill.")
    val today = calendar.today()
    val weeks = CopyWeeks(calendar.weekStart(from, today, firstDay), calendar.weekStart(to, today, firstDay))
    if (weeks.from >= weeks.to) invalid("Choose a week to copy that is before the week to fill.")
    return weeks
}

internal data class CurrentRecipe(val id: Long, val name: String)

/** The recipe to cook again for each batch, by batch ID. A batch without a match is absent. */
internal fun currentRecipes(household: Long, batches: Collection<BatchRecord>): Map<Long, CurrentRecipe> {
    if (batches.isEmpty()) return emptyMap()
    val ids = batches.mapNotNull { it.recipeId ?: it.sourceRecipeId }
    val names = batches.map { it.name }
    val recipes = Recipes.select(Recipes.id, Recipes.name)
        .where { (Recipes.householdId eq household) and ((Recipes.id inList ids) or (Recipes.name inList names)) }
        .orderBy(Recipes.id).map { CurrentRecipe(it[Recipes.id], it[Recipes.name]) }
    val byId = recipes.associateBy { it.id }
    // Names are not unique. The last recipe of the ordered list, which is the newest, wins.
    val byName = recipes.associateBy { it.name }
    return batches.mapNotNull { batch ->
        val id = batch.recipeId ?: batch.sourceRecipeId
        (if (id != null) byId[id] else byName[batch.name])?.let { batch.id to it }
    }.toMap()
}

// Call from a repeatable-read transaction so edits cannot split the meal, batch, and recipe reads.
private fun copyableMeals(household: Long, weeks: CopyWeeks): List<CopyableMeal> {
    val days = ChronoUnit.DAYS.between(weeks.from, weeks.to)
    val meals = plannedMeals(household, weeks.from)
    val batches = batchRecords(household, CookingBatches.id inList meals.mapNotNull { it.batchId }.distinct()).associateBy { it.id }
    val recipes = currentRecipes(household, batches.values)
    return meals.map { meal ->
        val batch = meal.batchId?.let(batches::getValue)
        val recipe = batch?.let { recipes[it.id] }
        CopyableMeal(meal.id, meal.version, LocalDate.parse(meal.date).plusDays(days).toString(), meal.slot,
            if (batch == null) meal.recipeId else recipe?.id, recipe?.name ?: meal.recipeName,
            meal.diners, meal.portionOverride, meal.portions,
            batch?.let { CopyableBatch(it.id, it.version, it.cookDate.plusDays(days).toString(), it.fixedYield) })
    }
}

private fun copyMeals(household: Long, weeks: CopyWeeks, selected: Set<SelectedMeal>) {
    val meals = copyableMeals(household, weeks)
        .filter { it.recipeId != null && SelectedMeal(it.id, it.version, it.batch?.version) in selected }
    if (meals.size != selected.size) {
        throw ApiError(HttpStatusCode.Conflict, "The earlier week changed. Reload it to see the latest meals.")
    }
    val newBatches = mutableMapOf<Long, Long>()
    for (meal in meals) {
        val recipe = checkNotNull(meal.recipeId)
        val source = if (meal.batch == null) SavedMealSource(recipeId = recipe) else
            SavedMealSource(batchId = newBatches.getOrPut(meal.batch.id) {
                createBatch(household, recipe, LocalDate.parse(meal.batch.cookDate), meal.batch.fixedYield)
            })
        insertMeal(household, LocalDate.parse(meal.date), meal.slot, source, meal.diners.map { it.id }.toSet(), meal.portionOverride)
    }
}

internal fun Route.weekCopyRoutes(database: Database, web: WebAccess, calendar: PlannerCalendar) {
    get("/planner/copy") {
        val access = call.requireHousehold(database, web)
        val weeks = copyWeeks(call.request.queryParameters["from"], call.request.queryParameters["to"], calendar,
            access.weekStartsOn)
        val preview = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            WeekCopyPreview(weeks.from.toString(), weeks.to.toString(), copyableMeals(access.householdId, weeks),
                plannedMeals(access.householdId, weeks.to))
        }
        call.respond(preview)
    }

    post("/planner/copy") {
        val access = call.requireHousehold(database, web, write = true)
        val input = call.receive<WeekCopyDraft>()
        val weeks = copyWeeks(input.from, input.to, calendar, access.weekStartsOn)
        if (input.meals.isEmpty()) invalid("Select at least one meal to copy.")
        val saved = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            copyMeals(access.householdId, weeks, input.meals.toSet())
            plannedMeals(access.householdId, weeks.to)
        }
        call.respond(HttpStatusCode.Created, PlannedWeek(weeks.to.toString(), calendar.today().toString(), saved))
    }
}
