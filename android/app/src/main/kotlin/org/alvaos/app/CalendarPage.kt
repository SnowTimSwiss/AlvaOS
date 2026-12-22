package org.alvaos.app

import org.json.JSONObject

/**
 * What the app asks of the Hub's calendar page for the widget: `create(day)` ("" is today) and `openEvent(id, day)`
 * in window.HubApps.calendar. A NAS from before has neither: then the app presses the page's own "Create" button,
 * and an event just opens the calendar.
 */
object CalendarPage {
    private const val API = "var c=window.HubApps&&window.HubApps.calendar;"

    fun create(day: String): String = "(function(){$API" +
        "if(c&&c.create){c.create(${JSONObject.quote(day)});return}" +
        // Wait until the calendars are listed: before that there is nothing to save into.
        "var w=function(n){var b=document.getElementById('cal-create');" +
        "if(b&&!b.disabled&&document.querySelector('#cal-lists input'))b.click();" +
        "else if(n<60)setTimeout(function(){w(n+1)},150)};w(0)})()"

    fun event(id: String, day: String): String = "(function(){$API" +
        "if(c&&c.openEvent)c.openEvent(${JSONObject.quote(id)},${JSONObject.quote(day)})})()"
}
