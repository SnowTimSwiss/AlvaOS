package org.alvaos.photos

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import java.io.IOException
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NasProofTest {
    private val secret = ByteArray(32) { it.toByte() }
    private val key = ProofKey("0123456789abcdef01234567", secret.joinToString("") { "%02x".format(it) })
    private val server = MockWebServer()
    private val asked = mutableListOf<RecordedRequest>()

    @AfterTest
    fun stop() { server.shutdown() }

    /** A NAS (or an impostor) that answers with [with] as its key and says it saw the phone at [seen]. */
    private fun nas(with: ByteArray = secret, seen: String = "127.0.0.1", host: String? = null): String {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                asked += request
                val nonce = request.requestUrl!!.queryParameter("nonce")!!
                val proof = NasProof.answer(with, nonce, host ?: request.getHeader("Host")!!, seen)
                return MockResponse().setBody("""{"client":"$seen","proof":"$proof"}""")
            }
        }
        server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
        return "http://127.0.0.1:${server.port}"
    }

    private fun check(base: String, sameClient: Boolean = true) = runBlocking { NasProof.check(base, key, sameClient) }

    @Test
    fun theSameVectorAsTheNas() {
        // backend/tests/test_hub_proof.py checks the very same.
        assertEquals("efaaebd93ac8336153181fe6d1ec0d8189abbcbcdc815bbb5f5c6925cd2bd86b", NasProof.answer(secret, "ab".repeat(16), "192.168.1.20:8090", "192.168.1.30"))
    }

    @Test
    fun theRealNasIsBelievedAndAskedWithoutAnyCookie() {
        assertTrue(check(nas()))
        assertEquals(null, asked[0].getHeader("Cookie"))
    }

    @Test
    fun anotherKeyIsNotBelieved() { assertFalse(check(nas(with = ByteArray(32)))) }

    @Test
    fun anAnswerForAnotherAddressIsNotBelieved() { assertFalse(check(nas(host = "192.168.1.20:8090"))) }

    @Test
    fun anAnswerFetchedByAThirdPartyIsNotBelievedExceptWithoutLink() {
        val base = nas(seen = "192.168.1.66")
        assertFalse(check(base))
        assertTrue(check(base, sameClient = false))
    }

    @Test
    fun anythingElseIsNotBelieved() {
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setResponseCode(308).setHeader("Location", "https://nas.example.invalid/"))
        server.enqueue(MockResponse().setBody("<html>a router</html>"))
        server.start()
        val base = server.url("/").toString()
        repeat(3) { assertFalse(check(base)) }
    }

    @Test
    fun theSessionIsNotSentToAnAddressThatDidNotProveItself() {
        server.enqueue(MockResponse().setBody("{}"))
        server.start()
        val client = HubClient(server.url("/").toString(), "secret-token", trusted = { false })
        assertFailsWith<IOException> { client.me() }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun whichAddressesAreOneOfAKind() {
        for (home in listOf("192.168.1.20", "10.0.0.5", "172.20.1.1", "100.101.1.1", "169.254.3.3", "fd00::1", "[fe80::1]", "nas.invalid"))
            assertTrue(NasProof.atHome(home), home)
        for (public in listOf("8.8.8.8", "100.200.1.1", "172.32.0.1", "[2001:4860:4860::8888]"))
            assertFalse(NasProof.atHome(public), public)
    }
}
