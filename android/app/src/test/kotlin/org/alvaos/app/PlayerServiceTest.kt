package org.alvaos.app

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PlayerServiceTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    @After
    fun done() {
        PlayerService.stop(context)
        PlayerService.control = null
    }

    @Test
    fun whatThePageSaysIsChecked() {
        assertNull(PlayerService.Track.parse("nonsense"))
        assertNull(PlayerService.Track.parse("{\"artist\":\"x\"}"))
        assertEquals(PlayerService.Track("Tide", "", true), PlayerService.Track.parse("{\"title\":\"Tide\",\"playing\":true}"))
    }

    @Test
    fun whatPlaysIsCarriedOverToANewPageOnce() {
        val handover = PlayerHandover()
        handover.take("null")
        assertNull(handover.script())
        handover.take("{\"index\":2,\"time\":61.5,\"playing\":true}")
        handover.take("null")                                    // a second look at an empty page loses nothing
        handover.command("pause")
        val script = handover.script()!!
        assert(script.startsWith("window.HubPlayer&&window.HubPlayer.restore({"))
        assert("\"playing\":false" in script && "\"time\":61.5" in script)
        assertNull(handover.script())
        handover.take("{\"index\":0}")
        handover.command("stop")
        assertNull(handover.script())
    }

    @Test
    fun showsTheTitleWithButtonsAndCloseStopsThePlayer() {
        val commands = mutableListOf<String>()
        PlayerService.control = { commands += it }
        PlayerService.update(context, PlayerService.Track("Tide", "The Waves", false))
        assertNull(PlayerService.current)                       // nothing was playing: nothing to keep alive
        PlayerService.update(context, PlayerService.Track("Tide", "The Waves", true))
        val service = Robolectric.buildService(PlayerService::class.java).create().startCommand(0, 1)
        val notification = shadowOf(service.get()).lastForegroundNotification
        assertEquals("Tide", notification.extras.getString("android.title"))
        assertEquals(listOf("Previous", "Pause", "Next", "Close"), notification.actions.map { it.title.toString() })
        notification.actions.forEach { action ->
            service.get().onStartCommand(shadowOf(action.actionIntent).savedIntent, 0, 2)
        }
        assertEquals(listOf("previous", "pause", "next", "stop"), commands)
        assertNull(PlayerService.current)
    }
}
