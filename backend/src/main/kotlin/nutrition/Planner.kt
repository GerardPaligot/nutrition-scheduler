package nutrition

import io.ktor.http.HttpStatusCode
import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.javatime.date
import org.jetbrains.exposed.v1.jdbc.*
import java.time.Clock
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeParseException
import java.time.temporal.TemporalAdjusters

internal object MealAssignments : Table("meal_assignments") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val mealDate = date("meal_date")
    val slot = enumerationByName<MealSlot>("slot", 6)
    val recipeId = reference("recipe_id", Recipes.id).nullable()
    val batchId = reference("batch_id", CookingBatches.id).nullable()
    val portionOverride = integer("portion_override").nullable()
    val version = long("version").default(1)
    override val primaryKey = PrimaryKey(id)
}

private object MealAssignmentDiners : Table("meal_assignment_diners") {
    val householdId = reference("household_id", Households.id)
    val assignmentId = reference("assignment_id", MealAssignments.id)
    val memberId = reference("member_id", Members.id)
    override val primaryKey = PrimaryKey(assignmentId, memberId)
}

@Serializable
internal enum class MealSlot { LUNCH, DINNER }

@Serializable
internal data class MealDiner(val id: Long, val name: String)

@Serializable
internal data class MealAssignment(
    val id: Long,
    val date: String,
    val slot: MealSlot,
    val recipeId: Long?,
    val recipeName: String,
    val diners: List<MealDiner>,
    val portionOverride: Int?,
    val portions: Int,
    val version: Long,
    val batchId: Long?,
    val cookDate: String?,
    val beforeCookDate: Boolean,
)

@Serializable
internal data class MealDraft(
    val date: String,
    val slot: MealSlot,
    val recipeId: Long? = null,
    val dinerIds: List<Long>,
    val portionOverride: Int? = null,
    val version: Long? = null,
    val batchId: Long? = null,
    val newCookDate: String? = null,
) {
    fun validated(): MealInput {
        val date = mealDate(date)
        val source = when {
            batchId != null && batchId > 0 && recipeId == null && newCookDate == null -> MealSource.Batch(batchId)
            batchId == null && recipeId != null && recipeId > 0 && newCookDate == null -> MealSource.Recipe(recipeId)
            batchId == null && recipeId != null && recipeId > 0 -> MealSource.NewBatch(recipeId, mealDate(checkNotNull(newCookDate)))
            else -> invalid("Choose a recipe or a cooking batch.")
        }
        if (dinerIds.isEmpty() || dinerIds.any { it <= 0 }) invalid("Select at least one diner.")
        if (portionOverride != null && portionOverride <= 0) invalid("Enter a positive whole number of portions.")
        return MealInput(date, slot, source, dinerIds.toSet(), portionOverride)
    }
}

internal sealed interface MealSource {
    data class Recipe(val id: Long) : MealSource
    data class Batch(val id: Long) : MealSource
    data class NewBatch(val recipeId: Long, val cookDate: LocalDate) : MealSource
}

internal data class MealInput(
    val date: LocalDate,
    val slot: MealSlot,
    val source: MealSource,
    val dinerIds: Set<Long>,
    val portionOverride: Int?,
)

@Serializable
internal data class PlannedWeek(val weekStart: String, val today: String, val meals: List<MealAssignment>)

internal class PlannerCalendar(
    private val timezone: ZoneId = ZoneId.of("Europe/Paris"),
    private val clock: Clock = Clock.systemUTC(),
) {
    fun today(): LocalDate = LocalDate.ofInstant(clock.instant(), timezone)

    fun weekStart(value: String?, today: LocalDate): LocalDate =
        (value?.let(::mealDate) ?: today).with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
}

private val isoDate = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")

internal fun mealDate(value: String): LocalDate {
    if (!isoDate.matches(value)) invalid("Enter a valid meal date.")
    val date = try {
        LocalDate.parse(value)
    } catch (_: DateTimeParseException) {
        invalid("Enter a valid meal date.")
    }
    if (date.year < 1) invalid("Enter a valid meal date.")
    return date
}

