package nutrition

import io.ktor.http.HttpStatusCode
import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.javatime.date
import org.jetbrains.exposed.v1.jdbc.*
import java.time.LocalDate

internal object CookingBatches : Table("cooking_batches") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val recipeId = reference("recipe_id", Recipes.id).nullable()
    // Not a reference, because a second one to recipes would make the join in batchRecords ambiguous.
    val sourceRecipeId = long("source_recipe_id").nullable()
    val cookDate = date("cook_date")
    val fixedYield = integer("fixed_yield").nullable()
    val cookedYield = integer("cooked_yield").nullable()
    val preparedPortions = long("prepared_portions").nullable()
    val recipeSnapshot = text("recipe_snapshot").nullable()
    val version = long("version").default(1)
    override val primaryKey = PrimaryKey(id)
}

@Serializable
internal data class BatchRecipeSnapshot(val name: String, val basePortions: Int, val ingredients: List<IngredientDraft>)

internal data class BatchRecord(
    val id: Long,
    val recipeId: Long?,
    val sourceRecipeId: Long?,
    val name: String,
    val cookDate: LocalDate,
    val fixedYield: Int?,
    val cookedYield: Int?,
    val preparedPortions: Long?,
    val snapshot: BatchRecipeSnapshot?,
    val version: Long,
)

internal fun batchRecords(household: Long, filter: Op<Boolean> = Op.TRUE): List<BatchRecord> =
    (CookingBatches leftJoin Recipes).selectAll()
        .where { (CookingBatches.householdId eq household) and filter }
        .orderBy(CookingBatches.cookDate to SortOrder.ASC, CookingBatches.id to SortOrder.ASC)
        .map {
            val snapshot = it[CookingBatches.recipeSnapshot]?.let { Json.decodeFromString<BatchRecipeSnapshot>(it) }
            BatchRecord(it[CookingBatches.id], it[CookingBatches.recipeId], it[CookingBatches.sourceRecipeId],
                snapshot?.name ?: it[Recipes.name], it[CookingBatches.cookDate], it[CookingBatches.fixedYield],
                it[CookingBatches.cookedYield], it[CookingBatches.preparedPortions], snapshot, it[CookingBatches.version])
        }

@Serializable
private data class CookingWeek(val weekStart: String, val today: String, val batches: List<BatchView>)

@Serializable
internal data class BatchView(
    val id: Long,
    val name: String,
    val recipeId: Long?,
    /** The recipe that a cooked batch came from. Null for a planned batch, and when no recipe matches an older one. */
    val sourceRecipeId: Long?,
    val cookDate: String,
    val fixedYield: Int?,
    val cookedYield: Int?,
    val version: Long,
    val meals: List<MealAssignment>,
    val portions: BatchPortions,
    val preparedPortions: Long?,
    val snapshot: BatchRecipeSnapshot?,
)

/** What a parent needs while cooking a planned batch. The ingredients are scaled to `portions`, and the steps are as written. */
@Serializable
private data class CookingGuide(
    val batchId: Long,
    val name: String,
    val cookDate: String,
    val portions: Long,
    val basePortions: Int,
    val batchVersion: Long,
    val recipeVersion: Long,
    val ingredients: List<IngredientDraft>,
    val steps: List<String>,
)

@Serializable
internal data class BatchPortions(val yield: Long, val allocated: Long, val unassigned: Long, val shortage: Long)

internal fun batchPortions(allocations: Iterable<Int>, fixed: Int?, cooked: Int?): BatchPortions {
    val allocated = allocations.sumOf { it.toLong() }
    val yield = (cooked ?: fixed)?.toLong() ?: allocated
    return BatchPortions(yield, allocated, (yield - allocated).coerceAtLeast(0), (allocated - yield).coerceAtLeast(0))
}

private fun BatchRecord.view(meals: List<MealAssignment>, sourceRecipe: CurrentRecipe?) = BatchView(
    id, name, recipeId, sourceRecipe?.id, cookDate.toString(), fixedYield, cookedYield, version, meals,
    batchPortions(meals.map { it.portions }, fixedYield, cookedYield), preparedPortions, snapshot,
)

