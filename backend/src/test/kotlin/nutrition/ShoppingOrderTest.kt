package nutrition

import kotlin.test.Test
import kotlin.test.assertEquals

class ShoppingOrderTest {
    private fun entry(id: Int) = EntryKey(EntryKind.INGREDIENT, id.toLong())
    private fun entries(vararg ids: Int) = ids.map(::entry)

    @Test
    fun `a moved entry and those above it get a place and the others do not`() {
        assertEquals(entries(3), entryOrder(emptyList(), entries(3, 1, 2, 4), entry(3)))
        assertEquals(entries(1, 3), entryOrder(emptyList(), entries(1, 3, 2, 4), entry(3)))
        assertEquals(entries(2, 3, 1), entryOrder(emptyList(), entries(2, 3, 1, 4), entry(1)))
        // The entries that already have a place show the same order as the parent sees.
        assertEquals(entries(1, 3, 2), entryOrder(entries(1, 2, 3), entries(1, 3, 2, 4), entry(3)))
        assertEquals(entries(2, 3, 1), entryOrder(entries(1, 2, 3), entries(2, 3, 1, 4), entry(1)))
        assertEquals(entries(3, 1, 2), entryOrder(entries(1, 2, 3), entries(3, 1, 2, 4), entry(3)))
    }

    @Test
    fun `an ingredient and an added item with the same number are two entries`() {
        val item = EntryKey(EntryKind.ITEM, 1)
        assertEquals(listOf(item, entry(1)), entryOrder(entries(1), listOf(item, entry(1)), item))
    }

    @Test
    fun `entries that are not on the list keep their order`() {
        val saved = entries(10, 1, 11, 2, 12, 3, 13)
        for (shown in listOf(entries(3, 1, 2), entries(1, 3, 2))) {
            val order = entryOrder(saved, shown, entry(3))
            assertEquals(entries(10, 11, 12, 13), order.filter { it.id >= 10 })
            assertEquals(shown, order.filter { it.id < 10 })
        }
        val down = entryOrder(saved, entries(2, 3, 1), entry(1))
        assertEquals(entries(10, 11, 12, 13), down.filter { it.id >= 10 })
        assertEquals(entries(2, 3, 1), down.filter { it.id < 10 })
    }

    @Test
    fun `the first move of a group fixes every group on the list except a last Other`() {
        assertEquals(listOf("b", "a", "c"), groupOrder(emptyList(), listOf("b", "a", "c", "other"), "b"))
        assertEquals(listOf("b", "a", "c"), groupOrder(emptyList(), listOf("b", "a", "c"), "a"))
        assertEquals(listOf("a", "b", "hidden"), groupOrder(listOf("b", "hidden"), listOf("a", "b", "other"), "a"))
    }

    @Test
    fun `Other has a place only while a group is below it`() {
        assertEquals(listOf("a", "other", "b"), groupOrder(emptyList(), listOf("a", "other", "b"), "b"))
        assertEquals(listOf("other", "a", "b"), groupOrder(emptyList(), listOf("other", "a", "b"), "other"))
        assertEquals(listOf("a", "b"), groupOrder(listOf("other", "a", "b"), listOf("a", "b", "other"), "other"))
        assertEquals(listOf("a", "b"), groupOrder(listOf("a", "other", "b"), listOf("a", "b", "other"), "b"))
        assertEquals(listOf("a", "b", "hidden"), groupOrder(listOf("a", "other", "b", "hidden"), listOf("a", "b", "other"), "other"))
    }
}
