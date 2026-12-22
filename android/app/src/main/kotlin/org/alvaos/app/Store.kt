package org.alvaos.app

import android.content.Context
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.Uri
import android.os.SystemClock
import org.alvaos.photos.HubApp
import org.alvaos.photos.HubClient
import org.alvaos.photos.Me
import org.alvaos.photos.NasProof
import org.alvaos.photos.ProofKey
import org.alvaos.photos.StoreTile
import org.alvaos.photos.SyncState
import org.alvaos.photos.Way
import org.alvaos.photos.firstWay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject

/** The addresses that proved to be the NAS, per network and only for a while. Gone with the process. */
object NasTrust {
    private const val FRESH_MS = 10 * 60_000L
    private val seen = java.util.concurrent.ConcurrentHashMap<String, Long>()

    private fun key(address: String, proof: ProofKey?, network: Long) = "$network ${proof?.id} $address"
    fun add(address: String, proof: ProofKey, network: Long) { seen[key(address, proof, network)] = SystemClock.elapsedRealtime() }
    fun has(address: String, proof: ProofKey?, network: Long, anyAge: Boolean = false): Boolean =
        seen[key(address, proof, network)]?.let { anyAge || SystemClock.elapsedRealtime() - it < FRESH_MS } == true
    fun clear() = seen.clear()
}

/** Everything the app remembers, in its private preferences. */
class Store(context: Context) : SyncState {
    private val appContext = context.applicationContext
    private val prefs: SharedPreferences = context.getSharedPreferences("alvaos", Context.MODE_PRIVATE)

    /** The address that worked last; see `addresses` for all of them. */
    var server: String
        get() = prefs.getString("server", "").orEmpty()
        set(v) = prefs.edit().putString("server", v).apply()
    /** Every address of the NAS from the QR code (at home); away it is Link. */
    var addresses: List<String>
        get() = JSONArray(prefs.getString("addresses", "[]")).let { a -> List(a.length()) { a.getString(it) } }
            .ifEmpty { listOfNotNull(server.ifEmpty { null }) }
        set(v) = prefs.edit().putString("addresses", JSONArray(v).toString()).apply()
    /** The NAS's AlvaOS Link address (64 hex digits): how to reach it from away. */
    var linkNas: String
        get() = prefs.getString("link_nas", "").orEmpty()
        set(v) = prefs.edit().putString("link_nas", v).apply()
    /** This phone's Link secret key (hex); the NAS knows the phone by it. */
    var linkKey: String
        get() = prefs.getString("link_key", "").orEmpty()
        set(v) = prefs.edit().putString("link_key", v).apply()
    /** Whether the NAS knows this phone's Link key. */
    var linkRegistered: Boolean
        get() = prefs.getBoolean("link_registered", false)
        set(v) = prefs.edit().putBoolean("link_registered", v).apply()
    /** The local port of the Link door, kept so the Hub's cookies stay valid. */
    var linkPort: Int
        get() = prefs.getInt("link_port", 0)
        set(v) = prefs.edit().putInt("link_port", v).apply()
    /** The demo: the whole app with sample data and no NAS (what Google Play's review and curious people open). */
    var demo: Boolean
        get() = prefs.getBoolean("demo", false)
        set(v) { prefs.edit().putBoolean("demo", v).apply(); AlvaDocuments.rootsChanged(appContext) }
    var nasName: String
        get() = if (demo) "Demo NAS" else prefs.getString("nas_name", "").orEmpty()
        set(v) = prefs.edit().putString("nas_name", v).apply()
    /** The Hub apps of the person (the app's tabs), as the NAS said last. */
    var hubApps: List<HubApp>
        get() = if (demo) DEMO_APPS else JSONArray(prefs.getString("hub_apps", "[]")).let { a ->
            List(a.length()) { a.getJSONObject(it) }.map { HubApp(it.optString("id"), it.optString("name"), it.optString("icon")) }
        }
        set(v) = prefs.edit().putString("hub_apps", JSONArray(v.map {
            JSONObject().put("id", it.id).put("name", it.name).put("icon", it.icon)
        }).toString()).apply()
    /** The App Store apps with a tile in the Hub (they open in the browser). */
    var storeApps: List<StoreTile>
        get() = if (demo) emptyList() else JSONArray(prefs.getString("store_apps", "[]")).let { a ->
            List(a.length()) { a.getJSONObject(it) }.map { StoreTile(it.optString("id"), it.optString("name"), it.optInt("port"), it.optString("path", "/")) }
        }
        set(v) = prefs.edit().putString("store_apps", JSONArray(v.map {
            JSONObject().put("id", it.id).put("name", it.name).put("port", it.port).put("path", it.path)
        }).toString()).apply()

