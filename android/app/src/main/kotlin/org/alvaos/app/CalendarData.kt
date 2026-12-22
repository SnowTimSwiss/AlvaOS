package org.alvaos.app

import android.content.Context
import org.alvaos.photos.Agenda
import org.alvaos.photos.AgendaEntry
import org.alvaos.photos.HubException
import java.io.File
import java.time.LocalDateTime

/**
 * What the calendar widget shows: the last answer of the NAS, kept on the phone so it is there offline too,
 * and whether the app may still ask (signed out, calendar turned off).
 */
class CalendarData(context: Context) {
    private val ctx = context.applicationContext
    private val store = Store(ctx)
    private val prefs = ctx.getSharedPreferences("widget", Context.MODE_PRIVATE)
    private val file = File(ctx.filesDir, "widget_calendar.json")

    enum class State { SignedOut, Ended, Off, Waiting, Ready }

    /** Whose calendar the kept file is: another person or NAS never sees it. */
    private fun owner() = "${store.user}@${store.nasName}"

    val state: State get() = when {
        !store.signedIn || store.demo -> State.SignedOut
        prefs.getString("problem", "") == "ended" -> State.Ended
        prefs.getString("problem", "") == "off" -> State.Off
        !file.exists() || prefs.getString("owner", "") != owner() -> State.Waiting
        else -> State.Ready
    }

    /** When the NAS was last asked with success (ms), 0 never. */
    val fetched: Long get() = prefs.getLong("fetched", 0)

    fun entries(now: LocalDateTime = LocalDateTime.now()): List<AgendaEntry> =
        if (state != State.Ready) emptyList()
        else runCatching { Agenda.upcoming(Agenda.parse(file.readText()), now) }.getOrDefault(emptyList())

    fun keep(json: String) {
        val next = File(file.path + ".new")
        next.writeText(json)
        next.renameTo(file)
        prefs.edit().putString("owner", owner()).putString("problem", "").putLong("fetched", System.currentTimeMillis()).apply()
    }

    private fun problem(what: String) = prefs.edit().putString("problem", what).apply()

    fun clear() {
        file.delete()
        prefs.edit().clear().apply()
    }

    /** Asks the NAS with the app's sign-in; without a way to it the kept answer stays. Not on the main thread. */
    fun fetch() {
        if (!store.signedIn || store.demo) return
        if (!store.connect()) return
        try {
            keep(store.hub().calendar())
        } catch (e: HubException) {
            // The widget never signs the app out; opening the app sorts that out.
            when (e.status) {
                401 -> problem("ended")
                403, 404 -> { file.delete(); problem("off") }
            }
        } catch (e: Exception) { /* next time */ }
    }
}
