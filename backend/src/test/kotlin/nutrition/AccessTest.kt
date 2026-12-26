package nutrition

import kotlin.test.*

class AccessTest {
    @Test
    fun `password hashes verify only the supplied password and use independent salts`() {
        val password = "a lengthy phrase".toCharArray()
        val first = hashPassword(password)
        val second = hashPassword(password)
        assertNotEquals(first, second)
        assertTrue(passwordMatches(password, first))
        assertFalse(passwordMatches("the wrong phrase".toCharArray(), first))
    }

    @Test
    fun `reject short provisioned passwords`() {
        assertFailsWith<IllegalArgumentException> { hashPassword("short".toCharArray()) }
    }

    @Test
    fun `session cookies are secure for an HTTPS origin`() {
        assertTrue(WebAccess("https://meals.example.com").secure)
        assertFalse(WebAccess("http://localhost:8080").secure)
        assertFailsWith<IllegalArgumentException> { WebAccess("https://meals.example.com/api") }
    }
}
