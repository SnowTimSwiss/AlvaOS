package org.alvaos.photos

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ConnectTest {
    private fun way(rank: Int, after: Long, address: String?) = Way(rank) { delay(after); address }

    private fun timed(ways: List<Way>, grace: Long = 300): Pair<String?, Long> {
        val start = System.nanoTime()
        val found = runBlocking { firstWay(ways, grace) }
        return found to (System.nanoTime() - start) / 1_000_000
    }

    @Test
    fun theLastGoodWayIsTakenAtOnce() {
        val (found, ms) = timed(listOf(way(0, 10, "home"), way(2, 5_000, "link")))
        assertEquals("home", found)
        assertTrue(ms < 2_000, "$ms ms")
    }

    @Test
    fun awayLinkDoesNotWaitForTheDeadHomeAddress() {
        val (found, ms) = timed(listOf(way(0, 10_000, null), way(1, 10_000, null), way(2, 50, "link")))
        assertEquals("link", found)
        assertTrue(ms < 2_000, "$ms ms")
    }

    @Test
    fun atHomeTheDirectWayWinsOverAFasterLink() {
        val (found, _) = timed(listOf(way(1, 100, "home"), way(2, 10, "link")))
        assertEquals("home", found)
    }

    @Test
    fun aWorkingWayIsNotDroppedBecauseAnotherAnsweredFirst() {
        val (found, _) = timed(listOf(way(0, 100, "current"), way(1, 10, "other")))
        assertEquals("current", found)
    }

    @Test
    fun nothingWorks() {
        assertNull(timed(listOf(way(0, 10, null), Way(1) { error("no library") })).first)
        assertNull(timed(emptyList()).first)
    }

    @Test
    fun theProbeTakesSignedOutAsReachableAndGivesUpOnSilence() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        server.start()
        val client = HubClient(server.url("/").toString())
        runBlocking {
            assertTrue(client.probe())
            assertFalse(client.probe(1_000, 300))
            assertFalse(HubClient("not an address").probe())
        }
        server.shutdown()
    }

    @Test
    fun theAppOfAPageAddress() {
        assertEquals("calendar", hubAppOf("http://nas:8090/#app=calendar"))
        assertEquals("files", hubAppOf("http://nas:8090/#share=Home&path=a"))
        assertEquals("files", hubAppOf("http://nas:8090/"))
    }
}
