package org.alvaos.photos

import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.net.InetAddress
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.coroutines.resume

/**
 * The check that a plain http address at home is really the NAS, before the session goes there
 * (backend/hub_proof.py): a random number goes out, without cookie or token, and only the NAS can answer it
 * with this phone's key. The answer names the address the NAS was asked at and the one it saw the phone at.
 */
@Serializable
data class ProofKey(val id: String = "", val key: String = "")

object NasProof {
    @Serializable
    private data class Answer(val client: String = "", val proof: String = "")

    private val json = Json { ignoreUnknownKeys = true }
    private val random = SecureRandom()

    fun answer(key: ByteArray, nonce: String, host: String, client: String): String =
        Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }
            .doFinal("alvaos-proof-1\n$nonce\n$host\n$client".toByteArray()).joinToString("") { "%02x".format(it) }

    /**
     * Whether a device in a foreign network could sit at this address: every name, and every address of a home
     * network. A public address is one of a kind. Looks the name up, so not on the main thread.
     */
    fun atHome(host: String): Boolean {
        val found = try { InetAddress.getAllByName(host.removeSurrounding("[", "]")) } catch (e: Exception) { return true }
        return found.any { a ->
            val b = a.address
            a.isSiteLocalAddress || a.isLinkLocalAddress || a.isLoopbackAddress ||
                (b.size == 4 && b[0].toInt() == 100 && (b[1].toInt() and 0xc0) == 64) ||      // 100.64/10 (Tailscale)
                (b.size == 16 && (b[0].toInt() and 0xfe) == 0xfc)                               // fc00::/7
        }
    }

    /**
     * Asks `base` to prove it is the NAS. [sameClient]: the NAS must have seen this phone at its own address, so
     * that a question passed on to the NAS by someone else does not count; off only for a phone without AlvaOS
     * Link, which has no other way when something between changes its address.
     */
    suspend fun check(
        base: String, key: ProofKey, sameClient: Boolean, connectMs: Long = 3_000, readMs: Long = 6_000,
        http: OkHttpClient = HubClient.defaultHttp(),
    ): Boolean = suspendCancellableCoroutine { waiting ->
        val nonce = ByteArray(24).also(random::nextBytes).joinToString("") { "%02x".format(it) }
        var here: InetAddress? = null
        var asked = ""
        val note = Interceptor { chain ->
            here = chain.connection()?.socket()?.localAddress
            asked = chain.request().header("Host").orEmpty()
            chain.proceed(chain.request())
        }
        val secret = try { key.key.chunked(2).map { it.toInt(16).toByte() }.toByteArray() } catch (e: NumberFormatException) { ByteArray(0) }
        val call = try {
            require(secret.isNotEmpty())
            http.newBuilder().connectTimeout(connectMs, TimeUnit.MILLISECONDS).readTimeout(readMs, TimeUnit.MILLISECONDS)
                .followRedirects(false).followSslRedirects(false).addNetworkInterceptor(note).build()
                .newCall(Request.Builder().url("${base.trimEnd('/')}/api/nas-proof?id=${key.id}&nonce=$nonce").build())
        } catch (e: IllegalArgumentException) {
            waiting.resume(false)
            return@suspendCancellableCoroutine
        }
        waiting.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { waiting.resume(false) }
            override fun onResponse(call: Call, response: Response) {
                val good = try {
                    response.use {
                        val got = json.decodeFromString<Answer>(it.body?.string().orEmpty())
                        it.code == 200 &&
                            MessageDigest.isEqual(answer(secret, nonce, asked, got.client).toByteArray(), got.proof.toByteArray()) &&
                            (!sameClient || InetAddress.getByName(got.client).address.contentEquals(here?.address))
                    }
                } catch (e: Exception) {
                    false
                }
                waiting.resume(good)
            }
        })
    }
}