internal fun batchViews(household: Long, filter: Op<Boolean> = Op.TRUE): List<BatchView> {
    val records = batchRecords(household, filter)
    if (records.isEmpty()) return emptyList()
    val meals = mealAssignments(household, MealAssignments.batchId inList records.map { it.id }).groupBy { it.batchId }
    val sources = currentRecipes(household, records.filter { it.recipeId == null })
    return records.map { it.view(meals[it.id].orEmpty(), sources[it.id]) }
}

internal data class LockedBatch(val id: Long, val recipeId: Long?, val version: Long)

internal fun lockBatches(household: Long, vararg ids: Long?): Map<Long, LockedBatch> {
    val targets = ids.filterNotNull().distinct()
    if (targets.isEmpty()) return emptyMap()
    return CookingBatches.select(CookingBatches.id, CookingBatches.recipeId, CookingBatches.version)
        .where { (CookingBatches.householdId eq household) and (CookingBatches.id inList targets) }
        .orderBy(CookingBatches.id).forUpdate()
        .associate { it[CookingBatches.id] to LockedBatch(it[CookingBatches.id], it[CookingBatches.recipeId], it[CookingBatches.version]) }
}

internal fun bumpBatchVersions(batches: Collection<LockedBatch>) {
    for (batch in batches) CookingBatches.update({ CookingBatches.id eq batch.id }) {
        it[version] = batch.version + 1
    }
}

/**
 * Deletes the planned batches among [ids] that have neither a fixed yield nor a meal. Call it after each change that can
 * leave a batch so, and hold the locks of [lockBatches], so that no other change can add a meal at the same time.
 */
internal fun deleteEmptyBatches(household: Long, ids: Collection<Long>): Int {
    if (ids.isEmpty()) return 0
    return CookingBatches.deleteWhere {
        (householdId eq household) and (id inList ids) and recipeId.isNotNull() and fixedYield.isNull() and
            notExists(MealAssignments.select(MealAssignments.id).where { MealAssignments.batchId eq CookingBatches.id })
    }
}

internal fun checkHouseholdRecipe(household: Long, recipe: Long) {
    val found = Recipes.select(Recipes.id).where { (Recipes.householdId eq household) and (Recipes.id eq recipe) }.any()
    if (!found) invalid("Choose a recipe from this household.")
}

internal fun createBatch(household: Long, recipe: Long, date: LocalDate, fixed: Int? = null): Long = CookingBatches.insert {
    it[householdId] = household
    it[recipeId] = recipe
    it[cookDate] = date
    it[fixedYield] = fixed
}[CookingBatches.id]

@Serializable
private data class BatchPlanDraft(val cookDate: String, val fixedYield: Int? = null, val version: Long)

@Serializable
private data class CookedBatchDraft(val cookDate: String, val cookedYield: Int, val version: Long)

internal fun validateCookedBatch(date: LocalDate, today: LocalDate, cookedYield: Int) {
    if (date > today) invalid("Enter a cook date on or before today.")
    if (cookedYield <= 0) invalid("Enter a positive whole number of cooked portions.")
}

private fun editPlannedBatch(household: Long, id: Long, version: Long): LockedBatch {
    val batch = lockBatches(household, id)[id] ?: missing("Batch")
    if (version != batch.version) throw ApiError(HttpStatusCode.Conflict, "This batch changed. Reload the cooking schedule.")
    if (batch.recipeId == null) throw ApiError(HttpStatusCode.Conflict, "This batch has already been cooked.")
    return batch
}