internal fun mealAssignments(household: Long, filter: Op<Boolean>): List<MealAssignment> {
    val rows = (MealAssignments leftJoin Recipes).selectAll()
        .where { (MealAssignments.householdId eq household) and filter }
        .orderBy(MealAssignments.mealDate to SortOrder.ASC, MealAssignments.id to SortOrder.ASC)
        .toList()
    if (rows.isEmpty()) return emptyList()

    val diners = (MealAssignmentDiners innerJoin Members).selectAll()
        .where {
            (MealAssignmentDiners.householdId eq household) and
                (MealAssignmentDiners.assignmentId inList rows.map { it[MealAssignments.id] })
        }.orderBy(Members.id)
        .groupBy({ it[MealAssignmentDiners.assignmentId] }, { MealDiner(it[Members.id], it[Members.name]) })

    val batchIds = rows.mapNotNull { it[MealAssignments.batchId] }.distinct()
    val batches = if (batchIds.isEmpty()) emptyMap() else
        batchRecords(household, CookingBatches.id inList batchIds).associateBy { it.id }

    return rows.map {
        val id = it[MealAssignments.id]
        val members = diners[id].orEmpty()
        val count = it[MealAssignments.portionOverride]
        val batch = it[MealAssignments.batchId]?.let(batches::getValue)
        MealAssignment(id, it[MealAssignments.mealDate].toString(), it[MealAssignments.slot],
            it[MealAssignments.recipeId], batch?.name ?: it[Recipes.name], members, count, count ?: members.size,
            it[MealAssignments.version], batch?.id, batch?.cookDate?.toString(),
            batch != null && it[MealAssignments.mealDate] < batch.cookDate)
    }
}

internal fun plannedMeals(household: Long, monday: LocalDate): List<MealAssignment> =
    mealAssignments(household, (MealAssignments.mealDate greaterEq monday) and (MealAssignments.mealDate less monday.plusDays(7)))

private fun checkMealDiners(household: Long, meal: MealInput) {
    val dinerCount = Members.select(Members.id)
        .where { (Members.householdId eq household) and (Members.id inList meal.dinerIds) }.count()
    if (dinerCount != meal.dinerIds.size.toLong()) invalid("Select diners from this household.")
}

internal data class SavedMealSource(val recipeId: Long? = null, val batchId: Long? = null)

private fun resolveMealSource(
    household: Long,
    source: MealSource,
    previousRecipe: Long?,
    batches: Map<Long, LockedBatch>,
): SavedMealSource = when (source) {
    is MealSource.Recipe -> {
        checkHouseholdRecipe(household, source.id)
        SavedMealSource(recipeId = source.id)
    }
    is MealSource.NewBatch -> {
        checkHouseholdRecipe(household, source.recipeId)
        SavedMealSource(batchId = createBatch(household, source.recipeId, source.cookDate))
    }
    is MealSource.Batch -> {
        val target = batches[source.id] ?: missing("Batch")
        if (previousRecipe != null && target.recipeId != null && target.recipeId != previousRecipe) {
            invalid("Choose a planned batch for the same recipe.")
        }
        SavedMealSource(batchId = target.id)
    }
}

private fun addMealDiners(household: Long, mealId: Long, members: Set<Long>) {
    MealAssignmentDiners.batchInsert(members) { member ->
        this[MealAssignmentDiners.householdId] = household
        this[MealAssignmentDiners.assignmentId] = mealId
        this[MealAssignmentDiners.memberId] = member
    }
}

internal fun insertMeal(
    household: Long, date: LocalDate, slot: MealSlot, source: SavedMealSource, diners: Set<Long>, portions: Int?,
): Long {
    val id = MealAssignments.insert {
        it[householdId] = household
        it[mealDate] = date
        it[MealAssignments.slot] = slot
        it[recipeId] = source.recipeId
        it[batchId] = source.batchId
        it[portionOverride] = portions
    }[MealAssignments.id]
    addMealDiners(household, id, diners)
    return id
}

