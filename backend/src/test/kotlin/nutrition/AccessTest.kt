package nutrition

import kotlin.test.*

class AccessTest {
    @Test
    fun `pairing keys can be typed in lowercase and without the hyphen`() {
        assertEquals("AB12CD34EF", normalizeKey(" ab12c-d34ef "))
    }

    @Test
    fun `device names come from the browser`() {
        assertEquals("iPhone", deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"))
        assertEquals("Mac or iPad", deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"))
        assertEquals("Unknown device", deviceName(null))
    }

    @Test
    fun `the program of the command line has its own device name`() {
        assertEquals("Command line", deviceName("nutrition-command/1"))
        assertEquals("Command line", deviceName("nutrition-command/2 (Linux)"))
        assertEquals("Linux", deviceName("Mozilla/5.0 (X11; Linux x86_64) nutrition-command/1"))
    }

    @Test
    fun `device cookies are secure for an HTTPS origin`() {
        assertTrue(WebAccess("https://meals.example.com").secure)
        assertFalse(WebAccess("http://localhost:8080").secure)
        assertFailsWith<IllegalArgumentException> { WebAccess("https://meals.example.com/api") }
    }
}
