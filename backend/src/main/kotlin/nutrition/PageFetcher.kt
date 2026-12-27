package nutrition

import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.IOException
import java.math.BigInteger
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketAddress
import javax.net.SocketFactory
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

private const val REDIRECT_LIMIT = 5

internal class WebPage(val bytes: ByteArray, val charset: String?)

/** A problem with the page. The status of the website is never forwarded, because a 401 would end the session. */
internal fun unusablePage(message: String): Nothing = throw ApiError(HttpStatusCode.UnprocessableEntity, message)

private fun refusedAddress(): Nothing = unusablePage("Only public web pages can be imported.")

/** An IOException, so that OkHttp handles it like any other failed connection. */
private class RefusedAddressException : IOException("This address is not public.")

private class AddressRange(cidr: String) {
    private val bits = cidr.substringAfter('/').toInt()
    private val network = InetAddress.getByName(cidr.substringBefore('/')).address
    private val prefix = prefixOf(network)

    private fun prefixOf(address: ByteArray) = BigInteger(1, address).shiftRight(address.size * 8 - bits)

    operator fun contains(address: ByteArray) = address.size == network.size && prefixOf(address) == prefix
}

private val publicRanges = listOf("0.0.0.0/0", "2000::/3").map(::AddressRange)

private val reservedRanges = listOf(
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
    "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
    "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
    // The transition ranges 2001::/23 and 2002::/16 can carry a private IPv4 address.
    "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
).map(::AddressRange)

internal fun isPublicWebAddress(endpoint: InetSocketAddress): Boolean {
    val address = endpoint.address?.address ?: return false
    return endpoint.port in setOf(80, 443) && publicRanges.any { address in it } && reservedRanges.none { address in it }
}

/**
 * Checks the address at the moment of the connection. It therefore covers names, IP literals, redirects, and retries,
 * and a second DNS answer cannot replace the checked address.
 */
private class GuardedSocketFactory(private val allowed: (InetSocketAddress) -> Boolean) : SocketFactory() {
    override fun createSocket(): Socket = object : Socket(Proxy.NO_PROXY) {
        override fun connect(endpoint: SocketAddress?, timeout: Int) {
            if (endpoint !is InetSocketAddress || !allowed(endpoint)) throw RefusedAddressException()
            super.connect(endpoint, timeout)
        }
    }

    // OkHttp only uses the method above. These would connect without the check.
    override fun createSocket(host: String?, port: Int) = throw UnsupportedOperationException()
    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int) =
        throw UnsupportedOperationException()
    override fun createSocket(host: InetAddress?, port: Int) = throw UnsupportedOperationException()
    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int) =
        throw UnsupportedOperationException()
}

private sealed interface Answer {
    class Redirect(val target: HttpUrl) : Answer
    class Content(val page: WebPage) : Answer
}

/** Makes the only outgoing web requests of the application. */
internal class PageFetcher(
    private val timeout: Duration = 10.seconds,
    private val maximumBytes: Long = 5L * 1024 * 1024,
    allowed: (InetSocketAddress) -> Boolean = ::isPublicWebAddress,
) {
    // The deadline in fetch covers all the redirects and the body, so it replaces the timeouts of each operation.
    private val client = OkHttpClient.Builder()
        .socketFactory(GuardedSocketFactory(allowed))
        .proxy(Proxy.NO_PROXY)
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(Duration.ZERO)
        .readTimeout(Duration.ZERO)
        .writeTimeout(Duration.ZERO)
        .build()

    suspend fun fetch(link: String): WebPage {
        val start = link.trim().toHttpUrlOrNull() ?: invalid("Enter a link that starts with http:// or https://.")
        return withTimeoutOrNull(timeout) { follow(start) } ?: unusablePage("The website took too long to answer.")
    }

    private suspend fun follow(start: HttpUrl): WebPage {
        var url = start
        repeat(REDIRECT_LIMIT + 1) {
            when (val answer = request(url)) {
                is Answer.Content -> return answer.page
                is Answer.Redirect -> url = answer.target
            }
        }
        unusablePage("This link redirects too many times.")
    }

    private suspend fun request(url: HttpUrl): Answer {
        val call = client.newCall(Request.Builder().url(url)
            .header("User-Agent", "Mozilla/5.0 (compatible; recipe-import)")
            .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1")
            .build())
        return suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) =
                    continuation.resumeWith(runCatching { unreachable(e) })

                override fun onResponse(call: Call, response: Response) = continuation.resumeWith(runCatching {
                    try {
                        response.use(::read)
                    } catch (failure: IOException) {
                        unreachable(failure)
                    }
                })
            })
        }
    }

    private fun unreachable(failure: IOException): Nothing {
        // OkHttp tries each address of a name, and attaches the later failures to the first one.
        if ((listOf(failure) + failure.suppressed).any { it is RefusedAddressException }) refusedAddress()
        unusablePage("The website could not be reached.")
    }

    private fun read(response: Response): Answer {
        val location = response.header("Location")
        if (response.isRedirect && location != null) {
            return Answer.Redirect(response.request.url.resolve(location) ?: refusedAddress())
        }
        if (!response.isSuccessful) unusablePage("The website did not send this page (error ${response.code}).")
        // OkHttp has already decompressed this source, and reads no more of it than requested.
        val source = response.body.source()
        if (source.request(maximumBytes + 1)) unusablePage("This page is too large to import.")
        return Answer.Content(WebPage(source.readByteArray(), response.body.contentType()?.charset()?.name()))
    }
}
