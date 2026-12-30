package nutrition

import io.ktor.http.HttpStatusCode
import io.ktor.server.application.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.*
import org.jetbrains.exposed.v1.jdbc.*

private object ShoppingGroupOrder : Table("shopping_group_order") {
    val householdId = reference("household_id", Households.id)
    val groupKey = text("group_key")
    val position = integer("position")
    override val primaryKey = PrimaryKey(householdId, groupKey)
}

private object ShoppingEntryOrder : Table("shopping_entry_order") {
    val householdId = reference("household_id", Households.id)
    val groupKey = text("group_key")
    val position = integer("position")
    val ingredientId = long("ingredient_id").nullable()
    val itemId = long("item_id").nullable()
    val atEnd = bool("at_end").default(false)
    override val primaryKey = PrimaryKey(householdId, groupKey, position)
}

@Serializable
internal enum class EntryKind { INGREDIENT, ITEM }

/** An ingredient has one key for all its measurement families, so that its lines move as one. */
@Serializable
internal data class EntryKey(val kind: EntryKind, val id: Long)

/** The order of the entries of one list. The entries in neither part are between the two, in alphabetical order. */
@Serializable
internal data class ListOrder(
    val version: Long,
    /** The entries that have a place. */
    val entries: List<EntryKey>,
    /** The entries that changed group, and that no parent moved since. */
    val atEnd: List<EntryKey>,
)

/** `shown` is the visible order after the move. */
@Serializable
private data class GroupMove(val version: Long, val moved: String, val shown: List<String>)

@Serializable
private data class EntryMove(val version: Long, val group: String, val moved: EntryKey, val shown: List<EntryKey>)

/** [saved] also has entries that are not on the list. [shown] is what the parent sees after the move. */
private fun <K : Any> placed(saved: List<K>, shown: List<K>, moved: K, fixed: List<K>): List<K> {
    val order = (saved + fixed).distinct().filter { it != moved }.toMutableList()
    val index = shown.indexOf(moved)
    val next = shown.getOrNull(1)?.let(order::indexOf) ?: -1
    val at = if (index > 0) order.indexOf(shown[index - 1]) + 1 else if (next >= 0) next else order.size
    order.add(at, moved)
    return order
}

/** The entries above the moved one get a place too. [saved] has no entry that is only at the end. */
internal fun entryOrder(saved: List<EntryKey>, shown: List<EntryKey>, moved: EntryKey) =
    placed(saved, shown, moved, shown.take(shown.indexOf(moved)))

/** Every group on the list gets a place, except Other while it is last. */
internal fun groupOrder(saved: List<String>, shown: List<String>, moved: String): List<String> {
    val other = catalogKey(FoodType.OTHER.label)
    val fixed = if (shown.last() == other) shown - other else shown
    if (moved == other && shown.last() == other) return (saved - other + fixed).distinct()
    val order = placed(saved, shown, moved, fixed)
    // Moving a group below Other and back must not leave a place for Other.
    return if (order.last() == other) order - other else order
}

/** The keys of the groups that have a place, in order. */
internal fun orderedGroups(household: Long): List<String> =
    ShoppingGroupOrder.select(ShoppingGroupOrder.groupKey).where { ShoppingGroupOrder.householdId eq household }
        .orderBy(ShoppingGroupOrder.position).map { it[ShoppingGroupOrder.groupKey] }

private fun ResultRow.entryKey(): EntryKey = this[ShoppingEntryOrder.ingredientId]?.let { EntryKey(EntryKind.INGREDIENT, it) }
    ?: EntryKey(EntryKind.ITEM, checkNotNull(this[ShoppingEntryOrder.itemId]))

/** The order of the entries of a list. A row that was saved in another group does not count. */
internal fun listOrder(household: Long, lines: List<ShoppingLine>, items: List<AddedItem>): ListOrder {
    val groups = lines.associate { EntryKey(EntryKind.INGREDIENT, it.ingredientId) to catalogKey(it.group) } +
        items.associate { EntryKey(EntryKind.ITEM, it.id) to catalogKey(it.group) }
    // The rows of earlier lists stay, so read only those of this list.
    val (atEnd, entries) = ShoppingEntryOrder.selectAll()
        .where {
            (ShoppingEntryOrder.householdId eq household) and
                ((ShoppingEntryOrder.ingredientId inList lines.map { it.ingredientId }.distinct()) or
                    (ShoppingEntryOrder.itemId inList items.map { it.id }))
        }
        .orderBy(ShoppingEntryOrder.groupKey to SortOrder.ASC, ShoppingEntryOrder.position to SortOrder.ASC)
        .filter { groups[it.entryKey()] == it[ShoppingEntryOrder.groupKey] }
        .partition { it[ShoppingEntryOrder.atEnd] }
    val version = Households.select(Households.shoppingOrderVersion).where { Households.id eq household }
        .single()[Households.shoppingOrderVersion]
    return ListOrder(version, entries.map { it.entryKey() }, atEnd.map { it.entryKey() })
}

/** Refuses an outdated change of the order. The update also locks the household, so that concurrent changes wait. */
private fun nextVersion(household: Long, version: Long) {
    val changed = Households.update({ (Households.id eq household) and (Households.shoppingOrderVersion eq version) }) {
        it[shoppingOrderVersion] = version + 1
    }
    if (changed == 0) throw ApiError(HttpStatusCode.Conflict, "The order changed on another device. Reload the list.")
}

