package org.alvaos.app

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.alvaos.photos.ProofKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.io.IOException

/** The session only goes to a home address that proved to be the NAS. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class NasTrustTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val key = ProofKey("0123456789abcdef01234567", "00".repeat(32))

    @Before
    fun clean() {
        ctx.getSharedPreferences("alvaos", Context.MODE_PRIVATE).edit().clear().commit()
        NasTrust.clear()
    }

    private fun signedIn() = Store(ctx).apply { server = "http://127.0.0.2:9"; token = "secret" }

    @Test
    fun onlyPlainHomeAddressesAreGuardedAndOnlyOnceThereIsAKey() {
        val store = signedIn()
        assertFalse("a phone without a key works as before", store.guards("http://192.168.1.20:8090"))
        store.proofKey = key
        assertTrue(store.guards("http://192.168.1.20:8090"))
        assertFalse(store.guards("https://192.168.1.20:9443"))
        assertFalse(store.guards("http://127.0.0.1:40000"))          // AlvaOS Link
        assertFalse(store.guards("http://8.8.8.8:8090"))
    }

    @Test
    fun withoutProofNothingIsSent() {
        val store = signedIn()
        store.proofKey = key
        // Nobody listens there, so the proof fails and the request is not even tried.
        val refused = runCatching { store.hub().me() }.exceptionOrNull()
        assertTrue(refused.toString(), refused is IOException && refused.message!!.contains("did not prove"))
        NasTrust.add(store.server, key, 0)
        assertFalse("another network asks again", NasTrust.has(store.server, key, 1))
    }

    @Test
    fun signingOutForgetsTheKey() {
        signedIn().proofKey = key
        assertEquals(key, Store(ctx).proofKey)
        Store(ctx).signOut()
        assertEquals(null, Store(ctx).proofKey)
    }
}
