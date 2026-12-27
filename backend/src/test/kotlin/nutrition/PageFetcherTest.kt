package nutrition

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.GZIPOutputStream
import kotlin.concurrent.thread
import kotlin.test.*
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/** A website on the loopback address, which records the requests that it receives. */
internal class TestSite(private val answer: HttpExchange.() -> Unit) : AutoCloseable {
    class Request(val path: String, val headers: Map<String, List<String>>)

    val requests = CopyOnWriteArrayList<Request>()
    private val executor = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0).also {
        it.executor = executor
        it.createContext("/") { exchange ->
            requests += Request(exchange.requestURI.toString(), exchange.requestHeaders.toMap())
            // The client closes the connection when it refuses a page, so a write can fail here.
            try {
                exchange.use(answer)
            } catch (_: IOException) {
            } catch (_: InterruptedException) {
            }
        }
        it.start()
    }
    val port: Int = server.address.port
    val url = "http://127.0.0.1:$port"

    override fun close() {
        server.stop(0)
        executor.shutdownNow()
    }
}

internal fun HttpExchange.send(status: Int, body: ByteArray = ByteArray(0), vararg headers: Pair<String, String>) {
    headers.forEach { (name, value) -> responseHeaders.add(name, value) }
    sendResponseHeaders(status, if (body.isEmpty()) -1 else body.size.toLong())
    if (body.isNotEmpty()) responseBody.write(body)
}

/** Counts the connections, even those without a request. */
private class InternalService : AutoCloseable {
    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val accepted = AtomicInteger()
    val port: Int = socket.localPort

    init {
        thread(isDaemon = true) {
            try {
                while (true) socket.accept().use {
                    accepted.incrementAndGet()
                    val request = it.getInputStream().bufferedReader()
                    while (!request.readLine().isNullOrEmpty()) Unit
                    it.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nsecret".toByteArray())
                }
            } catch (_: IOException) {
            }
        }
    }

    fun connections(): Int {
        Thread.sleep(100)
        return accepted.get()
    }

    override fun close() = socket.close()
}

class PageFetcherTest {
    private val open = PageFetcher(timeout = 5.seconds) { true }

    private fun problem(fetcher: PageFetcher, link: String): String {
        val error = assertFailsWith<ApiError> { runBlocking { fetcher.fetch(link) } }
        assertEquals(HttpStatusCode.UnprocessableEntity, error.status)
        return error.message
    }

    @Test
    fun `only public addresses on web ports are allowed`() {
        val refused = listOf(
            "0.0.0.0", "0.255.255.255", "10.0.0.0", "10.255.255.255", "100.64.0.0", "100.127.255.255",
            "127.0.0.0", "127.0.0.1", "127.255.255.255", "169.254.0.0", "169.254.169.254", "169.254.255.255",
            "172.16.0.0", "172.31.255.255", "192.0.0.0", "192.0.0.255", "192.0.2.0", "192.0.2.255",
            "192.88.99.0", "192.88.99.255", "192.168.0.0", "192.168.255.255", "198.18.0.0", "198.19.255.255",
            "198.51.100.0", "198.51.100.255", "203.0.113.0", "203.0.113.255",
            "224.0.0.0", "239.255.255.255", "240.0.0.0", "255.255.255.255",
            "::", "::1", "::7f00:1", "64:ff9b::a00:1", "1fff:ffff::", "4000::", "fc00::1", "fdff::1", "fe80::1", "ff02::1",
            "2001::", "2001:0:1::", "2001:1ff:ffff::", "2001:db8::", "2001:db8:ffff:ffff::",
            "2002::", "2002:7f00:1::", "2002:ffff:ffff::", "3fff::", "3fff:fff:ffff::",
        )
        val allowed = listOf(
            "1.0.0.0", "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "126.255.255.255", "128.0.0.0",
            "169.253.255.255", "169.255.0.0", "172.15.255.255", "172.32.0.0", "191.255.255.255", "192.0.1.0", "192.0.3.0",
            "192.52.193.1", "192.88.98.255", "192.88.100.0", "192.167.255.255", "192.169.0.0", "198.17.255.255", "198.20.0.0",
            "198.51.99.255", "198.51.101.0", "203.0.112.255", "203.0.114.0", "223.255.255.255",
            "2000::", "2001:200::", "2001:db7:ffff::", "2001:db9::", "2001:ffff::", "2003::", "2606:4700::1111",
            "3ffe:ffff::", "3fff:1000::",
        )
        fun decision(address: String, port: Int) = isPublicWebAddress(InetSocketAddress(InetAddress.getByName(address), port))
        assertEquals(emptyList(), refused.filter { decision(it, 443) }, "refused addresses")
        assertEquals(allowed, allowed.filter { decision(it, 443) }, "allowed addresses")
        assertEquals(listOf(80, 443), listOf(0, 22, 79, 80, 81, 442, 443, 444, 5432, 8080, 8443).filter { decision("1.1.1.1", it) })
    }

