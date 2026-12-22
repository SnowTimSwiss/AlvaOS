package org.alvaos.app

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.provider.Settings
import android.text.InputType
import android.text.format.DateUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.alvaos.photos.AlbumProgress
import org.alvaos.photos.DeviceInfo
import org.alvaos.photos.HubClient
import org.alvaos.photos.HubException
import org.alvaos.photos.Me
import org.alvaos.photos.Paired
import org.alvaos.photos.PairLink
import org.alvaos.photos.SyncEngine
import org.alvaos.photos.Way
import org.alvaos.photos.firstWay
import org.alvaos.photos.albumProgress
import com.google.android.material.R as M

/**
 * The AlvaOS app. Signed out: connect with the QR code of the Hub (or a code, or name and
 * password). Signed in, one bar at the bottom: the Hub apps the person has (Files, Photos, …,
 * the Hub itself inside), the photo backup and the settings. The native screens look like the
 * Hub (Ui.kt), so it reads as one app.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var store: Store
    private lateinit var gallery: Gallery
    private lateinit var ui: Ui
    private lateinit var wizard: Wizard
    private var welcomed = false                       // the welcome screen was shown (once per start of the app)
    private lateinit var frame: FrameLayout
    private lateinit var nav: BottomNavigationView
    private lateinit var statusBar: View
    private var hub: HubPage? = null
    private var tab = TAB_HUB
    private lateinit var settings: SettingsScreen
    private var restorePlace = ""                      // the Hub page from before Android closed the app
    private var network: Network? = null
    private val onNetwork = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(now: Network) {
            runOnUiThread {
                if (network != null && network != now) hub?.networkChanged()
                network = now
            }
        }

        override fun onLost(gone: Network) {
            runOnUiThread { NasTrust.clear(); hub?.holdIfUnproven() }
        }
    }
    private val tabApps = mutableMapOf<Int, String>()   // tab → the Hub app it shows
    private var appsOpen: String? = null               // a Hub app opened from the Apps tab
    private var navKey = ""
    private var choosing = false                       // the album list is open in the Backup tab
    private var bars = WindowInsetsCompat.CONSUMED
    private var afterDelete: ((List<String>) -> Unit)? = null
    private var deleting: List<String> = emptyList()
    private var autoDeleted = false
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var backupProgress: Pair<Int, Int>? = null

    // The Backup tab, redrawn in parts while a backup runs.
    private var statusHost: LinearLayout? = null
    private var albumsHost: LinearLayout? = null
    private var albums: List<AlbumProgress>? = null
    private var albumsAt = 0L

    companion object {
        const val TAB_HUB = 1
        const val TAB_BACKUP = 2
        const val TAB_SETTINGS = 3
        const val TAB_APPS = 4
        const val TAB_FIRST_APP = 100
        /** From the calendar widget: "open" (the calendar, or one event of it) or "new". */
        const val EXTRA_CALENDAR = "calendar"
        const val EXTRA_EVENT = "event"
        const val EXTRA_DAY = "day"
    }

    private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (hasGalleryAccess()) {
            if (store.wizard == "backup") store.wizard = "albums" else choosing = true
        } else if (store.wizard == "backup") {
            Snack.show(frame, "Without access to your pictures there is nothing to back up.")
        }
        show()
    }
    private val deleteRequest = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { res ->
        if (res.resultCode == Activity.RESULT_OK) afterDelete?.invoke(deleting)
        afterDelete = null
        show()
    }
    private val fileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        fileCallback?.onReceiveValue(android.webkit.WebChromeClient.FileChooserParams.parseResult(res.resultCode, res.data))
        fileCallback = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        store = Store(this)
        gallery = Gallery(this)
        ui = Ui(this)
        wizard = Wizard(this, ui)
        settings = SettingsScreen(this, store, ui, gallery, settingsHost)
        savedInstanceState?.let {
            tab = it.getInt("tab", tab)
            it.getString("tab_app")?.let { app -> tabApps[tab] = app }
            appsOpen = it.getString("apps_open")
            settings.page = it.getString("settings").orEmpty()
            restorePlace = it.getString("place").orEmpty()
            welcomed = it.getBoolean("welcomed")
        }
        SyncWorker.channels(this)
        // For as long as the app lives, not only in front: a page in the background must hold still too.
        getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(onNetwork)

        frame = FrameLayout(this)
        statusBar = View(this)
        nav = BottomNavigationView(this).apply {
            labelVisibilityMode = BottomNavigationView.LABEL_VISIBILITY_LABELED
            // The Hub's own bar: the side colour, the selection in blue, the same line icons.
            setBackgroundColor(ui.color(M.attr.colorSurfaceContainer))
            itemActiveIndicatorColor = ColorStateList.valueOf(ui.color(M.attr.colorPrimaryContainer))
            val on = ui.color(M.attr.colorOnSurface)
            val off = ui.color(M.attr.colorOnSurfaceVariant)
            val tint = ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()), intArrayOf(on, off))
            itemIconTintList = tint
            itemTextColor = tint
            setOnItemSelectedListener { item ->
                if (item.itemId != TAB_SETTINGS) settings.leave()
                tab = item.itemId; choosing = false; appsOpen = null; show(); true
            }
            // Tapping the tab one is on goes back to its start.
            setOnItemReselectedListener {
                when {
                    tab == TAB_SETTINGS && settings.page.isNotEmpty() -> { settings.leave(); settings.page = ""; show() }
                    appsOpen != null || choosing -> { appsOpen = null; choosing = false; show() }
                    showsHub() -> hub?.home()
                }
            }
        }
        buildNav()
        val line = View(this).apply { setBackgroundColor(ui.color(M.attr.colorOutlineVariant)) }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(ui.color(M.attr.colorSurface))
            addView(statusBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0))
            addView(frame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ui.dp(1)))
            addView(nav, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        nav.tag = line
        // Android draws the app under the status bar and the gesture bar; keep the content clear of them.
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            bars = insets
            pad()
            insets
        }
        setContentView(root)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val page = hub
                val first = nav.menu.getItem(0).itemId
                when {
                    page != null && page.inFullscreen() -> page.exitFullscreen()
                    store.signedIn && store.wizard == "albums" -> { store.wizard = "backup"; show() }
                    // In a tool of the Hub: first close what is open over it, then back to Settings.
                    tab == TAB_SETTINGS && settings.showsTool && page != null -> page.backInTool { settings.back() }
                    tab == TAB_SETTINGS && settings.page.isNotEmpty() -> settings.back()
                    choosing -> { choosing = false; show() }
                    showsHub() && page != null && page.canGoBack() -> page.goBack()
                    appsOpen != null -> { appsOpen = null; show() }
                    tab != first && store.signedIn -> { tab = first; show() }
                    else -> finish()
                }
            }
        })

        // The backup's progress, live in the Backup tab.
        val work = WorkManager.getInstance(this)
        for (name in listOf(SyncWorker.NOW, SyncWorker.PERIODIC, SyncWorker.WATCH, SyncWorker.MORE)) {
            work.getWorkInfosForUniqueWorkLiveData(name).observe(this) { infos ->
                val running = infos.firstOrNull { it.state == WorkInfo.State.RUNNING }
                val next = running?.progress?.let { it.getInt("done", 0) to it.getInt("total", 0) } ?: SyncWorker.live
                if (next != backupProgress) {
                    backupProgress = next
                    if (tab == TAB_BACKUP && !choosing && store.signedIn) backupChanged()
                }
            }
        }
        show()
        if (savedInstanceState == null) handle(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("tab", tab)
        outState.putString("tab_app", tabApps[tab])
        outState.putString("apps_open", appsOpen)
        outState.putString("settings", settings.page)
        outState.putString("place", hub?.place() ?: restorePlace)
        outState.putBoolean("welcomed", welcomed)
    }

    override fun onStart() {
        super.onStart()
        // The network may have changed while the app slept.
        if (hub?.holdIfUnproven() == true) hub?.networkChanged()
    }

    override fun onDestroy() {
        runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(onNetwork) }
        super.onDestroy()
    }

    override fun onStop() {
        super.onStop()
        if (store.signedIn && !store.demo) CalendarWidget.refresh(this)     // what was just changed shows on the widget
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onResume() {
        super.onResume()
        if (!store.signedIn) return
        // Only the Backup tab is drawn again (its numbers moved on); Settings stays as it was, scrolled where it was.
        if (tab == TAB_BACKUP && !choosing && store.wizard.isEmpty()) show()
        if (store.demo) return                                    // no NAS to ask, nothing to back up
        if (store.backupOn) SyncWorker.schedule(this)         // the watchers survive an update of the app
        deleteWhatTheNasDeleted()
        // Which apps the person has now, or signed out on the NAS (Devices › Sign out, a new password)?
        lifecycleScope.launch {
            val answer: Any? = withContext(Dispatchers.IO) {
                try { store.pickServer(); LinkService.register(store, store.hub()); store.learnProof(); store.hub().me() }
                catch (e: HubException) { if (e.signedOut) "out" else null }
                catch (e: Exception) { null }
            }
            when {
                answer == "out" -> confirmSignedOut()
                answer is Me -> {
                    store.remember(answer)
                    if (buildNav() && store.wizard.isEmpty()) show() else if (showsHub()) hub?.load()
                }
                showsHub() -> hub?.load()
            }
        }
    }

    private fun pad() {
        val i = bars.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        // With the keyboard open the content ends above it and the bar at the bottom makes room.
        val keyboard = bars.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val visible = if (hasBar && keyboard == 0) View.VISIBLE else View.GONE
        nav.visibility = visible
        (nav.tag as? View)?.visibility = visible
        (frame.parent as? View)?.setPadding(0, 0, 0, keyboard)
        // The bar's colour continues under the status bar.
        statusBar.layoutParams = (statusBar.layoutParams as LinearLayout.LayoutParams).apply { height = i.top }
        statusBar.setBackgroundColor(ui.color(
            if (store.signedIn) M.attr.colorSurfaceContainerHigh else M.attr.colorSurface))
        frame.setPadding(i.left, 0, i.right, if (hasBar || keyboard > 0) 0 else i.bottom)
    }

    private fun handle(intent: Intent?) {
        if (intent?.hasExtra(EXTRA_CALENDAR) == true) { openCalendar(intent); return }
        val link = intent?.data?.toString()?.let { PairLink.parse(it) } ?: return
        intent.data = null
        confirmConnect(link)
    }

    /** A link or QR code can come from anywhere, so the person sees which NAS it names before the phone trusts it. */
    private fun confirmConnect(link: PairLink) {
        val name = link.nas.ifEmpty { "a NAS" }
        val where = link.addresses.joinToString("\n").ifEmpty { "through AlvaOS Link" }
        val replaces = if (store.signedIn)
            "\n\nThis phone is connected to ${store.nasName.ifEmpty { "your NAS" }} now. Connecting replaces that." else ""
        MaterialAlertDialogBuilder(this)
            .setTitle("Connect to $name?")
            .setMessage("Only connect if you know this NAS.\n\n$where$replaces")
            .setPositiveButton("Connect") { _, _ -> connect(link) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    /** The calendar widget: the calendar, one of its events, or a new one. */
    private fun openCalendar(intent: Intent) {
        val what = intent.getStringExtra(EXTRA_CALENDAR)
        intent.removeExtra(EXTRA_CALENDAR)
        if (!store.signedIn || (!store.demo && store.wizard.isNotEmpty())) return
        if (store.hubApps.none { it.id == "calendar" }) return
        val direct = tabApps.entries.firstOrNull { it.value == "calendar" }?.key
        settings.leave()
        tab = direct ?: TAB_APPS
        choosing = false
        appsOpen = if (direct == null) "calendar" else null
        show()
        val day = intent.getStringExtra(EXTRA_DAY).orEmpty()
        val event = intent.getStringExtra(EXTRA_EVENT).orEmpty()
        if (what == "new") hub?.run(CalendarPage.create(day))
        else if (event.isNotEmpty()) hub?.run(CalendarPage.event(event, day))
    }

    // ── Which screen ─────────────────────────────────────────────────────

    private var hasBar = false

    private fun show(message: String = "") {
        frame.removeAllViews()
        statusHost = null
        albumsHost = null
        val signed = store.signedIn
        val setup = signed && !store.demo && store.wizard.isNotEmpty()
        hasBar = signed && !setup
        pad()
        if (!signed) {
            signIn(message)
            return
        }
        if (setup) {
            when (store.wizard) {
                "albums" -> wizardAlbums()
                "done" -> wizardDone()
                else -> wizardBackup()
            }
            return
        }
        // Only marks the tab: setting selectedItemId here would call this again and again.
        nav.menu.findItem(tab)?.isChecked = true
        when (tab) {
            TAB_BACKUP -> if (choosing) chooseAlbums() else backupTab()
            TAB_SETTINGS -> settings.show(frame)
            TAB_APPS -> appsOpen?.let { hubTab(it) } ?: appsTab()
            else -> hubTab(tabApps[tab])
        }
    }

    private fun showsHub() = tab == TAB_HUB || tab in tabApps || (tab == TAB_APPS && appsOpen != null)

    private fun iconFor(name: String) = when (name) {
        "folder" -> R.drawable.ic_tab_files
        "image" -> R.drawable.ic_tab_photos
        "calendar" -> R.drawable.ic_tab_calendar
        "contact" -> R.drawable.ic_tab_contacts
        "music" -> R.drawable.ic_tab_media
        "message-circle" -> R.drawable.ic_tab_chat
        else -> R.drawable.ic_tab_hub
    }

    /**
     * One bar at the bottom: the person's Hub apps (Files, Photos, …), Backup and
     * Settings. With more than three Hub apps, or App Store apps, the rest are
     * under Apps. Returns whether the bar changed.
     */
    private fun buildNav(): Boolean {
        val apps = store.hubApps
        val more = apps.size > 3 || store.storeApps.isNotEmpty()
        val direct = if (more) apps.take(2) else apps
        val key = direct.joinToString { it.id } + "|" + more
        if (key == navKey && nav.menu.size() > 0) return false
        navKey = key
        // The person may have put their apps in another order (the Hub's bar): stay with the app, not the place.
        val shown = tabApps[tab]
        tabApps.clear()
        nav.menu.clear()
        if (direct.isEmpty()) nav.menu.add(0, TAB_HUB, 0, "Hub").setIcon(R.drawable.ic_tab_hub)
        direct.forEachIndexed { i, a ->
            nav.menu.add(0, TAB_FIRST_APP + i, i, a.name).setIcon(iconFor(a.icon))
            tabApps[TAB_FIRST_APP + i] = a.id
        }
        if (more) nav.menu.add(0, TAB_APPS, 10, "Apps").setIcon(R.drawable.ic_tab_hub)
        nav.menu.add(0, TAB_BACKUP, 11, "Backup").setIcon(R.drawable.ic_tab_backup)
        nav.menu.add(0, TAB_SETTINGS, 12, "Settings").setIcon(R.drawable.ic_tab_settings)
        if (shown != null) {
            val now = tabApps.entries.firstOrNull { it.value == shown }?.key
            if (now != null) tab = now
            else if (more && apps.any { it.id == shown }) { tab = TAB_APPS; appsOpen = shown }
        }
        if (nav.menu.findItem(tab) == null) tab = nav.menu.getItem(0).itemId
        return true
    }

    /** The demo: the app with sample data, no NAS, nothing sent or kept. */
    private fun startDemo() {
        store.demo = true
        autoDeleted = false
        tab = TAB_HUB
        appsOpen = null
        navKey = ""
        buildNav()
        hub?.destroy(); hub = null
        show()
    }

    private fun demoBackupTab() {
        val page = ui.screen(frame, "Photo backup")
        val card = ui.card(page, 4)
        ui.badge(card, R.drawable.ic_tab_backup, 52)
        ui.title(card, "Back up your photos", 14)
        ui.body(card, "With your own NAS, the pictures and videos of the albums you choose go to it by themselves, also " +
            "when the app is closed, and show up in Photos. Deleting stays in sync both ways, through the NAS's trash.")
        ui.caption(card, "In the demo nothing is backed up and the app does not ask to see your pictures.", 12)
    }

    /**
     * One 401 can be a moment (the NAS restarting, a proxy in between). Ask again a little later and
     * only leave the NAS when it still says so; a failed or answered call keeps the phone signed in.
     */
    private fun confirmSignedOut() {
        lifecycleScope.launch {
            val still = withContext(Dispatchers.IO) {
                delay(3000)
                try { store.pickServer(); store.hub().me(); false }
                catch (e: HubException) { e.signedOut }
                catch (e: Exception) { false }
            }
            if (still) signedOut("This phone was signed out on the NAS. Connect it again.")
            else if (showsHub()) hub?.load()
        }
    }

    private fun signedOut(message: String) {
        store.signOut()
        SyncWorker.stop(this)
        hub?.destroy()
        hub = null
        tab = TAB_HUB
        appsOpen = null
        settings.page = ""
        CalendarWidget.signedOut(this)
        show(message)
    }

    // ── Connecting ───────────────────────────────────────────────────────

    private fun device(): DeviceInfo {
        val name = Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL
        val maker = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
        val model = if (Build.MODEL.startsWith(maker, true)) Build.MODEL else "$maker ${Build.MODEL}"
        return DeviceInfo(name.take(60), model.take(60), "android", HubPage.appVersion(this))
    }

    private enum class Mode { Welcome, Start, Password }

    private fun signIn(error: String = "", mode: Mode? = null) {
        frame.removeAllViews()
        val kind = mode ?: if (!welcomed && store.server.isEmpty() && error.isEmpty()) Mode.Welcome else Mode.Start
        val page = ui.page(frame)
        page.gravity = Gravity.CENTER_HORIZONTAL
        when (kind) {
            Mode.Welcome -> {
                wizard.halo(page)
                ui.headline(page, "Welcome to AlvaOS", 12).gravity = Gravity.CENTER
                ui.body(page, "Your NAS on this phone: files, photos, calendar and chat, at home and away. " +
                    "Private, end to end, no router settings.").gravity = Gravity.CENTER
                ui.space(page, 8)
                ui.feature(page, R.drawable.ic_tab_files, "Files and photos", "Everything on your NAS, at home and away.")
                ui.feature(page, R.drawable.ic_tab_backup, "Backup of this phone", "Your pictures go to the NAS by themselves.")
                ui.feature(page, R.drawable.ic_tab_calendar, "Calendar and chat", "Every app of your Hub, in one place.")
                ui.space(page, 12)
                ui.button(page, "Get started", top = 20) { welcomed = true; signIn(mode = Mode.Start) }
            }
            Mode.Start -> {
                wizard.steps(page, 0)
                wizard.bridge(page).set(Bridge.State.Idle)
                ui.headline(page, "Connect your phone", 8).gravity = Gravity.CENTER
                ui.body(page, "In the Hub of your NAS, open Devices › Connect a phone and scan the QR code.")
                    .gravity = Gravity.CENTER
                if (error.isNotEmpty()) ui.error(page, error)
                ui.space(page, 8)
                ui.button(page, "Scan the QR code", icon = R.drawable.ic_qr, top = 16) { scan() }
                ui.button(page, "Sign in with name and password", Ui.Kind.Outlined, top = 12) { signIn(mode = Mode.Password) }
                ui.button(page, "Try the demo", Ui.Kind.Text, top = 4) { startDemo() }
            }
            Mode.Password -> {
                wizard.steps(page, 0)
                ui.headline(page, "Sign in", 20).gravity = Gravity.CENTER
                if (error.isNotEmpty()) ui.error(page, error)
                val address = ui.field(page, "NAS address", store.server, InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI,
                    "As in the Hub, e.g. 192.168.1.20:8090")
                val name = ui.field(page, "Name", store.user)
                val password = ui.field(page, "Password", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
                val code = ui.field(page, "Two-step code", "", InputType.TYPE_CLASS_NUMBER, "Only if you use one")
                ui.button(page, "Sign in", top = 20) {
                    val server = normalise(address.text.toString())
                    val user = name.text.toString().trim().lowercase()
                    busy("Signing in…") {
                        val token = HubClient(server).signIn(user, password.text.toString(), code.text.toString().trim(), device())
                        store.proofKey = null
                        store.server = server; store.addresses = listOf(server); store.user = user; store.token = token
                        store.learnProofFrom(HubClient(server, token))
                        store.nasName = Uri.parse(server).host.orEmpty()
                        try { store.remember(store.hub().me()) } catch (e: Exception) { /* later */ }
                    }
                }
                ui.button(page, "Back", Ui.Kind.Text, top = 4) { signIn(mode = Mode.Start) }
            }
        }
        Motion.stagger(page)
    }

    private fun scan() {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).enableAutoZoom().build()
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener { code ->
                val link = PairLink.parse(code.rawValue.orEmpty())
                if (link == null) signIn("That is not the QR code of AlvaOS. Use the one in the Hub › Devices.")
                else confirmConnect(link)
            }
            .addOnFailureListener { e ->
                signIn("The scanner did not start (${e.message}). Sign in with name and password.", Mode.Password)
            }
    }

    /** The QR code (or typed code): find the address that answers, then trade the code for a session. */
    private fun connect(link: PairLink) {
        busy("Connecting to ${link.nas.ifEmpty { "your NAS" }}…") {
            // All the addresses of the QR code at once: one that does not answer costs no time.
            val server = firstWay(link.addresses.map { a -> Way(1) { a.takeIf { HubClient(it).probe() } } }, graceMs = 0)
            val paired: Paired
            val base: String
            if (server != null) {
                paired = HubClient(server).pair(link.code, device())
                base = server
            } else if (link.link.isNotEmpty()) {
                // Not at home: through AlvaOS Link, no address needed.
                paired = LinkService.pair(store, link.link, link.code, device())
                base = LinkService.proxyUrl(store) ?: throw HubException(LinkService.NOT_AVAILABLE)
            } else {
                throw HubException("The NAS cannot be reached at ${link.addresses.joinToString(" or ")}. " +
                    "Is the phone in the same network as the NAS (Wi-Fi)?")
            }
            store.linkRegistered = false
            store.proofKey = null           // another NAS may be another key
            if (link.link.isNotEmpty()) store.linkNas = link.link
            store.server = base
            store.addresses = link.addresses
            store.token = paired.token
            store.user = paired.user.ifEmpty { link.user }
            store.nasName = paired.nas_name.ifEmpty { link.nas }
            store.learnProofFrom(HubClient(base, paired.token))
            if (server != null) LinkService.register(store, store.hub())
            try { store.remember(store.hub().me()) } catch (e: Exception) { /* the tabs come on the next start */ }
        }
    }

    /** Shows phone and NAS connecting, does the work, and goes on with the setup, or says what went wrong. */
    private fun busy(label: String, work: suspend () -> Unit) {
        frame.removeAllViews()
        hasBar = false
        pad()
        val page = ui.page(frame)
        page.gravity = Gravity.CENTER_HORIZONTAL
        wizard.steps(page, 0)
        ui.space(page, 40)
        val bridge = wizard.bridge(page, 0)
        bridge.set(Bridge.State.Busy)
        ui.title(page, label, 24).gravity = Gravity.CENTER
        lifecycleScope.launch {
            val problem = withContext(Dispatchers.IO) {
                try { work(); "" } catch (e: Exception) { e.message ?: "That did not work." }
            }
            if (problem.isNotEmpty()) {
                bridge.set(Bridge.State.Fail)
                delay(if (Motion.on()) 500L else 0L)
                signIn(problem)
                return@launch
            }
            bridge.set(Bridge.State.Done)
            delay(if (Motion.on()) 800L else 0L)
            autoDeleted = false
            tab = TAB_HUB
            appsOpen = null
            navKey = ""
            store.wizard = "backup"
            buildNav()
            hub?.destroy(); hub = null
            show()
        }
    }

    private fun normalise(raw: String): String {
        var s = raw.trim().trimEnd('/')
        if (!s.startsWith("http://") && !s.startsWith("https://")) {
            s = "http://$s"
            if (!Regex(":\\d+$").containsMatchIn(s)) s += ":8090"
        }
        return s
    }

    // ── The Hub tabs ─────────────────────────────────────────────────────

    private fun hubPage(): HubPage = hub ?: HubPage(this, store, ui,
        pickFiles = { intent, callback ->
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            try { fileChooser.launch(intent) } catch (e: Exception) { fileCallback = null; callback.onReceiveValue(null) }
        },
        unreachable = { hub?.load(force = true) },
        openBackup = {
            val backup = nav.menu.findItem(TAB_BACKUP)
            if (backup != null) nav.selectedItemId = backup.itemId
        },
        signedOut = { confirmSignedOut() },
        toolClosed = { if (tab == TAB_SETTINGS && settings.showsTool) settings.back() },
        crashed = {
            restorePlace = hub?.place().orEmpty()
            hub?.destroy()
            hub = null
            if (showsHub() || settings.showsTool) show()
        }).also { hub = it; it.restore = restorePlace; restorePlace = "" }

    private fun hubTab(appId: String?) {
        val page = hubPage()
        (page.view.parent as? ViewGroup)?.removeView(page.view)
        frame.addView(page.view)
        if (appId != null) page.open(appId) else page.load()
    }

    // ── The Apps tab (more Hub apps, and the App Store apps) ─────────────

    private fun appsTab() {
        val page = ui.screen(frame, "Apps")
        ui.caption(page, "Everything on ${store.nasName.ifEmpty { "your NAS" }} for you.", 0)
        val inHub = store.hubApps.filter { it.id !in tabApps.values }
        if (inHub.isNotEmpty()) {
            val group = ui.group(page, 14)
            for (a in inHub) ui.item(group, iconFor(a.icon), a.name, "In the Hub") { appsOpen = a.id; show() }
        }
        val host = Uri.parse(store.server).host.orEmpty()
        if (store.storeApps.isNotEmpty()) {
            ui.section(page, "From the App Store")
            val group = ui.group(page)
            for (t in store.storeApps) {
                ui.item(group, R.drawable.ic_tab_hub, t.name, "Opens in the browser") {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("http://$host:${t.port}${t.path.ifEmpty { "/" }}")))
                }
            }
        }
        if (inHub.isEmpty() && store.storeApps.isEmpty()) ui.body(page, "No more apps.", 16)
    }

    // ── The setup after connecting ───────────────────────────────────────

    private fun finishSetup() {
        store.wizard = ""
        tab = TAB_HUB
        appsOpen = null
        navKey = ""
        buildNav()
        if (store.backupOn) SyncWorker.schedule(this)
        show()
    }

    /** Step 2: do you want the photo backup, and how. */
    private fun wizardBackup() {
        val page = ui.page(frame)
        page.gravity = Gravity.CENTER_HORIZONTAL
        wizard.steps(page, 1)
        wizard.burst(page, 72, rings = false)
        ui.headline(page, "Connected to ${store.nasName.ifEmpty { "your NAS" }}", 4).gravity = Gravity.CENTER
        ui.body(page, "What do you want this phone to do?").gravity = Gravity.CENTER
        ui.space(page, 8)
        var backup = true
        val how = mutableListOf<Wizard.Choice>()
        wizard.choice(page, R.drawable.ic_tab_backup, "Back up your photos",
            "The pictures and videos of the albums you choose go to your NAS by themselves, also when the app is closed.", true) { on ->
            backup = on
            how.forEach { it.enable(on) }
        }
        how += wizard.choice(page, R.drawable.ic_tab_settings, "Only on Wi-Fi", "Not on mobile data", store.wifiOnly) { store.wifiOnly = it }
        how += wizard.choice(page, R.drawable.ic_charge, "Only while charging", "Easier on the battery", store.chargingOnly) { store.chargingOnly = it }
        how += wizard.choice(page, R.drawable.ic_trash, "Deleting here deletes on the NAS too",
            "Into the NAS's trash, for 30 days", store.deleteOnNas) { store.deleteOnNas = it }
        ui.button(page, "Continue", top = 22) {
            if (!backup) { store.backupOn = false; store.wizard = "done"; show() }
            else if (hasGalleryAccess()) { store.wizard = "albums"; show() }
            else {
                val extra = mutableListOf(Manifest.permission.ACCESS_MEDIA_LOCATION)
                if (Build.VERSION.SDK_INT >= 33) extra += Manifest.permission.POST_NOTIFICATIONS
                askPermissions.launch((needed() + extra).toTypedArray())
            }
        }
        if (!hasGalleryAccess()) ui.caption(page, "The app asks to see your pictures and videos.", 8).gravity = Gravity.CENTER
        Motion.stagger(page)
    }

    /** Step 3: which albums. */
    private fun wizardAlbums() {
        val page = ui.page(frame)
        page.gravity = Gravity.CENTER_HORIZONTAL
        wizard.steps(page, 2)
        ui.space(page, 8)
        ui.headline(page, "Which albums?", 8).gravity = Gravity.CENTER
        ui.body(page, "Each one becomes an album in Photos on your NAS.").gravity = Gravity.CENTER
        val read = gallery.countsOrNull()
        val counts = read.orEmpty()
        val chosen = store.albums.ifEmpty { counts.keys.filter { it.equals("Camera", true) }.toSet() }.toMutableSet()
        if (read == null) {
            ui.body(page, "The pictures on this phone cannot be read. Allow AlvaOS to see photos and videos in the phone's settings.", 16).gravity = Gravity.CENTER
        } else if (counts.isEmpty()) {
            ui.body(page, "There are no pictures on this phone yet.", 16).gravity = Gravity.CENTER
        } else {
            counts.entries.sortedByDescending { it.value }.forEach { (album, count) ->
                wizard.choice(page, R.drawable.ic_tab_photos, album, "$count pictures and videos", album in chosen) { on ->
                    if (on) chosen += album else chosen -= album
                }
            }
        }
        ui.button(page, "Start the backup", top = 22) {
            if (chosen.isEmpty()) { Snack.show(frame, "Choose at least one album."); return@button }
            store.albums = chosen
            store.backupOn = true
            store.wizard = "done"
            albums = null
            SyncWorker.schedule(this)
            SyncWorker.now(this)
            if (Build.VERSION.SDK_INT >= 31 && !gallery.maySilentlyDelete() && !store.askedManageMedia) askManageMedia()
            else show()
        }
        ui.button(page, "Not now", Ui.Kind.Text, top = 4) { store.wizard = "done"; show() }
        Motion.stagger(page)
    }

    /** The last step: what is set up. */
    private fun wizardDone() {
        val page = ui.page(frame)
        page.gravity = Gravity.CENTER_HORIZONTAL
        ui.space(page, 40)
        wizard.burst(page, 140, rings = true)
        ui.headline(page, "All set", 4).gravity = Gravity.CENTER
        ui.body(page, "AlvaOS is ready. The Hub apps are in the bar at the bottom.").gravity = Gravity.CENTER
        ui.space(page, 8)
        val nas = store.nasName.ifEmpty { "your NAS" }
        wizard.done(page, "Connected to $nas as ${store.user}" + if (store.linkNas.isNotEmpty()) ", from anywhere" else "")
        if (store.backupOn) wizard.done(page, "Photo backup of ${store.albums.size} ${if (store.albums.size == 1) "album" else "albums"}")
        else wizard.done(page, "Photo backup is off. Turn it on any time under Backup.")
        ui.button(page, "Open AlvaOS", top = 24) { finishSetup() }
        Motion.stagger(page, from = 2)
    }

    // ── The Backup tab ───────────────────────────────────────────────────

    private fun hasGalleryAccess(): Boolean = needed().all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun needed(): List<String> =
        if (Build.VERSION.SDK_INT >= 33) listOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
        else listOf(Manifest.permission.READ_EXTERNAL_STORAGE)

    private fun setUpBackup() {
        if (hasGalleryAccess()) { choosing = true; show(); return }
        val extra = mutableListOf(Manifest.permission.ACCESS_MEDIA_LOCATION)
        if (Build.VERSION.SDK_INT >= 33) extra += Manifest.permission.POST_NOTIFICATIONS
        askPermissions.launch((needed() + extra).toTypedArray())
    }

    private fun backupTab() {
        if (store.demo) { demoBackupTab(); return }
        val page = ui.screen(frame, "Photo backup")
        if (!store.backupOn || store.albums.isEmpty()) {
            val card = ui.card(page, 4)
            ui.badge(card, R.drawable.ic_tab_backup, 52)
            ui.title(card, "Back up your photos", 14)
            ui.body(card, "The pictures and videos of the albums you choose go to ${store.nasName.ifEmpty { "your NAS" }} " +
                "by themselves, also when the app is closed. They show up in Photos, album by album. Deleting stays " +
                "in sync both ways, through the NAS's trash.")
            ui.button(card, "Set up backup", top = 16) { setUpBackup() }
            if (!hasGalleryAccess()) ui.caption(card, "The app asks to see your pictures and videos.", 8)
            return
        }

        val status = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        statusHost = status
        page.addView(status, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        renderStatus()

        // Deleted on the NAS
        val pending = store.pendingDeletes
        if (pending.isNotEmpty()) {
            val card = ui.card(page, 12, M.attr.colorTertiaryContainer)
            ui.title(card, "${pending.size} deleted on your NAS")
            if (gallery.maySilentlyDelete()) {
                ui.caption(card, "${if (pending.size == 1) "It goes" else "They go"} from this phone on their own.")
            } else {
                ui.caption(card, "They are in the NAS's trash. Delete them on this phone too?")
                ui.button(card, "Delete ${if (pending.size == 1) "it" else "them"} here too") {
                    delete(pending.toList()) { ids -> sync { SyncEngine(store.hub(), gallery, store).deletedHere(ids) } }
                }
                if (Build.VERSION.SDK_INT >= 31) {
                    ui.button(card, "Allow this without asking", Ui.Kind.Text, top = 2) { allowManageMedia() }
                }
            }
        }

        // The albums, with how far each one is
        val host = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        albumsHost = host
        page.addView(host, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        renderAlbums()
        loadAlbums()

        val actions = ui.row(page, 16)
        val now = ui.button(actions, "Back up now", icon = R.drawable.ic_refresh, top = 0) {
            SyncWorker.now(this); Snack.show(frame, "The backup starts.")
        }
        val free = ui.button(actions, "Free up space", Ui.Kind.Outlined, top = 0) { freeUp() }
        ui.weighted(now); ui.weighted(free, 10)
        ui.caption(page, "Free up space removes what is backed up and older than a month from this phone. It stays on the NAS.", 10)
        ui.button(page, "Change albums", Ui.Kind.Text, top = 6) { choosing = true; show() }
    }

    /** What the backup is doing now, in a card. */
    private fun renderStatus() {
        val host = statusHost ?: return
        host.removeAllViews()
        val running = backupProgress ?: SyncWorker.live
        val waiting = albums?.sumOf { maxOf(0, it.total - it.backedUp) } ?: 0
        val card = ui.card(host, 4)
        val head = ui.row(card, 0)
        val icon: Int
        val title: String
        val caption: String
        when {
            running != null -> {
                icon = R.drawable.ic_tab_backup
                title = if (running.second > 0) "Backing up ${running.first} of ${running.second}" else "Looking for new pictures…"
                caption = "to ${store.nasName.ifEmpty { "your NAS" }}"
            }
            store.lastMessage.startsWith("Waiting for the NAS") || store.lastMessage.contains("cannot be reached") -> {
                icon = R.drawable.ic_wifi_off
                title = "Waiting for the NAS"
                caption = store.lastMessage.substringAfter(": ", store.lastMessage)
            }
            store.lastSync == 0L -> {
                icon = R.drawable.ic_tab_backup
                title = "Not backed up yet"
                caption = waitingReason().ifEmpty { "The first backup starts in a moment." }
            }
            waiting > 0 -> {
                icon = R.drawable.ic_tab_backup
                title = "$waiting waiting"
                caption = waitingReason().ifEmpty { "They go to ${store.nasName.ifEmpty { "your NAS" }} by themselves." }
            }
            else -> {
                icon = R.drawable.ic_check
                title = "Everything is backed up"
                caption = "Last backup ${DateUtils.getRelativeTimeSpanString(store.lastSync)}"
            }
        }
        ui.badge(head, icon, 44)
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        head.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(14) })
        ui.title(texts, title)
        ui.caption(texts, caption, 2)
        if (running != null) ui.progress(card, running.first, running.second, 14, indeterminate = running.second == 0)
        else if (store.lastMessage.isNotEmpty() && store.lastSync != 0L && waiting == 0 && !store.lastMessage.startsWith("Everything"))
            ui.caption(card, store.lastMessage, 10)
    }

    /** Why a backup that is due is not running, if the phone knows. */
    private fun waitingReason(): String {
        val cm = getSystemService(ConnectivityManager::class.java)
        val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
        if (caps == null) return "Waiting for a connection."
        if (store.wifiOnly && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) return "Waiting for Wi-Fi."
        val battery = getSystemService(BatteryManager::class.java)
        if (store.chargingOnly && battery?.isCharging != true) return "Waiting for the charger."
        return ""
    }

    private fun renderAlbums() {
        val host = albumsHost ?: return
        host.removeAllViews()
        ui.section(host, "Albums")
        val group = ui.group(host)
        val known = store.known.values.groupingBy { it }.eachCount()
        val list = albums ?: store.albums.sorted().map { AlbumProgress(it, -1, known[it] ?: 0) }
        for (a in list) {
            val sub = when {
                a.total < 0 -> "${a.backedUp} backed up"
                a.total == 0 -> "Nothing in it"
                a.done -> "All ${a.total} backed up"
                else -> "${a.backedUp} of ${a.total} backed up"
            }
            val row = ui.item(group, R.drawable.ic_tab_photos, a.album, sub)
            if (a.total > 0 && !a.done) ui.progress(row.getChildAt(1) as LinearLayout, a.backedUp, a.total, 8)
        }
    }

    /** The real numbers from the gallery, off the main thread; at most every few seconds while a backup runs. */
    private fun loadAlbums() {
        if (albumsHost == null) return
        albumsAt = System.currentTimeMillis()
        val host = albumsHost
        lifecycleScope.launch {
            val list = withContext(Dispatchers.IO) { albumProgress(gallery.photos(store.albums), store.known, store.albums) }
            if (albumsHost === host && host != null) { albums = list; renderAlbums(); renderStatus() }
        }
    }

    /** The backup moved on: the status card at once, the albums every few seconds. */
    private fun backupChanged() {
        if (statusHost == null) { show(); return }
        renderStatus()
        if (System.currentTimeMillis() - albumsAt > 2500 || backupProgress == null) loadAlbums()
    }

    private fun chooseAlbums(into: FrameLayout = frame, done: () -> Unit = { choosing = false; show() }) {
        val page = ui.screen(into, "What to back up", back = done)
        ui.caption(page, "Choose the albums of this phone. Each one becomes an album in Photos on your NAS.", 0)
        val read = gallery.countsOrNull()
        val counts = read.orEmpty()
        val chosen = store.albums.ifEmpty { counts.keys.filter { it.equals("Camera", true) }.toSet() }.toMutableSet()
        if (read == null) {
            ui.body(page, "The pictures on this phone cannot be read. Allow AlvaOS to see photos and videos in the phone's settings.", 16)
        } else if (counts.isEmpty()) {
            ui.body(page, "There are no pictures on this phone yet.", 16)
        } else {
            val group = ui.group(page, 14)
            counts.entries.sortedByDescending { it.value }.forEach { (album, count) ->
                ui.checkItem(group, R.drawable.ic_tab_photos, album, "$count pictures and videos", album in chosen) { on ->
                    if (on) chosen += album else chosen -= album
                }
            }
        }
        ui.section(page, "How")
        val how = ui.group(page)
        ui.switchItem(how, R.drawable.ic_tab_backup, "Only on Wi-Fi", "Not on mobile data", store.wifiOnly) { store.wifiOnly = it }
        ui.switchItem(how, R.drawable.ic_charge, "Only while charging", "Easier on the battery", store.chargingOnly) { store.chargingOnly = it }
        ui.switchItem(how, R.drawable.ic_trash, "Deleting here deletes on the NAS too",
            "Into the NAS's trash, for 30 days", store.deleteOnNas) { store.deleteOnNas = it }
        ui.button(page, "Back up these albums", top = 22) {
            if (chosen.isEmpty()) { Snack.show(frame, "Choose at least one album."); return@button }
            store.albums = chosen
            store.backupOn = true
            albums = null
            SyncWorker.schedule(this)
            SyncWorker.now(this)
            done()
            if (Build.VERSION.SDK_INT >= 31 && !gallery.maySilentlyDelete() && !store.askedManageMedia) askManageMedia()
        }
    }

    /** Once: so that deleting stays in sync without a question each time. */
    private fun askManageMedia() {
        store.askedManageMedia = true
        MaterialAlertDialogBuilder(this)
            .setTitle("Keep deleting in sync")
            .setMessage("When you delete a picture on your NAS, the app deletes it on this phone too. Android asks you " +
                "each time, unless you allow AlvaOS to manage your media once. Then it just happens.")
            .setPositiveButton("Allow") { _, _ -> allowManageMedia() }
            .setNegativeButton("Not now", null)
            .setOnDismissListener { show() }
            .show()
    }

    private fun allowManageMedia() {
        startActivity(Intent(Settings.ACTION_REQUEST_MANAGE_MEDIA, Uri.parse("package:$packageName")))
    }

    /** What was deleted on the NAS goes here too, without a question when the person allowed that. */
    private fun deleteWhatTheNasDeleted() {
        val pending = store.pendingDeletes
        if (autoDeleted || pending.isEmpty() || !gallery.maySilentlyDelete()) return
        autoDeleted = true
        val ids = gallery.existing(pending).toList()
        val gone = pending - ids.toSet()
        if (gone.isNotEmpty()) sync { SyncEngine(store.hub(), gallery, store).deletedHere(gone) }
        if (ids.isNotEmpty()) delete(ids) { done -> sync { SyncEngine(store.hub(), gallery, store).deletedHere(done) } }
    }

    /** Pictures already on the NAS and older than a month go from the phone; they stay on the NAS. */
    private fun freeUp() {
        lifecycleScope.launch {
            val engine = SyncEngine(store.hub(), gallery, store)
            // Looking through the whole gallery takes a while on a full phone: not on the main thread.
            val ids = withContext(Dispatchers.IO) {
                val monthAgo = System.currentTimeMillis() - 30L * 24 * 3600 * 1000
                engine.backedUp(gallery.photos(store.albums)).filter { it.modified < monthAgo }.map { it.id }
            }
            freeUp(engine, ids)
        }
    }

    private fun freeUp(engine: SyncEngine, ids: List<String>) {
        if (ids.isEmpty()) {
            Snack.show(frame, "Nothing older than a month to free up.")
            return
        }
        delete(ids) { done ->
            engine.freedUp(done)
            store.lastMessage = "${done.size} removed from this phone, kept on the NAS."
        }
    }

    private fun delete(ids: List<String>, then: (List<String>) -> Unit) {
        deleting = ids
        afterDelete = then
        val request = MediaStore.createDeleteRequest(contentResolver, ids.map { gallery.uri(it) })
        deleteRequest.launch(IntentSenderRequest.Builder(request.intentSender).build())
    }

    private fun sync(work: () -> Unit) = lifecycleScope.launch(Dispatchers.IO) {
        try { work() } catch (e: Exception) { store.lastMessage = e.message ?: "" }
        withContext(Dispatchers.Main) { show() }
    }

    // ── The Settings tab ─────────────────────────────────────────────────

    private val settingsHost = object : SettingsScreen.Host {
        override fun redraw() = show()
        override fun showTool(room: FrameLayout, tool: String) {
            val page = hubPage()
            (page.view.parent as? ViewGroup)?.removeView(page.view)
            room.addView(page.view)
            page.openTool(tool)
        }
        override fun closeTool() { hub?.closeTool() }
        override fun refreshApps() {
            lifecycleScope.launch {
                val me = withContext(Dispatchers.IO) { runCatching { store.hub().me() }.getOrNull() } ?: return@launch
                store.remember(me)
                if (buildNav()) show()
            }
        }
        override fun chooseAlbums(room: FrameLayout, back: () -> Unit) = this@MainActivity.chooseAlbums(room, back)
        override fun hasGalleryAccess() = this@MainActivity.hasGalleryAccess()
        override fun openBackupTab() { nav.selectedItemId = TAB_BACKUP }
        override fun allowManageMedia() = this@MainActivity.allowManageMedia()
        override fun backupChanged() { if (store.backupOn) SyncWorker.schedule(this@MainActivity) }
        override fun stopBackup() { store.backupOn = false; SyncWorker.stop(this@MainActivity); show() }
        override fun checkConnection() {
            lifecycleScope.launch {
                val found = withContext(Dispatchers.IO) { store.connect() }
                if (tab != TAB_SETTINGS) return@launch
                show()
                Snack.show(frame, if (found) "Connected." else "${store.nasName.ifEmpty { "Your NAS" }} cannot be reached.")
            }
        }
        override fun signOut() {
            val client = store.hub()
            lifecycleScope.launch(Dispatchers.IO) { client.signOut() }
            signedOut("")
        }
        override fun exitDemo() = signedOut("")
    }
}
