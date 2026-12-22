package org.alvaos.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.FrameLayout
import android.widget.ListView
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.LocalDate
import java.time.LocalDateTime

/** The calendar widget: what it shows signed out, offline and signed out on the NAS. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w400dp-h880dp-xxhdpi")
class WidgetTest {
    private val ctx: Context = ApplicationProvider.getApplicationContext()
    private val day = LocalDate.now().plusDays(1)
    private val answer = """{"places":[{"id":"own","calendars":[{"id":"main","color":"#039be5"}],"events":[
        {"id":"e1","calendar":"main","title":"Dentist","start":"${day}T09:00","end":"${day}T10:00","all_day":false,
         "color":"","location":"","repeat":"","until":""}],"tasks":[]}]}"""

    @Before
    fun clean() {
        ctx.getSharedPreferences("alvaos", Context.MODE_PRIVATE).edit().clear().commit()
        CalendarData(ctx).clear()
    }

    private fun signIn(who: String = "tim") = Store(ctx).apply {
        server = "http://nas.invalid.local:8090"; token = "t"; user = who; nasName = "cygnus"
    }

    private fun shownText(): String {
        val view = CalendarWidget.views(ctx).apply(ctx, FrameLayout(ctx))
        return view.findViewById<TextView>(R.id.widget_empty).text.toString()
    }

    @Test
    fun signedOutSaysSoAndKeepsNothing() {
        assertEquals(CalendarData.State.SignedOut, CalendarData(ctx).state)
        assertTrue(shownText(), shownText().startsWith("Connect your NAS"))
    }

    @Test
    fun theKeptCalendarIsShownOfflineAndOnlyToItsOwner() {
        signIn()
        assertEquals(CalendarData.State.Waiting, CalendarData(ctx).state)
        CalendarData(ctx).keep(answer)
        assertEquals(listOf("Dentist"), CalendarData(ctx).entries(LocalDateTime.now()).map { it.title })
        val rows = CalendarRows(ctx).apply { onDataSetChanged() }
        assertEquals(1, rows.count)
        val row = rows.getViewAt(0).apply(ctx, FrameLayout(ctx))
        assertEquals("Tomorrow", row.findViewById<TextView>(R.id.item_day).text.toString())
        assertEquals("09:00 – 10:00", row.findViewById<TextView>(R.id.item_time).text.toString())
        signIn("anna")
        assertEquals(emptyList<Any>(), CalendarData(ctx).entries())
    }

    /** A picture of the widget as a launcher would draw it, rows included (pictures only with -Pscreens). */
    private fun picture(name: String) {
        val scale = ctx.resources.displayMetrics.density
        val width = (320 * scale).toInt()
        val height = (300 * scale).toInt()
        val host = FrameLayout(ctx)
        val view = CalendarWidget.views(ctx).apply(ctx, host)
        val list = view.findViewById<ListView>(R.id.widget_list)
        val rows = CalendarRows(ctx).apply { onDataSetChanged() }
        list.adapter = object : BaseAdapter() {
            override fun getCount() = rows.count
            override fun getItem(position: Int) = position
            override fun getItemId(position: Int) = position.toLong()
            override fun getView(position: Int, convertView: View?, parent: ViewGroup) = rows.getViewAt(position).apply(ctx, parent)
        }
        view.findViewById<View>(R.id.widget_empty).visibility = if (rows.count == 0) View.VISIBLE else View.GONE
        host.addView(view, FrameLayout.LayoutParams(width, height))
        host.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        host.layout(0, 0, width, height)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        host.draw(Canvas(bitmap))
        bitmap.captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    private fun sample() {
        signIn()
        val later = day.plusDays(1)
        CalendarData(ctx).keep(answer.replace("\"tasks\":[]", "\"tasks\":[{\"id\":\"t\",\"title\":\"Water the plants\",\"date\":\"$day\"}]")
            .replace("\"events\":[", "\"events\":[{\"id\":\"h\",\"calendar\":\"main\",\"title\":\"Holidays\",\"start\":\"$later\"," +
                "\"end\":\"${later.plusDays(2)}\",\"all_day\":true,\"color\":\"#33b679\",\"location\":\"Flims\",\"repeat\":\"\",\"until\":\"\"},"))
    }

    @Test
    fun pictures() {
        sample()
        picture("8-widget")
        CalendarData(ctx).clear()
        Store(ctx).signOut()
        picture("8-widget-signed-out")
    }

    @Test
    @Config(qualifiers = "w400dp-h880dp-night-xxhdpi")
    fun picturesInTheDark() {
        sample()
        picture("8-widget-dark")
    }

    @Test
    fun signingOutEmptiesIt() {
        signIn()
        CalendarData(ctx).keep(answer)
        Store(ctx).signOut()
        CalendarWidget.signedOut(ctx)
        assertEquals(CalendarData.State.SignedOut, CalendarData(ctx).state)
        signIn()
        assertEquals(CalendarData.State.Waiting, CalendarData(ctx).state)
    }
}
