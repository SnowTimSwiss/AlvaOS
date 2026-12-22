package org.alvaos.photos

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.temporal.ChronoUnit

/**
 * The next days of the calendar, for the home screen widget: the answer of /api/calendar turned into
 * lines. Repeating events are repeated here the same way the Hub's page does it (frontend/files-app/calendar.js).
 * Times are the NAS's local times, shown as they are.
 */
@Serializable
data class CalendarAnswer(val places: List<CalendarPlace> = emptyList())

@Serializable
data class CalendarPlace(
    val id: String = "", val calendars: List<CalendarInfo> = emptyList(),
    val events: List<CalendarEvent> = emptyList(), val tasks: List<CalendarTask> = emptyList(),
)

@Serializable
data class CalendarInfo(val id: String = "", val color: String = "")

@Serializable
data class CalendarEvent(
    val id: String = "", val calendar: String = "", val title: String = "", val start: String = "",
    val end: String = "", val all_day: Boolean = false, val color: String = "", val location: String = "",
    val repeat: String = "", val until: String = "", val born: Int? = null,
)

@Serializable
data class CalendarTask(
    val id: String = "", val title: String = "", val date: String = "", val time: String = "", val done: Boolean = false,
)

/** One line of the agenda: something on one day. [time] is what stands under the title. */
data class AgendaEntry(
    val day: LocalDate, val from: LocalTime?, val title: String, val time: String, val color: String,
    /** The event (empty for a task), to open it. */
    val eventId: String,
)

object Agenda {
    private const val DEFAULT_COLOR = "#039be5"
    private const val TASK_COLOR = "#1a73e8"
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

    fun parse(text: String): CalendarAnswer = json.decodeFromString(text)

    /** What is coming from [now] on, over [days] days, in order; a day's whole-day things come first. */
    fun upcoming(data: CalendarAnswer, now: LocalDateTime, days: Int = 14, limit: Int = 100): List<AgendaEntry> {
        val today = now.toLocalDate()
        val last = today.plusDays(days - 1L)
        val out = mutableListOf<AgendaEntry>()
        for (place in data.places) {
            for (event in place.events) {
                val color = event.color.ifEmpty {
                    (place.calendars.firstOrNull { it.id == event.calendar } ?: place.calendars.firstOrNull())?.color
                        ?.ifEmpty { null } ?: DEFAULT_COLOR
                }
                for ((start, end) in occurrences(event, today.atStartOfDay(), last.plusDays(1).atStartOfDay())) {
                    if (!event.all_day && end <= now) continue          // already over
                    val firstDay = start.toLocalDate()
                    val lastDay = if (end.toLocalTime() == LocalTime.MIDNIGHT && end > start) end.toLocalDate().minusDays(1)
                    else end.toLocalDate()
                    var day = maxOf(firstDay, today)
                    while (day <= minOf(lastDay, last)) {
                        val from = if (event.all_day || day != firstDay) null else start.toLocalTime()
                        val time = when {
                            event.all_day -> "All day"
                            firstDay == lastDay -> "${clock(start)} – ${clock(end)}"
                            day == firstDay -> "From ${clock(start)}"
                            day == lastDay && end.toLocalTime() != LocalTime.MIDNIGHT -> "Until ${clock(end)}"
                            else -> "All day"
                        }
                        var title = event.title.ifEmpty { "(No title)" }
                        if (event.born != null) title += " (${firstDay.year - event.born})"
                        val place2 = if (event.location.isEmpty()) time else "$time · ${event.location}"
                        out += AgendaEntry(day, from, title, place2, color, event.id)
                        day = day.plusDays(1)
                    }
                }
            }
            for (task in place.tasks) {
                if (task.done) continue
                val day = date(task.date) ?: continue
                if (day < today || day > last) continue
                val from = runCatching { LocalTime.parse(task.time) }.getOrNull()
                out += AgendaEntry(day, from, task.title, if (from == null) "Task" else "Task · ${task.time}", TASK_COLOR, "")
            }
        }
        return out.sortedWith(compareBy({ it.day }, { it.from ?: LocalTime.MIN }, { it.title })).take(limit)
    }

    private fun clock(at: LocalDateTime) = "%02d:%02d".format(at.hour, at.minute)

    private fun date(text: String): LocalDate? = runCatching { LocalDate.parse(text) }.getOrNull()

    private fun moment(text: String): LocalDateTime? =
        if (text.length == 10) date(text)?.atStartOfDay() else runCatching { LocalDateTime.parse(text) }.getOrNull()

    /** The times an event happens that touch [from, to). The end of a whole day is the next midnight. */
    fun occurrences(event: CalendarEvent, from: LocalDateTime, to: LocalDateTime): List<Pair<LocalDateTime, LocalDateTime>> {
        val start = moment(event.start) ?: return emptyList()
        var end = moment(event.end) ?: return emptyList()
        if (event.all_day) end = end.plusDays(1)
        val length = ChronoUnit.MINUTES.between(start, end)
        val until = date(event.until)?.plusDays(1)?.atStartOfDay()
        val out = mutableListOf<Pair<LocalDateTime, LocalDateTime>>()
        /** Takes one occurrence; false when the ones after it are past the end too. */
        fun push(at: LocalDateTime): Boolean {
            if ((until != null && at >= until) || at >= to) return false
            val stop = at.plusMinutes(length)
            if (stop > from) out += at to stop
            return true
        }
        val spanDays = (length + 24 * 60 - 1) / (24 * 60)
        when (event.repeat) {
            "daily", "weekly" -> {
                val step = if (event.repeat == "daily") 1L else 7L
                var k = maxOf(0L, Math.floorDiv(ChronoUnit.DAYS.between(start.toLocalDate(), from.toLocalDate()) - spanDays, step) - 1)
                var n = 0
                while (n++ < 1000 && push(start.plusDays(k * step))) k++
            }
            "weekdays" -> {
                var day = maxOf(start.toLocalDate(), from.toLocalDate().minusDays(spanDays + 1))
                var n = 0
                while (n++ < 1000) {
                    if (day.dayOfWeek != DayOfWeek.SATURDAY && day.dayOfWeek != DayOfWeek.SUNDAY &&
                        !push(day.atTime(start.toLocalTime()))) break
                    day = day.plusDays(1)
                }
            }
            "monthly", "yearly" -> {
                val months = if (event.repeat == "monthly") 1L else 12L
                var k = maxOf(0L, Math.floorDiv(ChronoUnit.MONTHS.between(start.toLocalDate().withDayOfMonth(1),
                    from.toLocalDate().withDayOfMonth(1)), months) - 2)
                var n = 0
                while (n++ < 400) {
                    val month = start.toLocalDate().withDayOfMonth(1).plusMonths(k++ * months)
                    if (start.dayOfMonth > month.lengthOfMonth()) continue       // no 31 February
                    if (!push(month.withDayOfMonth(start.dayOfMonth).atTime(start.toLocalTime()))) break
                }
            }
            else -> push(start)
        }
        return out
    }
}