internal fun Route.batchRoutes(database: Database, web: WebAccess, calendar: PlannerCalendar) {
    get("/batches") {
        val access = call.requireHousehold(database, web)
        val today = calendar.today()
        val start = calendar.weekStart(call.request.queryParameters["week"], today, access.weekStartsOn)
        val batches = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            batchViews(access.householdId,
                (CookingBatches.cookDate greaterEq start) and (CookingBatches.cookDate less start.plusDays(7)))
        }
        call.respond(CookingWeek(start.toString(), today.toString(), batches))
    }

    get("/batches/options") {
        val access = call.requireHousehold(database, web)
        val batches = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            batchViews(access.householdId)
        }
        call.respond(batches.reversed())
    }

    get("/batches/{id}") {
        val access = call.requireHousehold(database, web)
        val id = call.resourceId()
        val batch = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            batchViews(access.householdId, CookingBatches.id eq id).singleOrNull() ?: missing("Batch")
        }
        call.respond(batch)
    }

    get("/batches/{id}/cooking") {
        val access = call.requireHousehold(database, web)
        val id = call.resourceId()
        val guide = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            val batch = batchViews(access.householdId, CookingBatches.id eq id).singleOrNull() ?: missing("Batch")
            if (batch.recipeId == null) throw ApiError(HttpStatusCode.Conflict, "This batch has already been cooked.")
            val portions = batch.portions.yield
            if (portions <= 0) throw ApiError(HttpStatusCode.Conflict, "Assign meals or set a fixed yield before cooking this batch.")
            val recipe = recipeDetail(access.householdId, batch.recipeId)
            CookingGuide(batch.id, recipe.name, batch.cookDate, portions, recipe.basePortions, batch.version, recipe.version,
                scaledIngredients(recipe.ingredients, portions, recipe.basePortions), recipe.steps)
        }
        call.respond(guide)
    }

    put("/batches/{id}") {
        val access = call.requireHousehold(database, web, write = true)
        val id = call.resourceId()
        val input = call.receive<BatchPlanDraft>()
        val date = mealDate(input.cookDate)
        if (input.fixedYield != null && input.fixedYield <= 0) invalid("Enter a positive whole number of portions.")
        val saved = database.query {
            val batch = editPlannedBatch(access.householdId, id, input.version)
            CookingBatches.update({ CookingBatches.id eq id }) {
                it[cookDate] = date
                it[fixedYield] = input.fixedYield
                it[version] = batch.version + 1
            }
            if (input.fixedYield == null && deleteEmptyBatches(access.householdId, listOf(id)) > 0) null
            else batchViews(access.householdId, CookingBatches.id eq id).single()
        }
        if (saved == null) call.respond(HttpStatusCode.NoContent) else call.respond(saved)
    }

    delete("/batches/{id}") {
        val access = call.requireHousehold(database, web, write = true)
        val id = call.resourceId()
        val version = call.request.queryParameters["version"]?.toLongOrNull() ?: invalid("A batch version is required.")
        database.query {
            editPlannedBatch(access.householdId, id, version)
            if (MealAssignments.select(MealAssignments.id).where { MealAssignments.batchId eq id }.any()) {
                throw ApiError(HttpStatusCode.Conflict, "Unlink or move the batch's meals before removing it.")
            }
            CookingBatches.deleteWhere { CookingBatches.id eq id }
        }
        call.respond(HttpStatusCode.NoContent)
    }

    post("/batches/{id}/cook") {
        val access = call.requireHousehold(database, web, write = true)
        val id = call.resourceId()
        val input = call.receive<CookedBatchDraft>()
        val date = mealDate(input.cookDate)
        validateCookedBatch(date, calendar.today(), input.cookedYield)
        val saved = database.query {
            val batch = editPlannedBatch(access.householdId, id, input.version)
            val planned = batchViews(access.householdId, CookingBatches.id eq id).single()
            if (planned.portions.yield <= 0) invalid("Assign meals or set a fixed yield before marking this batch cooked.")
            val recipe = checkNotNull(batch.recipeId)
            val snapshot = snapshotBatchRecipe(access.householdId, recipe)
            CookingBatches.update({ CookingBatches.id eq id }) {
                it[recipeId] = null
                it[sourceRecipeId] = recipe
                it[cookDate] = date
                it[cookedYield] = input.cookedYield
                it[preparedPortions] = planned.portions.yield
                it[recipeSnapshot] = Json.encodeToString(snapshot)
                it[version] = batch.version + 1
            }
            batchViews(access.householdId, CookingBatches.id eq id).single()
        }
        call.respond(saved)
    }
}
