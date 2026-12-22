package org.alvaos.photos

import java.time.LocalDate
import java.time.LocalDateTime
import kotlin.test.Test
import kotlin.test.assertEquals

class AgendaTest {
    private val now = LocalDateTime.parse("2026-12-22T10:00")           // a Tuesday

    private fun agenda(events: String, tasks: String = "", days: Int = 14) = Agenda.upcoming(
        Agenda.parse("""{"places":[{"id":"own","calendars":[{"id":"main","name":"Tim","color":"#33b679"}],
            "events":[$events],"tasks":[$tasks]}],"has_own":true,"today":"2026-12-22"}"""), now, days)

    private fun event(start: String, end: String, more: String = "") =
        """{"id":"e","calendar":"main","title":"E","start":"$start","end":"$end","color":"",
            "all_day":${start.length == 10},"location":"","repeat":"","until":""$more}"""

    private fun days(list: List<AgendaEntry>) = list.map { it.day.dayOfMonth }

    @Test
    fun whatIsOverIsGoneAndWhatRunsStays() {
        val list = agenda(event("2026-12-22T08:00", "2026-12-22T09:00") + "," + event("2026-12-22T09:30", "2026-12-22T11:00"))
        assertEquals(listOf("09:30 – 11:00"), list.map { it.time })
        assertEquals("#33b679", list[0].color)
    }

    @Test
    fun aLongerThingShowsOnEachOfItsDays() {
        assertEquals(listOf(22, 23, 24), days(agenda(event("2026-12-20", "2026-12-24"))))
        val night = agenda(event("2026-12-23T22:00", "2026-12-25T06:00"))
        assertEquals(listOf("From 22:00", "All day", "Until 06:00"), night.map { it.time })
    }

    @Test
    fun repeats() {
        assertEquals(listOf(22, 29, 5), days(agenda(event("2026-01-06T12:00", "2026-01-06T13:00", ""","repeat":"weekly""""), days = 15)))
        assertEquals(listOf(22, 23, 24, 25, 28), days(agenda(event("2026-12-01T12:00", "2026-12-01T13:00", ""","repeat":"weekdays""""), days = 7)))
        assertEquals(listOf(22, 23), days(agenda(event("2026-12-01T12:00", "2026-12-01T13:00", ""","repeat":"daily","until":"2026-12-23""""))))
        // No 31st in November or February: skipped, as in the Hub.
        val monthly = Agenda.occurrences(CalendarEvent(start = "2026-10-31", end = "2026-10-31", all_day = true, repeat = "monthly"),
            LocalDateTime.parse("2026-11-01T00:00"), LocalDateTime.parse("2027-04-01T00:00"))
        assertEquals(listOf("2026-12-31", "2027-01-31", "2027-03-31"), monthly.map { it.first.toLocalDate().toString() })
        val leap = Agenda.occurrences(CalendarEvent(start = "2024-02-29", end = "2024-02-29", all_day = true, repeat = "yearly"),
            LocalDateTime.parse("2026-01-01T00:00"), LocalDateTime.parse("2029-01-01T00:00"))
        assertEquals(listOf("2028-02-29"), leap.map { it.first.toLocalDate().toString() })
    }

    @Test
    fun birthdaysAndTasks() {
        val list = agenda(event("1990-12-24", "1990-12-24", ""","repeat":"yearly","born":1990"""),
            """{"id":"t","title":"Buy","date":"2026-12-22","time":"","done":false},
               {"id":"u","title":"Done","date":"2026-12-23","time":"","done":true}""")
        assertEquals(listOf("Buy", "E (36)"), list.map { it.title })
        assertEquals(LocalDate.parse("2026-12-24"), list[1].day)
    }

    @Test
    fun brokenDatesAreLeftOut() {
        assertEquals(emptyList(), agenda(event("soon", "later")))
    }
}