    /** What /api/me said: the apps and the NAS's name. */
    fun remember(me: Me) {
        hubApps = me.hub.apps
        storeApps = me.hub.store
        if (me.nas_name.isNotEmpty()) nasName = me.nas_name
        if (me.user.isNotEmpty()) user = me.user
    }

    /** Whether the person set up the photo backup (it is optional). */
    var backupOn: Boolean
        get() = prefs.getBoolean("backup_on", albums.isNotEmpty())
        set(v) = prefs.edit().putBoolean("backup_on", v).apply()
    var user: String
        get() = if (demo) "demo" else prefs.getString("user", "").orEmpty()
        set(v) = prefs.edit().putString("user", v).apply()
    /** The Hub session (cookie), not the password. */
    var token: String
        get() = prefs.getString("token", "").orEmpty()
        set(v) { prefs.edit().putString("token", v).apply(); AlvaDocuments.rootsChanged(appContext) }
    var wifiOnly: Boolean
        get() = prefs.getBoolean("wifi_only", true)
        set(v) = prefs.edit().putBoolean("wifi_only", v).apply()
    /** Back up only while the phone charges (the default is: whenever the battery is not low). */
    var chargingOnly: Boolean
        get() = prefs.getBoolean("charging_only", false)
        set(v) = prefs.edit().putBoolean("charging_only", v).apply()
    var lastSync: Long
        get() = prefs.getLong("last_sync", 0)
        set(v) = prefs.edit().putLong("last_sync", v).apply()
    /** When the person was last told that the backup has not worked for days. */
    var lastWarned: Long
        get() = prefs.getLong("last_warned", 0)
        set(v) = prefs.edit().putLong("last_warned", v).apply()
    var lastMessage: String
        get() = prefs.getString("last_message", "").orEmpty()
        set(v) = prefs.edit().putString("last_message", v).apply()

    /** The "delete without asking" step was shown once (the person may have said not now). */
    var askedManageMedia: Boolean
        get() = prefs.getBoolean("asked_manage_media", false)
        set(v) = prefs.edit().putBoolean("asked_manage_media", v).apply()

    val signedIn: Boolean get() = demo || (server.isNotEmpty() && token.isNotEmpty())

    /** This phone's key to check that a plain http address at home is the NAS (core NasProof), or null. */
    var proofKey: ProofKey?
        get() = ProofKey(prefs.getString("proof_id", "").orEmpty(), prefs.getString("proof_key", "").orEmpty())
            .takeIf { it.id.isNotEmpty() && it.key.isNotEmpty() }
        set(v) = prefs.edit().putString("proof_id", v?.id.orEmpty()).putString("proof_key", v?.key.orEmpty()).apply()

    /** Whether the session may only go to [address] after it proved to be the NAS. Looks the name up. */
    fun guards(address: String): Boolean = proofKey != null && address.startsWith("http://") && !LinkService.isProxy(address) &&
        NasProof.atHome(Uri.parse(address).host.orEmpty())

    /** Proven on the network the phone is on now, however long ago (for the page that is already open). */
    fun proven(address: String): Boolean = NasTrust.has(address, proofKey, networkNow(), anyAge = true)

    private fun networkNow(): Long =
        appContext.getSystemService(ConnectivityManager::class.java)?.activeNetwork?.networkHandle ?: 0

    /** Asks [address] to prove itself (no cookie goes with the question). Not on the main thread. */
    private suspend fun prove(address: String, key: ProofKey): Boolean {
        val network = networkNow()
        // Through Link there is always another way, so a question passed on by someone else is refused.
        val good = NasProof.check(address, key, sameClient = linkNas.length == 64 && LinkService.available)
        if (good) NasTrust.add(address, key, network)
        return good
    }