    @Test
    fun `an IPv4 address inside an IPv6 address and an unresolved name are refused`() {
        fun mapped(vararg ipv4: Int): InetSocketAddress {
            val bytes = ByteArray(10) + byteArrayOf(-1, -1) + ipv4.map(Int::toByte)
            // This factory keeps the IPv6 form. InetAddress.getByName converts it to IPv4.
            return InetSocketAddress(Inet6Address.getByAddress(null, bytes, -1), 80)
        }
        assertFalse(isPublicWebAddress(mapped(127, 0, 0, 1)))
        assertFalse(isPublicWebAddress(mapped(10, 0, 0, 1)))
        assertFalse(isPublicWebAddress(InetSocketAddress(InetAddress.getByName("::ffff:192.168.0.1"), 80)))
        assertFalse(isPublicWebAddress(InetSocketAddress.createUnresolved("example.com", 80)))
    }

    @Test
    fun `a page is returned with its charset`() {
        TestSite { send(200, "Pâtes".toByteArray(Charsets.ISO_8859_1), "Content-Type" to "text/html; charset=ISO-8859-1") }.use { site ->
            val page = runBlocking { open.fetch("  ${site.url}/recipe?id=1#steps ") }
            assertEquals("Pâtes", page.bytes.toString(Charsets.ISO_8859_1))
            assertEquals("ISO-8859-1", page.charset)
            assertEquals("/recipe?id=1", site.requests.single().path)
        }
    }

    @Test
    fun `a link that is not a web address is invalid`() {
        listOf("", "recipe", "example.com/pasta", "ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "http://").forEach {
            val error = assertFailsWith<ApiError>(it) { runBlocking { open.fetch(it) } }
            assertEquals(HttpStatusCode.BadRequest, error.status)
            assertEquals("Enter a link that starts with http:// or https://.", error.message)
        }
    }

    @Test
    fun `an internal address is refused before any connection`() {
        InternalService().use { service ->
            // The second guard accepts any port, which shows that the address alone is refused.
            val anyPort = PageFetcher(5.seconds) { isPublicWebAddress(InetSocketAddress(it.address, 80)) }
            for (fetcher in listOf(PageFetcher(), anyPort)) {
                for (host in listOf("localhost", "127.0.0.1", "2130706433", "[::ffff:127.0.0.1]")) {
                    assertEquals("Only public web pages can be imported.", problem(fetcher, "http://$host:${service.port}/"), host)
                }
                assertEquals("Only public web pages can be imported.", problem(fetcher, "https://127.0.0.1:${service.port}/"))
            }
            assertEquals(0, service.connections())
            assertEquals("secret", runBlocking { open.fetch("http://localhost:${service.port}/") }.bytes.decodeToString())
            assertEquals(1, service.connections())
        }
    }

    @Test
    fun `a refused address is reported when another address of the same name fails`() {
        InternalService().use { service ->
            // Where localhost also has an IPv6 address, nothing listens on it, so that attempt fails for another reason.
            val fetcher = PageFetcher(5.seconds) { it.address is Inet6Address }
            assertEquals("Only public web pages can be imported.", problem(fetcher, "http://localhost:${service.port}/"))
            assertEquals(0, service.connections())
        }
    }

    @Test
    fun `a redirect cannot reach an internal service`() {
        InternalService().use { service ->
            TestSite { send(302, headers = arrayOf("Location" to "http://127.0.0.1:${service.port}/")) }.use { site ->
                val guarded = PageFetcher(5.seconds) { it.port == site.port }
                assertEquals("Only public web pages can be imported.", problem(guarded, site.url))
                assertEquals(1, site.requests.size)
                assertEquals(0, service.connections())

                assertEquals("secret", runBlocking { open.fetch(site.url) }.bytes.decodeToString())
                assertEquals(1, service.connections())
            }
        }
    }

    @Test
    fun `a redirect to something other than a web page is refused`() {
        TestSite { send(302, headers = arrayOf("Location" to "file:///etc/passwd")) }.use { site ->
            assertEquals("Only public web pages can be imported.", problem(open, site.url))
        }
    }

    @Test
    fun `five redirects are followed and a sixth is not`() {
        TestSite {
            val left = requestURI.path.removePrefix("/").toInt()
            if (left == 0) send(200, "page".toByteArray()) else send(301, headers = arrayOf("Location" to "${left - 1}"))
        }.use { site ->
            assertEquals("page", runBlocking { open.fetch("${site.url}/5") }.bytes.decodeToString())
            assertEquals(listOf("/5", "/4", "/3", "/2", "/1", "/0"), site.requests.map { it.path })
            site.requests.clear()
            assertEquals("This link redirects too many times.", problem(open, "${site.url}/6"))
            assertEquals(6, site.requests.size)
        }
    }

