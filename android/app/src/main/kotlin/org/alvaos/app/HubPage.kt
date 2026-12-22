package org.alvaos.app

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.android.material.progressindicator.LinearProgressIndicator
import org.alvaos.photos.hubAppOf
import org.json.JSONObject

/**
 * The Hub of the NAS inside the app: every Hub app the person may use (Files,
 * Photos, Calendar, Chat and the store apps), as on the computer, signed in
 * with the app's own session. Links to other places open in the browser.
 */
@SuppressLint("SetJavaScriptEnabled")
class HubPage(
    private val ctx: Context,
    private val store: Store,
    private val ui: Ui,
    private val pickFiles: (Intent, ValueCallback<Array<Uri>>) -> Unit,
    private val unreachable: () -> Unit,
    private val openBackup: () -> Unit = {},
    private val signedOut: () -> Unit = {},
    private val toolClosed: () -> Unit = {},
    private val crashed: () -> Unit = {},
) {
    val view = FrameLayout(ctx)
    private val web = WebView(ctx)
    private val bar = LinearProgressIndicator(ctx).apply { isIndeterminate = false; max = 100; visibility = View.GONE }
    private val offline = FrameLayout(ctx).apply { visibility = View.GONE }
    private var loadedFor = ""
    private var custom: View? = null                       // a video shown over the whole screen
    private var customCallback: WebChromeClient.CustomViewCallback? = null
    @Volatile private var pageUrl = ""                     // the top page, kept for the bridge (its calls come on another thread)

    /** The bridge answers only the NAS's own page (or the bundled demo), never a page that was linked from there. */
    private fun fromNas(): Boolean {
        val url = Uri.parse(pageUrl)
        if (store.demo) return pageUrl.startsWith("file:///android_asset/hub/")
        return url.host != null && url.host == Uri.parse(store.server).host
    }

    /** What the Hub page may ask of the app (only in this window, only the NAS's pages). */
    private inner class Bridge {
        /** The state of the photo backup, for the card on top of Photos. */
        @JavascriptInterface
        fun backup(): String {
            if (!fromNas()) return "{}"
            val live = SyncWorker.live
            val chosen = store.albums
            return JSONObject()
                .put("on", store.backupOn && chosen.isNotEmpty())
                .put("running", live != null)
                .put("done", live?.first ?: 0)
                .put("total", live?.second ?: 0)
                .put("count", store.known.count { it.value in chosen })
                .put("last", store.lastSync)
                .put("message", store.lastMessage)
                .toString()
        }

        /** The player plays or pauses: {title, artist, playing}. */
        @JavascriptInterface
        fun media(json: String) {
            if (!fromNas()) return
            val track = PlayerService.Track.parse(json) ?: return
            main.post { if (!destroyed) PlayerService.update(ctx.applicationContext, track) }
        }

        @JavascriptInterface
        fun mediaStop() { if (fromNas()) main.post { PlayerService.stop(ctx.applicationContext) } }

        @JavascriptInterface
        fun openBackup() { if (fromNas()) main.post { this@HubPage.openBackup() } }

        /** The Hub says this phone's session ended (signed out on the NAS): the app shows its connect screen. */
        @JavascriptInterface
        fun toolClosed() { if (fromNas()) main.post { this@HubPage.toolClosed() } }

        @JavascriptInterface
        fun signedOut() { if (fromNas()) main.post { this@HubPage.signedOut() } }
    }

    init {
        view.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        view.addView(bar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP))
        view.addView(offline, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        offline.setBackgroundColor(ui.color(com.google.android.material.R.attr.colorSurface))
        web.setBackgroundColor(ui.color(com.google.android.material.R.attr.colorSurface))   // no white flash in the dark
        web.addJavascriptInterface(Bridge(), "AlvaApp")
        // The buttons of the "Playing" notification go to the page's player.
        PlayerService.control = { command ->
            main.post {
                handover.command(command)
                if (!destroyed) web.evaluateJavascript("window.HubPlayer&&window.HubPlayer.command(${JSONObject.quote(command)})", null)
            }
        }

        // Keep the page alive while another app is in front, so coming back shows it at once.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // The Hub hides what belongs to the app here (its own Sign out).
            userAgentString = "$userAgentString AlvaOSApp/${appVersion(ctx)}"
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (store.demo) return url.scheme == "file"                // the demo stays in its own pages
                val nas = Uri.parse(store.server)
                if (url.host == nas.host) return false                   // the Hub and the NAS's apps
                ctx.startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                return true
            }
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                pageUrl = url
            }
            override fun onPageFinished(view: WebView, url: String) {
                if (failed || loadedFor.isEmpty()) return
                offline.visibility = View.GONE
                if (ready) return
                ready = true
                if (app.isNotEmpty() && app != shownApp) openInPage(app)
                handover.script()?.let { web.evaluateJavascript(it, null) }
                waiting.forEach { web.evaluateJavascript(it, null) }
                waiting.clear()
            }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                PlayerService.stop(ctx.applicationContext)
                main.post { crashed() }                       // Android ended the page to free memory: a new one
                return true
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    failed = true
                    loadedFor = ""                             // the next try loads again
                    showOffline()
                }
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                bar.visibility = if (newProgress < 100) View.VISIBLE else View.GONE
                bar.setProgressCompat(newProgress, true)
            }
            override fun onShowCustomView(v: View, callback: CustomViewCallback) {
                val activity = ctx as? Activity
                if (custom != null || activity == null) { callback.onCustomViewHidden(); return }
                custom = v
                customCallback = callback
                v.setBackgroundColor(Color.BLACK)
                (activity.window.decorView as ViewGroup).addView(v, ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                WindowCompat.getInsetsController(activity.window, v).apply {
                    systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    hide(WindowInsetsCompat.Type.systemBars())
                }
            }

            override fun onHideCustomView() = exitFullscreen()

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>,
                                           params: FileChooserParams): Boolean {
                pickFiles(params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE), callback)
                return true
            }
        }
        web.setDownloadListener { url, userAgent, disposition, mime, _ ->
            val name = URLUtil.guessFileName(url, disposition, mime)
            val request = DownloadManager.Request(Uri.parse(url))
                .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url).orEmpty())
                .addRequestHeader("User-Agent", userAgent)
                .setMimeType(mime)
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            ctx.getSystemService(DownloadManager::class.java).enqueue(request)
            Toast.makeText(ctx, "Downloading $name…", Toast.LENGTH_SHORT).show()
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var app = ""                    // the Hub app the person asked for
    private var shownApp = ""               // the one the page shows
    private var toolShown = false           // a tool was opened over it: open the app anew next time
    private var ready = false               // the page is there and takes scripts
    private var failed = false
    private var connecting = false
    private var loadedAddress = ""          // where the page came from
    private var destroyed = false
    private val handover = PlayerHandover()
    private val waiting = mutableListOf<String>()      // scripts for when the page is ready

    /** A page address to come back to (the folder or app from before Android closed the app). */
    var restore = ""

    /**
     * Shows one Hub app (files, photos, calendar, chat): switched inside the page when it is loaded, else the
     * page opens with it (#app=…). Going back to the app that is already shown keeps it as it was.
     */
    fun open(appId: String) {
        app = appId
        if (loadedFor == key() && ready) {
            if (shownApp != appId || toolShown) openInPage(appId)
        } else {
            load()
        }
    }

    /** The tab of the app that is shown, tapped again: back to its start. */
    fun home() {
        if (ready && app.isNotEmpty()) openInPage(app)
    }

    private fun openInPage(appId: String) {
        shownApp = appId
        toolShown = false
        web.evaluateJavascript("window.Hub && window.Hub.open(${JSONObject.quote(appId)})", null)
    }

    /** What the loaded page was loaded for: the demo, or an address and a session. */
    private fun key() = if (store.demo) "demo" else store.server + store.token

    /**
     * Opens the Hub, signed in with the app's session (again only if the address or session changed). First the
     * way to the NAS is found, so the page is never loaded from an address that does not answer.
     */
    fun load(force: Boolean = false) {
        if (!force && key() == loadedFor) return
        if (store.demo) {
            // The demo: the app's own copy of the Hub, which answers with sample data (frontend/files-app/demo.js).
            start("file:///android_asset/hub/index.html#demo" + if (app.isNotEmpty()) "&app=$app" else "")
            return
        }
        if (connecting) return
        connecting = true
        val fresh = loadedFor.isEmpty() || force
        if (fresh) showConnecting()
        Thread {
            val found = store.connect()
            main.post {
                connecting = false
                if (destroyed) return@post
                when {
                    !found -> if (fresh) showOffline()
                    force || key() != loadedFor -> loadNow()
                    else -> offline.visibility = View.GONE
                }
            }
        }.start()
    }

    /**
     * The page talks to a home address that has not proven itself on this network: it may talk to nobody
     * until it has (its requests would carry the session).
     */
    fun holdIfUnproven(): Boolean {
        if (store.demo || destroyed || loadedFor.isEmpty()) return false
        // By the form of the address alone: this runs on the main thread, where no name may be looked up.
        val unproven = store.proofKey != null && loadedAddress.startsWith("http://") &&
            !LinkService.isProxy(loadedAddress) && !store.proven(loadedAddress)
        if (unproven) web.settings.blockNetworkLoads = true
        return unproven
    }

    /** The phone changed networks: the other way to the NAS may be needed now. */
    fun networkChanged() {
        if (store.demo || destroyed) return
        if (loadedFor.isEmpty()) { load(); return }
        val held = holdIfUnproven()
        val before = loadedAddress
        Thread {
            val found = store.connect()
            // A public address is never proven and never needs to be.
            val free = held && !store.guards(before)
            main.post {
                if (destroyed) return@post
                when {
                    !held -> if (found) load()
                    free || (found && store.server == before) -> {
                        web.settings.blockNetworkLoads = false
                        if (found) load()
                    }
                    else -> {
                        // Leave the old page before it may use the network again.
                        restore = place()
                        // The page stays without network until it is gone; asking it what plays needs none.
                        keepPlayer {
                            if (!handover.waiting) PlayerService.stop(ctx.applicationContext)
                            web.loadUrl("about:blank")
                            loadedFor = ""
                            ready = false
                            web.settings.blockNetworkLoads = false
                            if (found) load() else showOffline()
                        }
                    }
                }
            }
        }.start()
    }

    /** Before the page goes away: remembers what its player plays, then goes on with [then]. */
    private fun keepPlayer(then: () -> Unit) {
        if (PlayerService.current == null || !ready) { then(); return }
        var done = false
        val goOn = { answer: String? ->
            if (!done && !destroyed) {
                done = true
                handover.take(answer)
                then()
            }
        }
        web.evaluateJavascript(PlayerHandover.CAPTURE) { goOn(it) }
        main.postDelayed({ goOn(null) }, 1500)           // a page that does not answer must not hold up
    }

    private fun start(url: String) {
        // A new page: the old one's player is gone, unless the new one is to go on with it.
        if (!handover.waiting) PlayerService.stop(ctx.applicationContext)
        loadedFor = key()
        loadedAddress = store.server
        ready = false
        failed = false
        shownApp = app
        web.loadUrl(url)
    }

    private fun loadNow() = keepPlayer { loadPage() }

    private fun loadPage() {
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        // Only for the address that just answered (and, at home, proved to be the NAS).
        cookies.setCookie(store.server, "${org.alvaos.photos.HubClient.COOKIE}=${store.token}; Path=/")
        cookies.flush()
        offline.visibility = View.GONE
        if (restore.isEmpty() && ready) restore = place()        // the other way to the NAS: the same folder or app
        val back = restore.takeIf { it.isNotEmpty() && (app.isEmpty() || hubAppOf(it) == app) }
        restore = ""
        start(store.server.trimEnd('/') + "/" + (back ?: if (app.isNotEmpty()) "#app=$app" else ""))
        // Away from home, the apps that open in the Hub's window get their ports on this phone (through Link).
        Thread {
            try {
                val ports = store.hub().me().hub.store.map { it.embed_port }.filter { it > 0 }.toSet()
                LinkService.syncApps(store, ports)
            } catch (e: Exception) { /* the Hub is not reachable now: the windows of apps wait */ }
        }.start()
    }

    /** The part of the page's address after "#", to come back to later. */
    fun place(): String = web.url?.let { if ('#' in it) "#" + it.substringAfter('#') else "" }.orEmpty()

    private fun showConnecting() {
        offline.removeAllViews()
        offline.visibility = View.VISIBLE
        val box = ui.page(offline)
        box.gravity = Gravity.CENTER_HORIZONTAL
        ui.space(box, 120)
        ui.logo(box, 56)
        ui.body(box, "Connecting to ${store.nasName.ifEmpty { "your NAS" }}…", 16).gravity = Gravity.CENTER
        ui.progress(box, 0, 1, 16, indeterminate = true)
    }

    private fun showOffline() {
        // Waiting for a way to the NAS: the notification shows pause until the new page plays again.
        if (handover.waiting) PlayerService.current?.let { PlayerService.update(ctx.applicationContext, it.copy(playing = false)) }
        offline.removeAllViews()
        offline.visibility = View.VISIBLE
        val box = ui.page(offline)
        box.gravity = Gravity.CENTER_HORIZONTAL
        ui.space(box, 60)
        ui.badge(box, R.drawable.ic_wifi_off, 64)
        ui.headline(box, "${store.nasName.ifEmpty { "Your NAS" }} cannot be reached", 16).gravity = Gravity.CENTER
        ui.body(box, "Is the phone online? At home it uses ${store.addresses.firstOrNull() ?: store.server}; " +
            if (store.linkNas.isNotEmpty() && LinkService.available) "away it goes through AlvaOS Link, which may take a moment."
            else "away it needs AlvaOS Link: turn it on in the NAS settings (AlvaOS Link) and scan a new QR code.").gravity = Gravity.CENTER
        if (store.proofKey != null) {
            ui.caption(box, "Was the NAS set up anew? Then sign out under Settings and connect again.", 12).gravity = Gravity.CENTER
        }
        ui.button(box, "Try again", top = 20) { unreachable() }
    }

    /** Back inside the page: closes its window or goes up a folder, but never back into another app. */
    fun canGoBack(): Boolean {
        val history = web.copyBackForwardList()
        val at = history.currentIndex
        if (at <= 0 || !web.canGoBack()) return false
        return hubAppOf(history.getItemAtIndex(at - 1).url) == hubAppOf(history.getItemAtIndex(at).url)
    }

    fun goBack() = web.goBack()

    /** Back while a tool is shown: closes the window on top of it, else [leave]. */
    fun backInTool(leave: () -> Unit) {
        if (!ready) { leave(); return }
        web.evaluateJavascript("(function(){var d=document.getElementById('dialog');return !!d&&!d.hidden})()") { open ->
            if (open == "true" && web.canGoBack()) web.goBack() else leave()
        }
    }

    fun inFullscreen() = custom != null

    /** Back from a video shown over the whole screen. */
    fun exitFullscreen() {
        val v = custom ?: return
        val activity = ctx as? Activity
        (v.parent as? ViewGroup)?.removeView(v)
        custom = null
        customCallback?.onCustomViewHidden()
        customCallback = null
        if (activity != null) {
            WindowCompat.getInsetsController(activity.window, activity.window.decorView).show(WindowInsetsCompat.Type.systemBars())
        }
    }

    /**
     * One of the Hub's tools in the Files app: "trash", "links" or "devices". When its window closes, the app
     * is told (the trash is not a window: it stays until the person goes back).
     */
    fun openTool(tool: String) {
        app = "files"
        // The windows of Devices and Links open over Files; the trash brings Files up itself.
        if (ready && shownApp != "files" && tool != "trash") openInPage("files")
        run(toolScript(tool))
        toolShown = true
    }

    /** Closes whatever the page has open over its app. */
    fun closeTool() {
        if (ready) web.evaluateJavascript(
            "(function(){var d=document.getElementById('dialog');if(d&&!d.hidden){d.hidden=true;d.innerHTML=''}})()", null)
    }

    /** Runs a script in the Hub's page, at once or when it is loaded. */
    fun run(script: String) {
        if (ready && loadedFor == key()) web.evaluateJavascript(script, null)
        else { waiting += script; load() }
    }

    fun destroy() {
        destroyed = true
        PlayerService.control = null
        PlayerService.stop(ctx.applicationContext)
        CookieManager.getInstance().removeAllCookies(null)
        (view.parent as? ViewGroup)?.removeView(view)
        web.destroy()
    }

    companion object {
        /** Opens a tool of the Hub and tells the app when its window closes. */
        fun toolScript(tool: String): String {
            val name = JSONObject.quote(tool)
            return "(function(){var d=document.getElementById('dialog');window.Hub&&window.Hub.tool($name);" +
                "if($name!=='trash'&&d&&window.AlvaApp){new MutationObserver(function(_,o){if(d.hidden){o.disconnect();" +
                "window.AlvaApp.toolClosed&&window.AlvaApp.toolClosed()}}).observe(d,{attributes:true})}})()"
        }

        fun appVersion(ctx: Context): String = try {
            ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: ""
        } catch (e: Exception) {
            ""
        }
    }
}