    /** The Hub at [address] with the app's session, which only goes where it may. */
    fun hub(address: String = server): HubClient {
        val key = proofKey          // as it is now: signing out right after must not open the way
        val guarded = key != null && address.startsWith("http://") && !LinkService.isProxy(address)
        return HubClient(address, token, trusted = {
            !guarded || key == null || !NasProof.atHome(Uri.parse(address).host.orEmpty()) ||
                NasTrust.has(address, key, networkNow()) || runBlocking { prove(address, key) }
        })
    }

    /**
     * A phone that connected before the check existed gets its key, but only over a way that is already
     * proven: AlvaOS Link or HTTPS. Without either it gets one when it is connected again. Not on the main thread.
     */
    fun learnProof() {
        if (demo || !signedIn || proofKey != null) return
        val way = server.takeIf { LinkService.isProxy(it) || it.startsWith("https://") }
            ?: (if (linkNas.length == 64) LinkService.proxyUrl(this) else null) ?: return
        learnProofFrom(HubClient(way, token))
    }

    /** Only for a connection that is trusted: a new pairing, a sign-in, or see [learnProof]. */
    fun learnProofFrom(client: HubClient) {
        try { proofKey = client.proofKey() } catch (e: Exception) { /* an older NAS, or later */ }
    }

    /**
     * Finds the way that works now (at home the NAS's own address, away Link or the internet one), all
     * asked at once, and keeps it in `server`. False when none answers. Not on the main thread.
     */
    fun connect(): Boolean = runBlocking {
        val current = server
        val ways = (listOf(current) + addresses).filter { it.isNotEmpty() && !LinkService.isProxy(it) }.distinct()
            .map { address ->
                Way(if (address == current) 0 else 1) {
                    val key = proofKey
                    address.takeIf { if (key != null && guards(it)) prove(it, key) else HubClient(it).probe() }
                }
            }
            .toMutableList()
        if (linkNas.length == 64) ways += Way(2) { LinkService.probe(this@Store) }
        val found = firstWay(ways) ?: return@runBlocking false
        if (found != server) server = found
        true
    }

    /** The address to use now: the one [connect] found, else the last one. Not on the main thread. */
    fun pickServer(): String {
        connect()
        return server
    }

    override var phoneId: String
        get() = prefs.getString("phone_id", "").orEmpty()
        set(v) = prefs.edit().putString("phone_id", v).apply()
    override var albums: Set<String>
        get() = prefs.getStringSet("albums", emptySet())!!.toSet()
        set(v) = prefs.edit().putStringSet("albums", v).apply()
    override var known: Map<String, String>
        get() = JSONObject(prefs.getString("known", "{}")!!).let { o -> o.keys().asSequence().associateWith { o.getString(it) } }
        set(v) = prefs.edit().putString("known", JSONObject(v).toString()).apply()
    override var pendingDeletes: Set<String>
        get() = prefs.getStringSet("pending_deletes", emptySet())!!.toSet()
        set(v) = prefs.edit().putStringSet("pending_deletes", v).apply()
    override var keep: Set<String>
        get() = prefs.getStringSet("keep", emptySet())!!.toSet()
        set(v) = prefs.edit().putStringSet("keep", v).apply()
    override var deleteOnNas: Boolean
        get() = prefs.getBoolean("delete_on_nas", true)
        set(v) = prefs.edit().putBoolean("delete_on_nas", v).apply()

    /** The steps after connecting: "backup", "albums", "done", or "" (none: never started, or finished). */
    var wizard: String
        get() = prefs.getString("wizard", "").orEmpty()
        set(v) = prefs.edit().putString("wizard", v).apply()

    /** Signed out (here or on the NAS): the session goes, the rest stays for signing in again. */
    fun signOut() {
        prefs.edit().remove("token").remove("demo").remove("wizard")
            .remove("proof_id").remove("proof_key").apply()
        AlvaDocuments.rootsChanged(appContext)
    }

    companion object {
        /** The Hub apps in the demo (the same as a NAS with everything turned on). */
        val DEMO_APPS = listOf(
            HubApp("files", "Files", "folder"), HubApp("photos", "Photos", "image"), HubApp("calendar", "Calendar", "calendar"),
            HubApp("contacts", "Contacts", "contact"), HubApp("chat", "Chat", "message-circle"),
        )
    }
}
