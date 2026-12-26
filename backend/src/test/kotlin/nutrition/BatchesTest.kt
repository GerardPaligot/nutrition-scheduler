package nutrition

import io.ktor.http.HttpStatusCode
import java.time.LocalDate
import kotlin.test.*

class BatchesTest {
    @Test
    fun `automatic yield follows allocations across meals`() {
        assertEquals(BatchPortions(6, 6, 0, 0), batchPortions(listOf(4, 2), null, null))
        assertEquals(BatchPortions(4, 4, 0, 0), batchPortions(listOf(4), null, null))
        assertEquals(BatchPortions(0, 0, 0, 0), batchPortions(emptyList(), null, null))
    }

    @Test
    fun `fixed and cooked capacity show either unassigned portions or a shortage`() {
        assertEquals(BatchPortions(12, 4, 8, 0), batchPortions(listOf(4), 12, null))
        assertEquals(BatchPortions(5, 6, 0, 1), batchPortions(listOf(4, 2), 5, null))
        assertEquals(BatchPortions(6, 5, 1, 0), batchPortions(listOf(4, 1), null, 6))
    }

    @Test
    fun `factually cooked portions may differ from planned and must be dated by today`() {
        val today = LocalDate.of(2026, 6, 1)
        validateCookedBatch(today, today, 5)
        assertEquals(BatchPortions(5, 6, 0, 1), batchPortions(listOf(4, 2), null, 5))
        assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError> { validateCookedBatch(today.plusDays(1), today, 5) }.status)
        assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError> { validateCookedBatch(today, today, 0) }.status)
    }
}
