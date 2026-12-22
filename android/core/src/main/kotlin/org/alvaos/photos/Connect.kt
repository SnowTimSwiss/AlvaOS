package org.alvaos.photos

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * One way to the NAS. `find` answers with the address when it works (it has its own time limit), else null.
 * A lower rank is the better way: 0 the one that worked last, 1 another address, 2 AlvaOS Link.
 */
class Way(val rank: Int, val find: suspend () -> String?)

/**
 * Tries all ways at once and takes the first that works, so a way that does not answer costs no time.
 * When a way works while a better one is still being asked, the better one gets [graceMs] to answer too:
 * at home the direct address wins over Link, away Link wins shortly after it answered.
 */
suspend fun firstWay(ways: List<Way>, graceMs: Long = 500): String? {
    // A scope of its own: a slow way must not hold up the answer.
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    try {
        val results = Channel<Pair<Way, String?>>(Channel.UNLIMITED)
        ways.forEach { way ->
            scope.launch {
                val address = try {
                    way.find()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    null
                }
                results.send(way to address)
            }
        }
        val pending = ways.toMutableList()
        var best: Pair<Way, String>? = null
        var graceEnds = 0L
        while (pending.isNotEmpty()) {
            val found = best
            if (found != null && pending.none { it.rank < found.first.rank }) break
            val next = if (found == null) results.receive()
            else withTimeoutOrNull(maxOf(0, graceEnds - System.nanoTime() / 1_000_000)) { results.receive() } ?: break
            pending.remove(next.first)
            val address = next.second ?: continue
            if (found == null) graceEnds = System.nanoTime() / 1_000_000 + graceMs
            if (found == null || next.first.rank < found.first.rank) best = next.first to address
        }
        return best?.second
    } finally {
        scope.cancel()
    }
}

/** Which Hub app a page address belongs to ("…/#app=calendar"); folders of Files have no such mark. */
fun hubAppOf(url: String): String =
    Regex("[#&]app=([A-Za-z0-9_-]+)").find(url)?.groupValues?.get(1) ?: "files"
