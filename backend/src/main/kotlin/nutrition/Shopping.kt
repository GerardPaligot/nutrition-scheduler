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
import java.time.DayOfWeek
import java.time.LocalDate

internal object ShoppingLists : Table("shopping_lists") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val startDate = date("start_date")
    val endDate = date("end_date")
    override val primaryKey = PrimaryKey(id)
}

private object ShoppingListAtHome : Table("shopping_list_at_home") {
    val householdId = reference("household_id", Households.id)
    val listId = reference("list_id", ShoppingLists.id)
    val ingredientId = reference("ingredient_id", Ingredients.id)
    val family = enumerationByName<MeasurementFamily>("family", 6)
    // The column has no limit. Only the scale matters here, because Exposed applies it when it reads a value.
    val numerator = decimal("numerator", 1_000, 0).nullable()
    val denominator = decimal("denominator", 1_000, 0).nullable()
    val unit = enumerationByName<IngredientUnit>("unit", 5).nullable()
    val version = long("version").default(1)
    override val primaryKey = PrimaryKey(listId, ingredientId, family)
}

private object ShoppingListTicks : Table("shopping_list_ticks") {
    val householdId = reference("household_id", Households.id)
    val listId = reference("list_id", ShoppingLists.id)
    val ingredientId = reference("ingredient_id", Ingredients.id)
    val family = enumerationByName<MeasurementFamily>("family", 6)
    val numerator = decimal("numerator", 1_000, 0)
    val denominator = decimal("denominator", 1_000, 0)
    override val primaryKey = PrimaryKey(listId, ingredientId, family)
}

internal data class ShoppingRange(val start: LocalDate, val end: LocalDate)

