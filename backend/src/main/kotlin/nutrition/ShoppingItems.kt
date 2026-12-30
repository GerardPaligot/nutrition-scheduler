package nutrition

import io.ktor.http.HttpStatusCode
import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.jdbc.*
import java.math.BigDecimal

private object ShoppingListItems : Table("shopping_list_items") {
    val id = long("id").autoIncrement()
    val householdId = reference("household_id", Households.id)
    val listId = reference("list_id", ShoppingLists.id)
    val name = varchar("name", 120)
    val quantity = decimal("quantity", 15, 6).nullable()
    val unit = enumerationByName<IngredientUnit>("unit", 5).nullable()
    val sectionId = optReference("section_id", StoreSections.id)
    val ticked = bool("ticked").default(false)
    val version = long("version").default(1)
    override val primaryKey = PrimaryKey(id)
}

/** An item that a parent added to one list. No recipe needs it, so the plan never changes it. */
@Serializable
internal data class AddedItem(
    val id: Long,
    val name: String,
    val amount: Amount?,
    /** The section that a parent chose for the item, or null. */
    val section: String?,
    val ticked: Boolean,
    val version: Long,
) {
    /** The group that shows the item. */
    val group: String = groupOf(section, name)
}

// The nullable fields have no default, so that a request cannot clear one by omitting its key.
@Serializable
private data class NewItemDraft(val start: String, val end: String, val name: String, val amount: Amount?, val section: String?)

@Serializable
private data class ItemDraft(
    val name: String,
    val amount: Amount?,
    val section: String?,
    // Saving a section can rename it. Without a change, an outdated form must not bring back an earlier spelling.
    val sectionChanged: Boolean,
    val version: Long,
)

@Serializable
private data class ItemTickDraft(val ticked: Boolean)

private data class ItemInput(val name: String, val quantity: BigDecimal?, val unit: IngredientUnit?, val section: String?)

private fun itemInput(name: String, amount: Amount?, section: String?): ItemInput {
    val itemName = requiredName(name, "item")
    return ItemInput(itemName, amount?.let { quantityFor(it.quantity, itemName) }, amount?.unit, section?.let { requiredName(it, "section") })
}

private fun itemScope(household: Long, id: Long) =
    (ShoppingListItems.householdId eq household) and (ShoppingListItems.id eq id)

private fun items(scope: Op<Boolean>): List<AddedItem> =
    (ShoppingListItems innerJoin ShoppingLists leftJoin StoreSections).selectAll().where { scope }.orderBy(ShoppingListItems.id).map {
        val unit = it[ShoppingListItems.unit]
        val amount = unit?.let { _ -> Amount(checkNotNull(it[ShoppingListItems.quantity]).stripTrailingZeros().toPlainString(), unit) }
        AddedItem(it[ShoppingListItems.id], it[ShoppingListItems.name], amount, it.getOrNull(StoreSections.name),
            it[ShoppingListItems.ticked], it[ShoppingListItems.version])
    }

internal fun addedItems(household: Long, range: ShoppingRange) = items(listScope(household, range))

internal fun itemSections(household: Long) = ShoppingListItems.select(ShoppingListItems.sectionId)
    .where { (ShoppingListItems.householdId eq household) and ShoppingListItems.sectionId.isNotNull() }

/** Those of the [ids] that are added items of the household, on any list. */
internal fun existingItems(household: Long, ids: List<Long>): Set<Long> = ShoppingListItems.select(ShoppingListItems.id)
    .where { (ShoppingListItems.householdId eq household) and (ShoppingListItems.id inList ids) }
    .map { it[ShoppingListItems.id] }.toSet()

/** Call when a write with a version changed no row. */
private fun refuseItemWrite(scope: Op<Boolean>): Nothing {
    if (ShoppingListItems.select(ShoppingListItems.id).where { scope }.empty()) removedItem()
    throw ApiError(HttpStatusCode.Conflict, "This item changed on another device. Reload the list.")
}

internal fun removedItem(): Nothing =
    throw ApiError(HttpStatusCode.NotFound, "This item is no longer on the shopping list. Reload the list.")

internal fun Route.shoppingItemRoutes(database: Database, web: WebAccess, calendar: PlannerCalendar) {
    route("/shopping/items") {
        post {
            val access = call.requireHousehold(database, web, write = true)
            val draft = call.receive<NewItemDraft>()
            val range = shoppingRange(draft.start, draft.end, calendar, access.weekStartsOn)
            val input = itemInput(draft.name, draft.amount, draft.section)
            val item = database.query {
                val household = access.householdId
                val section = input.section?.let { sectionId(household, it) }
                val list = savedList(household, range)
                val id = ShoppingListItems.insert {
                    it[householdId] = household
                    it[listId] = list
                    it[name] = input.name
                    it[quantity] = input.quantity
                    it[unit] = input.unit
                    it[ShoppingListItems.sectionId] = section
                }[ShoppingListItems.id]
                items(itemScope(household, id)).single()
            }
            call.respond(HttpStatusCode.Created, item)
        }

        put("/{id}") {
            val access = call.requireHousehold(database, web, write = true)
            val id = call.resourceId()
            val draft = call.receive<ItemDraft>()
            val input = itemInput(draft.name, draft.amount, draft.section)
            val item = database.query {
                lockOrder(access.householdId)
                val scope = itemScope(access.householdId, id)
                val previous = items(scope).singleOrNull()
                val section = if (draft.sectionChanged) input.section?.let { sectionId(access.householdId, it) } else null
                val changed = ShoppingListItems.update({ scope and (ShoppingListItems.version eq draft.version) }) {
                    it[name] = input.name
                    it[quantity] = input.quantity
                    it[unit] = input.unit
                    if (draft.sectionChanged) it[ShoppingListItems.sectionId] = section
                    it[version] = draft.version + 1
                }
                if (changed == 0 || previous == null) refuseItemWrite(scope)
                items(scope).single().also {
                    // A new name can also change the group.
                    if (catalogKey(it.group) != catalogKey(previous.group)) {
                        placeAtEnd(access.householdId, EntryKey(EntryKind.ITEM, id), it.group)
                    }
                }
            }
            call.respond(item)
        }

        // A tick keeps the version, so that it never blocks a form that is open on another device.
        put("/{id}/tick") {
            val access = call.requireHousehold(database, web, write = true)
            val id = call.resourceId()
            val draft = call.receive<ItemTickDraft>()
            val item = database.query {
                val scope = itemScope(access.householdId, id)
                if (ShoppingListItems.update({ scope }) { it[ticked] = draft.ticked } == 0) removedItem()
                items(scope).single()
            }
            call.respond(item)
        }

        delete("/{id}") {
            val access = call.requireHousehold(database, web, write = true)
            val id = call.resourceId()
            val version = call.request.queryParameters["version"]?.toLongOrNull() ?: invalid("An item version is required.")
            database.query {
                val scope = itemScope(access.householdId, id)
                if (ShoppingListItems.deleteWhere { scope and (ShoppingListItems.version eq version) } == 0) refuseItemWrite(scope)
            }
            call.respond(HttpStatusCode.NoContent)
        }
    }
}