    @Test
    fun `the size limit applies after decompression`() {
        val fetcher = PageFetcher(5.seconds, maximumBytes = 10_000) { true }
        fun zipped(size: Int) = ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write(ByteArray(size)) } }.toByteArray()
        val bomb = zipped(1_000_000)
        assertTrue(bomb.size < 10_000)
        TestSite {
            when (requestURI.path) {
                "/limit" -> send(200, ByteArray(10_000))
                "/over" -> send(200, ByteArray(10_001))
                "/zipped" -> send(200, zipped(10_000), "Content-Encoding" to "gzip")
                "/bomb" -> send(200, bomb, "Content-Encoding" to "gzip")
            }
        }.use { site ->
            assertEquals(10_000, runBlocking { fetcher.fetch("${site.url}/limit") }.bytes.size)
            assertEquals(10_000, runBlocking { fetcher.fetch("${site.url}/zipped") }.bytes.size)
            assertEquals("This page is too large to import.", problem(fetcher, "${site.url}/over"))
            assertEquals("This page is too large to import.", problem(fetcher, "${site.url}/bomb"))
        }
    }

    @Test
    fun `one deadline covers the answer the body and all the redirects`() {
        val fetcher = PageFetcher(400.milliseconds) { true }
        TestSite {
            when (requestURI.path) {
                "/silent" -> Thread.sleep(5_000)
                "/slow-body" -> {
                    sendResponseHeaders(200, 0)
                    repeat(100) {
                        responseBody.write('a'.code)
                        responseBody.flush()
                        Thread.sleep(50)
                    }
                }
                else -> {
                    Thread.sleep(150)
                    send(302, headers = arrayOf("Location" to "/again"))
                }
            }
        }.use { site ->
            for (path in listOf("/silent", "/slow-body", "/slow-redirects")) {
                val start = System.nanoTime()
                assertEquals("The website took too long to answer.", problem(fetcher, site.url + path), path)
                assertTrue(System.nanoTime() - start < 3_000_000_000, path)
            }
        }
    }

    @Test
    fun `a cancelled import stays cancelled`() {
        TestSite { Thread.sleep(5_000) }.use { site ->
            assertFailsWith<TimeoutCancellationException> {
                runBlocking { withTimeout(200) { open.fetch(site.url) } }
            }
        }
    }

    @Test
    fun `an error of the website is reported with its status in the message only`() {
        TestSite { send(requestURI.path.removePrefix("/").toInt()) }.use { site ->
            for (status in listOf(401, 403, 404, 500, 503)) {
                assertEquals("The website did not send this page (error $status).", problem(open, "${site.url}/$status"))
            }
        }
    }

    @Test
    fun `a website without a name a server or TLS could not be reached`() {
        val loopback = InetAddress.getByName("127.0.0.1")
        val closedPort = ServerSocket(0, 1, loopback).use { it.localPort }
        ServerSocket(0, 1, loopback).use { plain ->
            thread(isDaemon = true) {
                try {
                    while (true) plain.accept().use { it.getOutputStream().write("HTTP/1.1 400 Bad Request\r\n\r\n".toByteArray()) }
                } catch (_: IOException) {
                }
            }
            for (link in listOf("http://recipes.invalid/", "http://127.0.0.1:$closedPort/", "https://127.0.0.1:${plain.localPort}/")) {
                assertEquals("The website could not be reached.", problem(open, link), link)
            }
        }
    }

    @Test
    fun `a body that stops before its end could not be read`() {
        TestSite {
            sendResponseHeaders(200, 100)
            responseBody.write("half".toByteArray())
            responseBody.flush()
        }.use { site -> assertEquals("The website could not be reached.", problem(open, site.url)) }
    }

    @Test
    fun `requests carry no cookies and nothing about the household`() {
        TestSite {
            if (requestURI.path == "/start") send(302, headers = arrayOf("Location" to "/end", "Set-Cookie" to "visitor=1; Path=/"))
            else send(200, "page".toByteArray())
        }.use { site ->
            runBlocking { open.fetch("${site.url}/start") }
            assertEquals(listOf("/start", "/end"), site.requests.map { it.path })
            site.requests.forEach { request ->
                val headers = request.headers.mapKeys { it.key.lowercase() }
                assertEquals(setOf("host", "connection", "accept", "accept-encoding", "user-agent"), headers.keys)
                assertEquals(listOf("Mozilla/5.0 (compatible; recipe-import)"), headers["user-agent"])
            }
        }
    }
}