internal fun shoppingRange(start: String?, end: String?, calendar: PlannerCalendar, firstDay: DayOfWeek): ShoppingRange {
    if (start == null && end == null) {
        val first = calendar.weekStart(null, calendar.today(), firstDay)
        return ShoppingRange(first, first.plusDays(6))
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
    val items: List<AddedItem>,
    /** Every group that the list can show, in order. A form also suggests these names. */
    val sections: List<String>,
    val order: ListOrder,
    val batches: List<ShoppingBatch>,
    val unbatchedMeals: List<UnbatchedMeal>,
)

@Serializable
private data class AtHomeDraft(
    val start: String,
    val end: String,
    val ingredientId: Long,
    val family: MeasurementFamily,
    val version: Long,
    // Without a default, a request that omits the key is invalid. Only an explicit null clears the entry.
    val atHome: Amount?,
)

@Serializable
private data class HaveEnoughDraft(
    val start: String,
    val end: String,
    val ingredientId: Long,
    val family: MeasurementFamily,
    val version: Long,
    val required: Amount,
)

@Serializable
private data class TickDraft(
    val start: String,
    val end: String,
    val ingredientId: Long,
    val family: MeasurementFamily,
    val ticked: Boolean,
    val toBuy: Amount,
)

internal fun atHomeQuantity(amount: Amount, family: MeasurementFamily): MeasuredQuantity {
    if (!quantityPattern.matches(amount.quantity)) {
        invalid("Enter zero or a positive number, with up to nine digits and six decimal places.")
    }
    if (amount.unit.family != family) invalid("Choose a unit that measures this ingredient the same way as the list.")
    return MeasuredQuantity(ExactQuantity.scaled(amount.quantity.toBigDecimal(), amount.unit), amount.unit)
}

private fun requiredTotals(household: Long, batches: List<ShoppingBatch>) =
    ingredientTotals(batches, shoppingRecipes(household, batches.map { it.recipeId }.toSet()))

private fun requiredTotal(household: Long, range: ShoppingRange, key: IngredientKey) =
    requiredTotals(household, shoppingInputs(household, range).batches)[key]
        ?: throw ApiError(HttpStatusCode.NotFound, "This ingredient is no longer on the shopping list. Reload the list.")

internal fun listScope(household: Long, range: ShoppingRange) = (ShoppingLists.householdId eq household) and
    (ShoppingLists.startDate eq range.start) and (ShoppingLists.endDate eq range.end)

private fun atHomeEntries(household: Long, range: ShoppingRange): Map<IngredientKey, AtHomeEntry> =
    (ShoppingLists innerJoin ShoppingListAtHome).selectAll().where { listScope(household, range) }.associate {
        val unit = it[ShoppingListAtHome.unit]
        val quantity = if (unit == null) null else MeasuredQuantity(ExactQuantity.saved(
            checkNotNull(it[ShoppingListAtHome.numerator]), checkNotNull(it[ShoppingListAtHome.denominator])), unit)
        IngredientKey(it[ShoppingListAtHome.ingredientId], it[ShoppingListAtHome.family]) to
            AtHomeEntry(quantity, it[ShoppingListAtHome.version])
    }

private fun tickedQuantities(household: Long, range: ShoppingRange): Map<IngredientKey, ExactQuantity> =
    (ShoppingLists innerJoin ShoppingListTicks).selectAll().where { listScope(household, range) }.associate {
        IngredientKey(it[ShoppingListTicks.ingredientId], it[ShoppingListTicks.family]) to
            ExactQuantity.saved(it[ShoppingListTicks.numerator], it[ShoppingListTicks.denominator])
    }

private fun listId(household: Long, range: ShoppingRange) =
    ShoppingLists.select(ShoppingLists.id).where { listScope(household, range) }.singleOrNull()?.get(ShoppingLists.id)

/** The ID of the list, which the first write creates. When two writes race to create it, Exposed runs the later one again. */
internal fun savedList(household: Long, range: ShoppingRange): Long =
    listId(household, range)
        ?: ShoppingLists.insert {
            it[householdId] = household
            it[startDate] = range.start
            it[endDate] = range.end
        }[ShoppingLists.id]

private fun writeAtHome(household: Long, range: ShoppingRange, key: IngredientKey, entry: AtHomeEntry) {
    val list = savedList(household, range)
    ShoppingListAtHome.upsert {
        it[householdId] = household
        it[listId] = list
        it[ingredientId] = key.ingredientId
        it[family] = key.family
        it[numerator] = entry.quantity?.exact?.numerator?.toBigDecimal()
        it[denominator] = entry.quantity?.exact?.denominator?.toBigDecimal()
        it[unit] = entry.quantity?.unit
        it[version] = entry.version
    }
}

/**
 * Saves the quantity that [atHome] returns for the current line, and returns the updated line.
 * When two devices write at the same time, PostgreSQL stops one transaction. Exposed then runs it again from the start,
 * where it finds the list or the version that the other device saved.
 */
private suspend fun Database.saveAtHome(
    household: Long, range: ShoppingRange, key: IngredientKey, version: Long, atHome: (ShoppingLine, IngredientTotal) -> MeasuredQuantity?,
): ShoppingLine = query {
    exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
    val total = requiredTotal(household, range, key)
    val bought = tickedQuantities(household, range)[key]
    val line = total.line(key, atHomeEntries(household, range)[key], bought)
    if (version != line.version) {
        throw ApiError(HttpStatusCode.Conflict, "The quantity at home changed on another device. Reload the list.")
    }
    val entry = AtHomeEntry(atHome(line, total), version + 1)
    writeAtHome(household, range, key, entry)
    // What was bought can now count as at home. A tick that stays covers only what is still to buy, so that later demand removes it.
    total.line(key, entry, bought).also { if (it.ticked) writeTick(household, range, key, total.toBuy(entry)) }
}

private fun writeTick(household: Long, range: ShoppingRange, key: IngredientKey, toBuy: ExactQuantity) {
    val list = savedList(household, range)
    ShoppingListTicks.upsert {
        it[householdId] = household
        it[listId] = list
        it[ingredientId] = key.ingredientId
        it[family] = key.family
        it[numerator] = toBuy.numerator.toBigDecimal()
        it[denominator] = toBuy.denominator.toBigDecimal()
    }
}

/** Ticks or unticks a line, and returns it. [seen] is the quantity to buy on the screen of the parent. */
private suspend fun Database.saveTick(
    household: Long, range: ShoppingRange, key: IngredientKey, ticked: Boolean, seen: Amount,
): ShoppingLine = query {
    exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
    val total = requiredTotal(household, range, key)
    val entry = atHomeEntries(household, range)[key]
    val line = total.line(key, entry, tickedQuantities(household, range)[key])
    if (ticked && seen != line.toBuy) {
        throw ApiError(HttpStatusCode.Conflict, "The quantity to buy changed. Reload the list.")
    }
    if (!ticked) {
        listId(household, range)?.let { list ->
            ShoppingListTicks.deleteWhere { (listId eq list) and (ingredientId eq key.ingredientId) and (family eq key.family) }
        }
    } else if (!line.ticked) {
        // A line that is already ticked keeps its larger quantity, because the parent did buy that much.
        writeTick(household, range, key, total.toBuy(entry))
    }
    line.copy(ticked = ticked)
}

internal fun Route.shoppingRoutes(database: Database, web: WebAccess, calendar: PlannerCalendar) {
    get("/shopping") {
        val access = call.requireHousehold(database, web)
        val range = shoppingRange(call.request.queryParameters["start"], call.request.queryParameters["end"], calendar,
            access.weekStartsOn)
        val list = database.query {
            exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            val inputs = shoppingInputs(access.householdId, range)
            val lines = shoppingLines(requiredTotals(access.householdId, inputs.batches), atHomeEntries(access.householdId, range),
                tickedQuantities(access.householdId, range))
            val items = addedItems(access.householdId, range)
            ShoppingList(range.start.toString(), range.end.toString(), lines, items,
                groupNames(sectionNames(access.householdId), orderedGroups(access.householdId)),
                listOrder(access.householdId, lines, items), inputs.batches, inputs.unbatchedMeals)
        }
        call.respond(list)
    }

    put("/shopping/at-home") {
        val access = call.requireHousehold(database, web, write = true)
        val input = call.receive<AtHomeDraft>()
        val range = shoppingRange(input.start, input.end, calendar, access.weekStartsOn)
        val quantity = input.atHome?.let { atHomeQuantity(it, input.family) }
        call.respond(database.saveAtHome(access.householdId, range, IngredientKey(input.ingredientId, input.family), input.version) { _, _ -> quantity })
    }

    post("/shopping/have-enough") {
        val access = call.requireHousehold(database, web, write = true)
        val input = call.receive<HaveEnoughDraft>()
        val range = shoppingRange(input.start, input.end, calendar, access.weekStartsOn)
        val saved = database.saveAtHome(access.householdId, range, IngredientKey(input.ingredientId, input.family), input.version) { line, total ->
            if (input.required != line.required) {
                throw ApiError(HttpStatusCode.Conflict, "The required quantity changed. Reload the list.")
            }
            MeasuredQuantity(total.quantity, line.required.unit)
        }
        call.respond(saved)
    }

    put("/shopping/tick") {
        val access = call.requireHousehold(database, web, write = true)
        val input = call.receive<TickDraft>()
        val range = shoppingRange(input.start, input.end, calendar, access.weekStartsOn)
        call.respond(database.saveTick(access.householdId, range, IngredientKey(input.ingredientId, input.family), input.ticked, input.toBuy))
    }
}