private fun removedGroup(): Nothing =
    throw ApiError(HttpStatusCode.NotFound, "This group is no longer on the shopping list. Reload the list.")

private fun <K> checkShown(shown: List<K>, moved: K) {
    if (moved !in shown || shown.distinct().size != shown.size) invalid("The request data is invalid.")
}

private fun isEntry(entry: EntryKey): Op<Boolean> = when (entry.kind) {
    EntryKind.INGREDIENT -> ShoppingEntryOrder.ingredientId eq entry.id
    EntryKind.ITEM -> ShoppingEntryOrder.itemId eq entry.id
}

private fun deletePlace(household: Long, entry: EntryKey) =
    ShoppingEntryOrder.deleteWhere { (householdId eq household) and isEntry(entry) }

private fun insertPlace(household: Long, group: String, place: Int, entry: EntryKey, last: Boolean) {
    ShoppingEntryOrder.insert {
        it[householdId] = household
        it[groupKey] = group
        it[position] = place
        it[ingredientId] = entry.id.takeIf { entry.kind == EntryKind.INGREDIENT }
        it[itemId] = entry.id.takeIf { entry.kind == EntryKind.ITEM }
        it[atEnd] = last
    }
}

/**
 * Call first in a transaction that can use [placeAtEnd]. A move reads the places of a group, then replaces them.
 * Without this lock, it could delete a place that was saved in between.
 */
internal fun lockOrder(household: Long) {
    Households.select(Households.id).where { Households.id eq household }.forUpdate().single()
}

/**
 * Puts an entry that changed group at the end of its new [group].
 * The new version refuses a move from an outdated screen, which could put the entry back in its earlier group.
 */
internal fun placeAtEnd(household: Long, entry: EntryKey, group: String) {
    val key = catalogKey(group)
    deletePlace(household, entry)
    val last = ShoppingEntryOrder.select(ShoppingEntryOrder.position)
        .where { (ShoppingEntryOrder.householdId eq household) and (ShoppingEntryOrder.groupKey eq key) }
        .maxOfOrNull { it[ShoppingEntryOrder.position] }
    insertPlace(household, key, if (last == null) 0 else last + 1, entry, last = true)
    Households.update({ Households.id eq household }) { it[shoppingOrderVersion] = shoppingOrderVersion + 1 }
}

private fun moveGroup(household: Long, moved: String, shown: List<String>) {
    val known = groupNames(sectionNames(household)).map(::catalogKey).toSet()
    if (moved !in known) removedGroup()
    val order = groupOrder(orderedGroups(household), shown.filter { it in known }, moved)
    ShoppingGroupOrder.deleteWhere { householdId eq household }
    order.forEachIndexed { index, key ->
        ShoppingGroupOrder.insert {
            it[householdId] = household
            it[groupKey] = key
            it[position] = index
        }
    }
}

private fun moveEntry(household: Long, group: String, moved: EntryKey, shown: List<EntryKey>) {
    if (group !in groupNames(sectionNames(household)).map(::catalogKey)) removedGroup()
    val ids = shown.groupBy({ it.kind }, { it.id })
    val ingredients = existingIngredients(household, ids[EntryKind.INGREDIENT].orEmpty())
    val items = existingItems(household, ids[EntryKind.ITEM].orEmpty())
    val visible = shown.filter { it.id in if (it.kind == EntryKind.INGREDIENT) ingredients else items }
    if (moved !in visible) removedItem()

    val inGroup = (ShoppingEntryOrder.householdId eq household) and (ShoppingEntryOrder.groupKey eq group)
    val (atEnd, saved) = ShoppingEntryOrder.selectAll().where { inGroup }.orderBy(ShoppingEntryOrder.position)
        .partition { it[ShoppingEntryOrder.atEnd] }
    val order = entryOrder(saved.map { it.entryKey() }, visible, moved)
    ShoppingEntryOrder.deleteWhere { inGroup }
    // A place in another group is from before the entry changed group.
    for (entry in order) deletePlace(household, entry)
    val last = atEnd.map { it.entryKey() } - order.toSet()
    (order + last).forEachIndexed { index, entry -> insertPlace(household, group, index, entry, last = index >= order.size) }
}

internal fun Route.shoppingOrderRoutes(database: Database, web: WebAccess) {
    route("/shopping/order") {
        put("/groups") {
            val access = call.requireHousehold(database, web, write = true)
            val move = call.receive<GroupMove>()
            val moved = catalogKey(move.moved)
            val shown = move.shown.map(::catalogKey)
            checkShown(shown, moved)
            database.query {
                nextVersion(access.householdId, move.version)
                moveGroup(access.householdId, moved, shown)
            }
            call.respond(HttpStatusCode.NoContent)
        }

        put("/entries") {
            val access = call.requireHousehold(database, web, write = true)
            val move = call.receive<EntryMove>()
            checkShown(move.shown, move.moved)
            database.query {
                nextVersion(access.householdId, move.version)
                moveEntry(access.householdId, catalogKey(move.group), move.moved, move.shown)
            }
            call.respond(HttpStatusCode.NoContent)
        }

        delete {
            val access = call.requireHousehold(database, web, write = true)
            val version = call.request.queryParameters["version"]?.toLongOrNull() ?: invalid("An order version is required.")
            database.query {
                nextVersion(access.householdId, version)
                ShoppingGroupOrder.deleteWhere { householdId eq access.householdId }
                ShoppingEntryOrder.deleteWhere { householdId eq access.householdId }
            }
            call.respond(HttpStatusCode.NoContent)
        }
    }
}
