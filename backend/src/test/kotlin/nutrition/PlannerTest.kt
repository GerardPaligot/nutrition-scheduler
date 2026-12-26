package nutrition

import io.ktor.http.HttpStatusCode
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.test.*

class PlannerTest {
    private val draft = MealDraft("2026-12-28", MealSlot.DINNER, 1, listOf(3, 4, 3))

    @Test
    fun `an assignment carries distinct individual diners and an optional portion override`() {
        val automatic = draft.validated()
        assertEquals(setOf(3L, 4L), automatic.dinerIds)
        assertNull(automatic.portionOverride)
        assertEquals(6, draft.copy(portionOverride = 6).validated().portionOverride)
    }

    @Test
    fun `an assignment requires a recipe and diners and rejects a nonpositive override`() {
        for (draft in listOf(draft.copy(dinerIds = emptyList()), draft.copy(dinerIds = listOf(0)),
            draft.copy(recipeId = 0), draft.copy(portionOverride = 0))) {
            assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError> { draft.validated() }.status)
        }
    }

    @Test
    fun `the current week uses the household date when UTC is still on Sunday`() {
        val clock = Clock.fixed(Instant.parse("2026-12-27T23:30:00Z"), ZoneOffset.UTC)
        val calendar = PlannerCalendar(clock = clock)
        assertEquals(LocalDate.of(2026, 12, 28), calendar.today())
        assertEquals(LocalDate.of(2026, 12, 28), calendar.weekStart(null, calendar.today()))
    }

    @Test
    fun `Sunday and the following Monday belong to different weeks across a year boundary`() {
        val calendar = PlannerCalendar()
        val today = LocalDate.of(2026, 12, 28)
        assertEquals(today, calendar.weekStart("2027-01-03", today))
        assertEquals(LocalDate.of(2027, 1, 4), calendar.weekStart("2027-01-04", today))
    }

    @Test
    fun `invalid or noncanonical dates are rejected`() {
        for (value in listOf("2027-02-29", "2027-2-01", "0000-12-31", "2027-01-02T12:00:00")) {
            assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError> { mealDate(value) }.status)
        }
        assertEquals(LocalDate.of(2028, 2, 29), mealDate("2028-02-29"))
    }

    @Test
    fun `a meal selects one source and can create a new batch with a date`() {
        assertEquals(MealSource.Recipe(1), draft.validated().source)
        assertEquals(MealSource.Batch(3), draft.copy(recipeId = null, batchId = 3).validated().source)
        assertEquals(MealSource.NewBatch(1, LocalDate.of(2026, 12, 27)),
            draft.copy(newCookDate = "2026-12-27").validated().source)
        for (invalid in listOf(draft.copy(batchId = 3), draft.copy(recipeId = null), draft.copy(newCookDate = "2026-02-30"))) {
            assertEquals(HttpStatusCode.BadRequest, assertFailsWith<ApiError> { invalid.validated() }.status)
        }
    }
}
