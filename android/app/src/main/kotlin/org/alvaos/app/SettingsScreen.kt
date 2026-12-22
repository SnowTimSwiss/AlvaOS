package org.alvaos.app

import android.content.Context
import android.net.Uri
import android.os.Build
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import com.google.android.material.dialog.MaterialAlertDialogBuilder

/**
 * The Settings tab: a short first page with a few rows, and a screen of its own behind each row. Back goes
 * one screen back; after a change one stays where one is. Devices, Trash and Shared links are the Hub's own
 * windows, shown here under the app's top bar.
 */
class SettingsScreen(
    private val ctx: Context,
    private val store: Store,
    private val ui: Ui,
    private val gallery: Gallery,
    private val host: Host,
) {
    interface Host {
        /** Draws the current screen again. */
        fun redraw()
        /** The Hub's page in [room], showing one of its tools. */
        fun showTool(room: FrameLayout, tool: String)
        fun closeTool()
        /** The bar was arranged anew: ask the NAS and follow it. */
        fun refreshApps()
        fun chooseAlbums(room: FrameLayout, back: () -> Unit)
        fun hasGalleryAccess(): Boolean
        /** The Backup tab: where the backup is set up. */
        fun openBackupTab()
        fun allowManageMedia()
        fun backupChanged()
        fun stopBackup()
        fun checkConnection()
        fun signOut()
        fun exitDemo()
    }

    /** The screen that is open: "" the first one, else "backup", "albums", "connection" or a tool. */
    var page = ""

    private val tools = mapOf("devices" to "Devices", "trash" to "Trash", "links" to "Shared links",
        "customize" to "Customize the bar")

    val showsTool: Boolean get() = page in tools

    private fun go(to: String) {
        page = to
        host.redraw()
    }

    /** One screen back; false on the first screen. A tool's open window is for the caller to close first. */
    fun back(): Boolean {
        if (page.isEmpty()) return false
        if (showsTool) host.closeTool()
        if (page == "customize") host.refreshApps()
        go(if (page == "albums") "backup" else "")
        return true
    }

    /** Leaving the Settings tab: a tool's window closes and the tab starts over. */
    fun leave() {
        if (!showsTool) return
        host.closeTool()
        page = ""
    }

    fun show(frame: FrameLayout) {
        when (page) {
            "backup" -> backupPage(frame)
            "albums" -> host.chooseAlbums(frame) { go("backup") }
            "connection" -> connectionPage(frame)
            in tools.keys -> host.showTool(ui.hosted(frame, tools.getValue(page)) { back() }, page)
            else -> first(frame)
        }
    }

    private fun nas() = store.nasName.ifEmpty { "your NAS" }

    private fun first(frame: FrameLayout) {
        val screen = ui.screen(frame, "Settings")
        if (store.demo) {
            val card = ui.card(screen, 4)
            ui.badge(card, R.drawable.ic_tab_settings, 52)
            ui.title(card, "This is the demo", 14)
            ui.body(card, "Everything here is sample data, and nothing is sent or saved. Connect your own NAS to use the app for real.")
            ui.button(card, "Exit the demo", top = 16) { host.exitDemo() }
            toolRows(screen, listOf("devices", "trash"))
            version(screen)
            return
        }

        val account = ui.card(screen, 4)
        val who = ui.row(account, 0)
        ui.avatar(who, store.user)
        val texts = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        who.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(14) })
        ui.title(texts, store.user)
        ui.caption(texts, "on ${nas()}", 1)

        val main = ui.group(screen, 14)
        ui.item(main, R.drawable.ic_tab_backup, "Photo backup", backupSummary()) { go("backup") }
        ui.item(main, R.drawable.ic_link, "Connection", whereNow()) { go("connection") }
        ui.item(main, R.drawable.ic_tab_hub, "Customize the bar", "Which apps are at the bottom") { go("customize") }

        ui.section(screen, "On your NAS")
        toolRows(screen, listOf("devices", "trash", "links"))

        val phone = ui.group(screen, 22)
        ui.item(phone, R.drawable.ic_logout, "Sign out", "This phone leaves ${nas()}", danger = true) { askSignOut() }
        version(screen)
    }

    private fun toolRows(screen: LinearLayout, which: List<String>) {
        val group = ui.group(screen, if (store.demo) 14 else 6)
        for (tool in which) {
            val (icon, sub) = when (tool) {
                "devices" -> R.drawable.ic_phone to "Connected phones"
                "trash" -> R.drawable.ic_trash to "Deleted files, kept for 30 days"
                else -> R.drawable.ic_link to "Links to files and folders"
            }
            ui.item(group, icon, tools.getValue(tool), sub) { go(tool) }
        }
    }

    private fun version(screen: LinearLayout) {
        ui.caption(screen, "AlvaOS app ${HubPage.appVersion(ctx)}", 24).gravity = Gravity.CENTER
    }

    private fun backupSummary() = when {
        !store.backupOn || store.albums.isEmpty() -> "Off"
        else -> "On · ${store.albums.size} ${if (store.albums.size == 1) "album" else "albums"}" +
            if (store.wifiOnly) " · Wi-Fi only" else ""
    }

    private fun backupPage(frame: FrameLayout) {
        val screen = ui.screen(frame, "Photo backup", back = { back() })
        if (!store.backupOn || store.albums.isEmpty()) {
            ui.body(screen, "Photo backup is off.", 4)
            ui.button(screen, "Set up backup", top = 16) { page = ""; host.openBackupTab() }
            return
        }
        val when_ = ui.group(screen, 4)
        if (host.hasGalleryAccess()) {
            ui.item(when_, R.drawable.ic_tab_photos, "Albums", store.albums.sorted().joinToString(", ")) { go("albums") }
        }
        ui.switchItem(when_, R.drawable.ic_tab_backup, "Only on Wi-Fi", "Not on mobile data", store.wifiOnly) {
            store.wifiOnly = it
            host.backupChanged()
        }
        ui.switchItem(when_, R.drawable.ic_charge, "Only while charging", "Easier on the battery", store.chargingOnly) {
            store.chargingOnly = it
            host.backupChanged()
        }

        ui.section(screen, "Deleting")
        val deleting = ui.group(screen)
        ui.switchItem(deleting, R.drawable.ic_trash, "Delete on the NAS too",
            "Into the NAS's trash, for 30 days", store.deleteOnNas) { store.deleteOnNas = it }
        if (Build.VERSION.SDK_INT >= 31) {
            if (gallery.maySilentlyDelete()) {
                ui.item(deleting, R.drawable.ic_check, "Delete here without asking", "On")
            } else {
                ui.item(deleting, R.drawable.ic_check, "Delete here without asking", "Android asks each time") { host.allowManageMedia() }
            }
        }

        val stop = ui.group(screen, 22)
        ui.item(stop, R.drawable.ic_x, "Stop backing up", "The pictures on the NAS stay there") {
            MaterialAlertDialogBuilder(ctx)
                .setTitle("Stop backing up?")
                .setMessage("Pictures that are on the NAS stay there. You can set it up again at any time.")
                .setPositiveButton("Stop") { _, _ -> host.stopBackup() }
                .setNegativeButton("Cancel", null)
                .show()
        }
    }

    /** "At home" for an address in the home network, "Through AlvaOS Link" for the Link door, else "Over the internet". */
    private fun whereNow(): String {
        if (LinkService.isProxy(store.server)) return "Through AlvaOS Link"
        val host = Uri.parse(store.server).host.orEmpty()
        val home = Regex("^(192\\.168\\.|10\\.|172\\.(1[6-9]|2\\d|3[01])\\.|100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.)").containsMatchIn(host) ||
            host.endsWith(".local") || host == "localhost"
        return (if (home) "At home" else "Over the internet") + " · $host"
    }

    private fun connectionPage(frame: FrameLayout) {
        val screen = ui.screen(frame, "Connection", back = { back() })
        val now = ui.card(screen, 4)
        ui.title(now, whereNow())
        ui.caption(now, "How this phone reaches ${nas()} right now.", 4)

        val away = ui.card(screen, 12)
        ui.title(away, "Away from home")
        ui.caption(away, LinkService.describe(store), 4)

        val others = store.addresses.filter { it != store.server }
        if (others.isNotEmpty()) {
            ui.caption(screen, "Also tries ${others.joinToString(", ") { Uri.parse(it).host.orEmpty() }}", 12)
        }
        ui.button(screen, "Check again", Ui.Kind.Outlined, icon = R.drawable.ic_refresh, top = 16) { host.checkConnection() }
    }

    private fun askSignOut() {
        MaterialAlertDialogBuilder(ctx)
            .setTitle("Sign out?")
            .setMessage("This phone leaves ${nas()}: no Hub and no backup until you connect it again. " +
                "Pictures on the NAS stay there.")
            .setPositiveButton("Sign out") { _, _ -> host.signOut() }
            .setNegativeButton("Cancel", null)
            .show()
    }
}
