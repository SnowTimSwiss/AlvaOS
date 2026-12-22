package org.alvaos.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.IBinder
import org.json.JSONObject

/**
 * Music and audiobooks go on with the screen off. The Hub's page does the
 * playing (player.js); this small foreground service keeps Android from
 * freezing the app meanwhile and shows the title with previous, play/pause and
 * next, also on the lock screen and for headphone buttons. It ends when the
 * player is closed or the app is swiped away.
 */
class PlayerService : Service() {
    /** What is playing, as the page told it. */
    data class Track(val title: String, val artist: String, val playing: Boolean) {
        companion object {
            fun parse(json: String): Track? = try {
                val o = JSONObject(json)
                Track(o.getString("title").take(200), o.optString("artist").take(200), o.getBoolean("playing"))
            } catch (e: org.json.JSONException) {
                null
            }
        }
    }

    private var session: MediaSession? = null
    /** Headphones pulled out: pause, do not go on over the speaker. */
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = send("pause")
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Playing", NotificationManager.IMPORTANCE_LOW))
        session = MediaSession(this, "AlvaOS").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() = send("play")
                override fun onPause() = send("pause")
                override fun onSkipToNext() = send("next")
                override fun onSkipToPrevious() = send("previous")
                override fun onStop() = send("stop")
            })
            isActive = true
        }
        registerReceiver(noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.getStringExtra(EXTRA_COMMAND)?.let { send(it) }
        val track = current
        if (track == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        show(track)
        return START_NOT_STICKY
    }

    private fun show(track: Track) {
        val media = session ?: return
        media.setMetadata(MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, track.title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, track.artist).build())
        media.setPlaybackState(PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_STOP)
            .setState(if (track.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
                PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f).build())
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)         // no theme colours in a notification
            .setContentTitle(track.title)
            .setContentText(track.artist)
            .setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setOngoing(track.playing)
            .addAction(action("previous", android.R.drawable.ic_media_previous, "Previous"))
            .addAction(if (track.playing) action("pause", android.R.drawable.ic_media_pause, "Pause")
                else action("play", android.R.drawable.ic_media_play, "Play"))
            .addAction(action("next", android.R.drawable.ic_media_next, "Next"))
            .addAction(action("stop", android.R.drawable.ic_menu_close_clear_cancel, "Close"))
            .setStyle(Notification.MediaStyle().setMediaSession(media.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
        startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    }

    private fun action(command: String, icon: Int, label: String): Notification.Action {
        val intent = PendingIntent.getService(this, command.hashCode(),
            Intent(this, PlayerService::class.java).putExtra(EXTRA_COMMAND, command),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return Notification.Action.Builder(Icon.createWithResource(this, icon), label, intent).build()
    }

    private fun send(command: String) {
        control?.invoke(command)
        if (command == "stop") stop(this)          // also when the page cannot answer any more
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        stop(this)
    }

    override fun onDestroy() {
        unregisterReceiver(noisy)
        session?.release()
        session = null
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "playing"
        private const val NOTIFICATION = 40
        private const val EXTRA_COMMAND = "command"

        /** What is playing now, or null. */
        @Volatile var current: Track? = null
            private set

        /** Passes a button to the page; set by the window that shows the Hub. */
        @Volatile var control: ((String) -> Unit)? = null

        fun update(context: Context, track: Track) {
            // Nothing to keep alive for a player that never started.
            if (current == null && !track.playing) return
            current = track
            try {
                context.startForegroundService(Intent(context, PlayerService::class.java))
            } catch (e: IllegalStateException) {
                // Android does not let a service start from the background: the sound plays as long as it lets it.
            }
        }

        fun stop(context: Context) {
            current = null
            context.stopService(Intent(context, PlayerService::class.java))
        }
    }
}

/**
 * What plays, carried over to a page that is loaded anew: when the phone leaves home (or comes back) the Hub
 * is at another address, so the page is loaded again and its player goes on at the same track and second.
 */
class PlayerHandover {
    private var state: JSONObject? = null
    val waiting: Boolean get() = state != null

    /** The page's answer to [CAPTURE]; "null" (nothing plays) keeps what was taken before. */
    fun take(answer: String?) {
        if (answer == null || !answer.startsWith("{")) return
        state = try { JSONObject(answer) } catch (e: org.json.JSONException) { null }
    }

    /** A button of the notification pressed while the new page is not there yet. */
    fun command(name: String) {
        when (name) {
            "stop" -> state = null
            "play", "pause" -> state?.put("playing", name == "play")
        }
    }

    /** The script that makes the new page go on, once; null when there is nothing to carry over. */
    fun script(): String? = state?.let { "window.HubPlayer&&window.HubPlayer.restore($it)" }.also { state = null }

    companion object {
        const val CAPTURE = "window.HubPlayer?window.HubPlayer.state():null"
    }
}
