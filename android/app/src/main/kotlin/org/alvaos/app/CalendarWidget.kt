package org.alvaos.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.alvaos.photos.AgendaEntry
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * The calendar on the home screen: the next days as a list, a tap opens the calendar, the plus adds an event.
 * It draws from the kept answer of the NAS (CalendarData), which a worker renews about once an hour, when the
 * app is left, and when the widget is added. No background service, no exact alarms.
 */
class CalendarWidget : AppWidgetProvider() {
    override fun onEnabled(context: Context) = schedule(context)

    override fun onDisabled(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        draw(context, manager, ids)
        // The hourly work is always waiting while there is a widget; also after a restart of the phone.
        schedule(context)
        if (System.currentTimeMillis() - CalendarData(context).fetched > 5 * 60_000) refresh(context)
    }

    companion object {
        const val PERIODIC = "alvaos-calendar"
        private const val NOW = "alvaos-calendar-now"

        private fun ids(context: Context): IntArray = AppWidgetManager.getInstance(context)
            ?.getAppWidgetIds(ComponentName(context, CalendarWidget::class.java)) ?: IntArray(0)

        private fun schedule(context: Context) {
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<CalendarWorker>(1, TimeUnit.HOURS, 20, TimeUnit.MINUTES).build())
        }

        /** Asks the NAS again soon, if there is a widget at all. */
        fun refresh(context: Context) {
            if (ids(context).isEmpty()) return
            WorkManager.getInstance(context).enqueueUniqueWork(NOW, ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<CalendarWorker>().build())
        }

        fun signedOut(context: Context) {
            CalendarData(context).clear()
            redraw(context)
        }

        fun redraw(context: Context) {
            val ids = ids(context)
            if (ids.isEmpty()) return
            val manager = AppWidgetManager.getInstance(context)
            draw(context, manager, ids)
            @Suppress("DEPRECATION")
            manager.notifyAppWidgetViewDataChanged(ids, R.id.widget_list)
        }

        private fun open(context: Context, what: String, request: Int, flags: Int): PendingIntent =
            PendingIntent.getActivity(context, request, Intent(context, MainActivity::class.java)
                .putExtra(MainActivity.EXTRA_CALENDAR, what)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT or flags)

        /** The words for a widget with nothing to list. */
        fun emptyText(state: CalendarData.State): String = when (state) {
            CalendarData.State.SignedOut -> "Connect your NAS in AlvaOS to see your calendar."
            CalendarData.State.Ended -> "Signed out. Tap to open AlvaOS."
            CalendarData.State.Off -> "The calendar is not turned on for you."
            CalendarData.State.Waiting -> "Getting your calendar…"
            CalendarData.State.Ready -> "Nothing in the next two weeks."
        }

        fun views(context: Context): RemoteViews {
            val data = CalendarData(context)
            val state = data.state
            val v = RemoteViews(context.packageName, R.layout.widget_calendar)
            v.setTextViewText(R.id.widget_title, LocalDate.now().format(DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.ENGLISH)))
            val calendar = open(context, "open", 1, PendingIntent.FLAG_IMMUTABLE)
            v.setOnClickPendingIntent(R.id.widget_title, calendar)
            v.setOnClickPendingIntent(R.id.widget_empty, calendar)
            v.setOnClickPendingIntent(R.id.widget_add, open(context, "new", 2, PendingIntent.FLAG_IMMUTABLE))
            val usable = state == CalendarData.State.Ready || state == CalendarData.State.Waiting
            v.setViewVisibility(R.id.widget_add, if (usable) View.VISIBLE else View.GONE)
            v.setTextViewText(R.id.widget_empty, emptyText(state))
            v.setEmptyView(R.id.widget_list, R.id.widget_empty)
            @Suppress("DEPRECATION")
            v.setRemoteAdapter(R.id.widget_list, Intent(context, CalendarListService::class.java))
            // The rows fill in which event was tapped, so this one must be changeable.
            v.setPendingIntentTemplate(R.id.widget_list, open(context, "open", 3, PendingIntent.FLAG_MUTABLE))
            return v
        }

        private fun draw(context: Context, manager: AppWidgetManager, ids: IntArray) {
            for (id in ids) manager.updateAppWidget(id, views(context))
        }
    }
}

class CalendarWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        // Offline the kept calendar is drawn again, so that yesterday goes away all the same.
        val online = applicationContext.getSystemService(ConnectivityManager::class.java)?.activeNetwork != null
        if (online) runCatching { CalendarData(applicationContext).fetch() }
        CalendarWidget.redraw(applicationContext)
        Result.success()
    }
}

class CalendarListService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = CalendarRows(applicationContext)
}

/** The rows of the widget: each event, with the day above the first one of that day. */
class CalendarRows(private val context: Context) : RemoteViewsService.RemoteViewsFactory {
    private var entries: List<AgendaEntry> = emptyList()

    override fun onCreate() {}
    override fun onDestroy() {}
    override fun onDataSetChanged() { entries = CalendarData(context).entries() }
    override fun getCount() = entries.size
    override fun getViewTypeCount() = 1
    override fun getItemId(position: Int) = position.toLong()
    override fun hasStableIds() = false
    override fun getLoadingView(): RemoteViews? = null

    override fun getViewAt(position: Int): RemoteViews {
        val row = RemoteViews(context.packageName, R.layout.widget_calendar_item)
        val entry = entries.getOrNull(position) ?: return row
        val newDay = position == 0 || entries[position - 1].day != entry.day
        row.setViewVisibility(R.id.item_day, if (newDay) View.VISIBLE else View.GONE)
        row.setTextViewText(R.id.item_day, dayName(entry.day, LocalDate.now()))
        row.setTextViewText(R.id.item_title, entry.title)
        row.setTextViewText(R.id.item_time, entry.time)
        row.setInt(R.id.item_color, "setColorFilter", runCatching { Color.parseColor(entry.color) }.getOrDefault(Color.GRAY))
        row.setOnClickFillInIntent(R.id.item, Intent()
            .setData(Uri.parse("alvaos://calendar/$position"))
            .putExtra(MainActivity.EXTRA_EVENT, entry.eventId)
            .putExtra(MainActivity.EXTRA_DAY, entry.day.toString()))
        return row
    }

    companion object {
        fun dayName(day: LocalDate, today: LocalDate): String = when (day) {
            today -> "Today"
            today.plusDays(1) -> "Tomorrow"
            else -> day.format(DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH))
        }
    }
}