private fun mealScope(household: Long, id: Long) =
    (MealAssignments.householdId eq household) and (MealAssignments.id eq id)

private fun requireMealVersion(version: Long?): Long =
    version?.takeIf { it > 0 } ?: invalid("A meal version is required.")

private fun checkMealWrite(changed: Int, scope: Op<Boolean>) {
    if (changed != 0) return
    if (MealAssignments.select(MealAssignments.id).where { scope }.empty()) missing("Meal")
    throw ApiError(HttpStatusCode.Conflict, "This meal changed on another device. Reload the week to see the latest plan.")
}

internal fun Route.plannerRoutes(database: Database, web: WebAccess, calendar: PlannerCalendar) {
    get("/planner") {
        val access = call.requireHousehold(database, web)
        val today = calendar.today()
        val monday = calendar.weekStart(call.request.queryParameters["week"], today)
        val meals = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            plannedMeals(access.householdId, monday)
        }
        call.respond(PlannedWeek(monday.toString(), today.toString(), meals))
    }

    post("/planner/meals") {
        val access = call.requireHousehold(database, web, write = true)
        val meal = call.receive<MealDraft>().validated()
        val saved = database.query {
            val household = access.householdId
            val batches = lockBatches(household, (meal.source as? MealSource.Batch)?.id)
            checkMealDiners(household, meal)
            val source = resolveMealSource(household, meal.source, null, batches)
            val id = insertMeal(household, meal.date, meal.slot, source, meal.dinerIds, meal.portionOverride)
            bumpBatchVersions(batches.values)
            mealAssignments(access.householdId, MealAssignments.id eq id).single()
        }
        call.respond(HttpStatusCode.Created, saved)
    }

    put("/planner/meals/{id}") {
        val access = call.requireHousehold(database, web, write = true)
        val id = call.resourceId()
        val input = call.receive<MealDraft>()
        val version = requireMealVersion(input.version)
        val meal = input.validated()
        val saved = database.query {
            val scope = mealScope(access.householdId, id)
            val household = access.householdId
            val prior = MealAssignments.selectAll().where { scope }.singleOrNull() ?: missing("Meal")
            val previousBatch = prior[MealAssignments.batchId]
            val batches = lockBatches(household, previousBatch, (meal.source as? MealSource.Batch)?.id)
            checkMealDiners(household, meal)
            val previousRecipe = prior[MealAssignments.recipeId] ?: previousBatch?.let { batches[it]?.recipeId }
            val source = resolveMealSource(household, meal.source, previousRecipe, batches)
            val changed = MealAssignments.update({ scope and (MealAssignments.version eq version) }) {
                it[mealDate] = meal.date
                it[slot] = meal.slot
                it[recipeId] = source.recipeId
                it[batchId] = source.batchId
                it[portionOverride] = meal.portionOverride
                it[MealAssignments.version] = version + 1
            }
            checkMealWrite(changed, scope)
            MealAssignmentDiners.deleteWhere { assignmentId eq id }
            addMealDiners(access.householdId, id, meal.dinerIds)
            bumpBatchVersions(batches.values)
            mealAssignments(access.householdId, MealAssignments.id eq id).single()
        }
        call.respond(saved)
    }

    delete("/planner/meals/{id}") {
        val access = call.requireHousehold(database, web, write = true)
        val id = call.resourceId()
        val version = requireMealVersion(call.request.queryParameters["version"]?.toLongOrNull())
        database.query {
            val scope = mealScope(access.householdId, id)
            val previous = MealAssignments.select(MealAssignments.batchId).where { scope }.singleOrNull() ?: missing("Meal")
            val batches = lockBatches(access.householdId, previous[MealAssignments.batchId])
            val changed = MealAssignments.deleteWhere { scope and (MealAssignments.version eq version) }
            checkMealWrite(changed, scope)
            bumpBatchVersions(batches.values)
        }
        call.respond(HttpStatusCode.NoContent)
    }
}
