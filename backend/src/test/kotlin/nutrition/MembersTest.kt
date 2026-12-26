package nutrition

import io.ktor.http.HttpStatusCode
import kotlin.test.*

class MembersTest {
    @Test
    fun `members retain their role and trim surrounding space from the name`() {
        assertEquals(MemberDraft("Lou", MemberRole.CHILD), MemberDraft(" Lou ", MemberRole.CHILD).validated())
    }

    @Test
    fun `blank names are rejected`() {
        val error = assertFailsWith<ApiError> { MemberDraft("  ", MemberRole.ADULT).validated() }
        assertEquals(HttpStatusCode.BadRequest, error.status)
    }
}
