package org.alvaos.photos

import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/** What went wrong, in a sentence for the person (the NAS writes them). */
class HubException(message: String, val status: Int = 0) : IOException(message) {
    /** The sign-in ended (password changed, signed out): sign in again. */
    val signedOut: Boolean get() = status == 401
}

@Serializable
data class Phone(val id: String, val name: String = "", val folder: String = "")

@Serializable
data class Upload(val id: String, val share: String, val path: String, val name: String)

@Serializable
data class Plan(
    val upload: List<Upload> = emptyList(),
    val delete_on_phone: List<String> = emptyList(),
    val trashed: Int = 0,
    val forgotten: Int = 0,
)

/** One picture or video on the phone, as the NAS sees it. */
@Serializable
data class PlanItem(val id: String, val album: String, val name: String, val size: Long, val modified: Long)

@Serializable
data class DoneItem(val id: String, val path: String, val name: String, val size: Long, val modified: Long)

/** What the app says about the phone; the Hub lists it under Devices. */
@Serializable
data class DeviceInfo(val name: String, val model: String = "", val platform: String = "android", val app_version: String = "")

/** An app of the Hub (Files, Photos, Calendar, Chat), as /api/me lists it. */
@Serializable
data class HubApp(val id: String, val name: String = "", val icon: String = "")

/** An app from the App Store with a tile in the Hub (Jellyfin, Immich, …): its own port. */
@Serializable
data class StoreTile(
    val id: String = "", val name: String = "", val port: Int = 0, val path: String = "/",
    /** Set when the Hub shows the app in its window: the port of the NAS's proxy for it (the app's port + 20000). */
    val embed_port: Int = 0,
)

@Serializable
data class HubInfo(val apps: List<HubApp> = emptyList(), val store: List<StoreTile> = emptyList())

/** One thing in a folder, as the NAS lists it. */
@Serializable
data class FileEntry(
    val name: String = "", val type: String = "file", val size_bytes: Long = 0, val modified_at: String = "",
) {
    val isFolder: Boolean get() = type == "folder"

    /** When it changed, in milliseconds since 1970 (0 if the NAS did not say). */
    val modified: Long get() = try { java.time.OffsetDateTime.parse(modified_at).toInstant().toEpochMilli() } catch (e: Exception) { 0L }
}

/** A shared folder the person may open: `access` is "write" or "read". */
@Serializable
data class ShareInfo(val name: String, val access: String = "read")

/** Who is signed in, on which NAS, with which apps. */
@Serializable
data class Me(
    val user: String = "", val nas_name: String = "", val hub: HubInfo = HubInfo(),
    val shares: List<ShareInfo> = emptyList(),
)

/** A session of the app's own, from a QR code or a password. */
@Serializable
data class Paired(val token: String, val user: String = "", val nas_name: String = "", val device: String = "")

/**
 * What the QR code in the Hub › Devices says:
 * `alvaos://pair?c=CODE&n=<NAS>&u=<person>&a=<address>&a=<address>`.
 * The addresses: the one the browser used, then the internet one if there is.
 */
data class PairLink(
    val code: String, val addresses: List<String>, val nas: String, val user: String,
    /** The NAS's AlvaOS Link address (64 hex characters): the way in when no address answers. */
    val link: String = "",
) {
    companion object {
        fun parse(text: String): PairLink? {
            val t = text.trim()
            if (!t.startsWith("alvaos://pair?")) return null
            val params = t.substringAfter('?').split('&').mapNotNull { part ->
                val key = part.substringBefore('=', "")
                if (key.isEmpty()) null
                else key to java.net.URLDecoder.decode(part.substringAfter('='), "UTF-8")
            }
            val code = params.firstOrNull { it.first == "c" }?.second.orEmpty()
            val addresses = params.filter { it.first == "a" }.map { it.second.trimEnd('/') }
                .filter { it.startsWith("http://") || it.startsWith("https://") }
            val link = params.firstOrNull { it.first == "l" }?.second.orEmpty().lowercase()
                .takeIf { Regex("[0-9a-f]{64}").matches(it) }.orEmpty()
            if (code.length < 8 || (addresses.isEmpty() && link.isEmpty())) return null
            return PairLink(code, addresses, params.firstOrNull { it.first == "n" }?.second.orEmpty(),
                params.firstOrNull { it.first == "u" }?.second.orEmpty(), link)
        }
    }
}

/** The calls of the Hub (backend/hub_photos_sync.py, files_server.py). */
interface HubApi {
    fun addPhone(name: String): Phone
    fun plan(phoneId: String, items: List<PlanItem>, deleted: Collection<String>, keep: Collection<String>): Plan
    fun upload(target: Upload, size: Long, modified: Long, open: (offset: Long) -> InputStream)
    fun done(phoneId: String, items: List<DoneItem>)
    fun deleted(phoneId: String, ids: Collection<String>)
}

/**
 * The Hub of a NAS: the same address and sign-in as in the browser (port 8090,
 * HTTPS 9443, or away through AlvaOS Link's local proxy). The session is the
 * `alvaos_files` cookie; every change carries `X-AlvaOS-Files: 1`.
 */
class HubClient(
    baseUrl: String,
    var token: String = "",
    private val http: OkHttpClient = defaultHttp(),
    /** Whether the session may go to this address now ([NasProof]); asked before every request that carries it. */
    private val trusted: () -> Boolean = { true },
) : HubApi {
    private val base = baseUrl.trimEnd('/')
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    companion object {
        const val COOKIE = "alvaos_files"
        const val PIECE = 16L * 1024 * 1024
        private val JSON_TYPE = "application/json".toMediaType()
        private val BYTES = "application/octet-stream".toMediaType()

        fun defaultHttp(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .writeTimeout(300, TimeUnit.SECONDS)
            .build()
    }

    private fun request(path: String): Request.Builder = Request.Builder().url(base + path)
        .header("X-AlvaOS-Files", "1")
        .apply {
            if (token.isNotEmpty()) {
                if (!trusted()) throw IOException("What answers at this address did not prove that it is your NAS.")
                header("Cookie", "$COOKIE=$token")
            }
        }

    private fun send(builder: Request.Builder): String = http.newCall(builder.build()).execute().use { res ->
        val body = res.body?.string().orEmpty()
        if (!res.isSuccessful) throw HubException(errorOf(body) ?: "The NAS answered ${res.code}.", res.code)
        body
    }

    private fun errorOf(body: String): String? = try {
        json.decodeFromString<Map<String, kotlinx.serialization.json.JsonElement>>(body)["error"]
            ?.toString()?.trim('"')
    } catch (e: Exception) {
        null
    }

    private inline fun <reified T> post(path: String, body: T): String =
        send(request(path).post(json.encodeToString(body).toRequestBody(JSON_TYPE)))

    @Serializable
    private data class LoginBody(val username: String, val password: String, val code: String, val device: DeviceInfo?)

    @Serializable
    private data class LoginAnswer(val token: String = "")

    /**
     * Signs in with the name and password of the shared folders; keeps and returns
     * the session. With `device` it is a session of the app's own (listed in the Hub).
     */
    fun signIn(user: String, password: String, code: String = "", device: DeviceInfo? = null): String {
        val res: Response = http.newCall(request("/api/login")
            .post(json.encodeToString(LoginBody(user, password, code, device))
                .toRequestBody(JSON_TYPE)).build()).execute()
        res.use {
            val body = it.body?.string().orEmpty()
            if (!it.isSuccessful) {
                if (body.contains("needs_code") && body.contains("true") && code.isEmpty()) {
                    throw HubException("Enter the two-step code too.", it.code)
                }
                throw HubException(errorOf(body) ?: "Signing in did not work (${it.code}).", it.code)
            }
            val own = try { json.decodeFromString<LoginAnswer>(body).token } catch (e: Exception) { "" }
            token = own.ifEmpty {
                it.headers("Set-Cookie").firstOrNull { c -> c.startsWith("$COOKIE=") }
                    ?.substringAfter("=")?.substringBefore(";")
                    ?: throw HubException("The NAS did not keep the sign-in.")
            }
            return token
        }
    }

    @Serializable
    private data class PairBody(val code: String, val device: DeviceInfo)

    /** Trades the code of a QR code (or typed) for a session of the app's own. */
    fun pair(code: String, device: DeviceInfo): Paired {
        val paired = json.decodeFromString<Paired>(post("/api/devices/pair", PairBody(code, device)))
        token = paired.token
        return paired
    }

    @Serializable
    private data class LinkKey(val key: String)

    /** Tells the NAS this phone's AlvaOS Link key, so the phone may come in from away (the session is the proof). */
    fun registerLink(key: String) {
        post("/api/devices/link", LinkKey(key))
    }

    /** This phone's key to check the NAS with; only ask over a connection that is already trusted. */
    fun proofKey(): ProofKey = json.decodeFromString(post("/api/devices/proof-key", emptyMap<String, String>()))

    /** Ends this phone's session on the NAS (it leaves the Hub's device list). */
    fun signOut() {
        try { post("/api/logout", emptyMap<String, String>()) } catch (e: IOException) { /* signed out here anyway */ }
    }

    /** Whether the Hub answers at this address, quickly (to pick home or away). */
    fun reachable(): Boolean = try {
        http.newBuilder().connectTimeout(4, TimeUnit.SECONDS).readTimeout(6, TimeUnit.SECONDS).build()
            .newCall(Request.Builder().url("$base/api/me").build()).execute().use { it.code == 200 || it.code == 401 }
    } catch (e: Exception) {
        false
    }

    /**
     * The same question as [reachable] for the race between the ways to the NAS: it can be cancelled, so the
     * loser stops at once.
     */
    suspend fun probe(connectMs: Long = 3_000, readMs: Long = 6_000): Boolean = suspendCancellableCoroutine { waiting ->
        val call = try {
            http.newBuilder().connectTimeout(connectMs, TimeUnit.MILLISECONDS).readTimeout(readMs, TimeUnit.MILLISECONDS)
                .build().newCall(Request.Builder().url("$base/api/me").build())
        } catch (e: IllegalArgumentException) {
            waiting.resume(false)
            return@suspendCancellableCoroutine
        }
        waiting.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { waiting.resume(false) }
            override fun onResponse(call: Call, response: Response) {
                response.use { waiting.resume(it.code == 200 || it.code == 401) }
            }
        })
    }

    /** The calendar as the Hub's page gets it (JSON); the home screen widget keeps it for offline. */
    fun calendar(): String = send(request("/api/calendar"))

    /** Who is signed in and which Hub apps they have; HubException(401) when signed out. */
    fun me(): Me = json.decodeFromString(send(request("/api/me")))

    /** Whether this session still works: false only when the NAS says signed out (401). */
    fun signedIn(): Boolean = http.newCall(request("/api/me").build()).execute().use { it.code != 401 }

    @Serializable
    private data class Entry(val name: String = "")

    @Serializable
    private data class Listing(val entries: List<Entry> = emptyList())

    /** The names in a folder of a shared folder ("" is its top). */
    fun names(share: String, path: String): Set<String> =
        json.decodeFromString<Listing>(send(request("/api/list?share=${enc(share)}&path=${enc(path)}")))
            .entries.map { it.name }.toSet()

    @Serializable
    private data class Mkdir(val share: String, val path: String, val name: String)

    /** Makes a folder in a folder, unless it is there already. */
    fun makeFolder(share: String, path: String, name: String) {
        if (name in names(share, path)) return
        post("/api/mkdir", Mkdir(share, path, name))
    }

    // ── Files: what the system's file app needs (a folder's content, a file, changes) ──

    @Serializable
    private data class Listed(val entries: List<FileEntry> = emptyList(), val access: String = "read")

    /** What is in a folder of a share ("" is its top): folders and files only. */
    fun list(share: String, path: String): List<FileEntry> =
        json.decodeFromString<Listed>(send(request("/api/list?share=${enc(share)}&path=${enc(path)}")))
            .entries.filter { it.type == "folder" || it.type == "file" }

    @Serializable
    private data class Linked(val url: String = "")

    /** The file, from [from] bytes on (0: all of it), into [to]. */
    fun download(share: String, path: String, to: java.io.File, from: Long = 0) {
        val url = json.decodeFromString<Linked>(post("/api/link", mapOf("share" to share, "path" to path))).url
        val call = request(url).apply { if (from > 0) header("Range", "bytes=$from-") }
        http.newCall(call.build()).execute().use { res ->
            if (!res.isSuccessful) throw HubException(errorOf(res.body?.string().orEmpty()) ?: "The NAS answered ${res.code}.", res.code)
            val body = res.body ?: throw HubException("The NAS sent nothing.")
            java.io.FileOutputStream(to, from > 0).use { out -> body.byteStream().copyTo(out, 64 * 1024) }
        }
    }

    @Serializable
    private data class Deleting(val share: String, val path: String, val names: List<String>)

    /** Into the NAS's trash (it can come back from there). */
    fun delete(share: String, path: String, name: String) {
        post("/api/delete", Deleting(share, path, listOf(name)))
    }

    @Serializable
    private data class Renaming(val share: String, val path: String, val old: String, val new: String)

    fun rename(share: String, path: String, old: String, new: String) {
        post("/api/rename", Renaming(share, path, old, new))
    }

    @Serializable
    private data class Moving(val share: String, val path: String, val names: List<String>, val to: String)

    /** Into another folder of the same share. */
    fun move(share: String, path: String, name: String, to: String) {
        post("/api/move", Moving(share, path, listOf(name), to))
    }

    @Serializable
    private data class Added(val phone: Phone)

    override fun addPhone(name: String): Phone =
        json.decodeFromString<Added>(post("/api/photos/phones", mapOf("name" to name))).phone

    @Serializable
    private data class PlanBody(val items: List<PlanItem>, val deleted: List<String>, val keep: List<String>)

    override fun plan(phoneId: String, items: List<PlanItem>, deleted: Collection<String>, keep: Collection<String>): Plan =
        json.decodeFromString(post("/api/photos/phones/$phoneId/plan", PlanBody(items, deleted.toList(), keep.toList())))

    @Serializable
    private data class DoneBody(val items: List<DoneItem>)

    override fun done(phoneId: String, items: List<DoneItem>) {
        post("/api/photos/phones/$phoneId/done", DoneBody(items))
    }

    override fun deleted(phoneId: String, ids: Collection<String>) {
        post("/api/photos/phones/$phoneId/deleted", mapOf("ids" to ids.toList()))
    }

    private fun query(target: Upload, extra: String = ""): String =
        "share=${enc(target.share)}&path=${enc(target.path)}&name=${enc(target.name)}$extra"

    private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    @Serializable
    private data class Sized(val size: Long = 0)

    /**
     * The resumable upload of Files: pieces of 16 MB; when the connection drops,
     * the NAS says how much it has and it goes on from there. `open(offset)`
     * gives the file from that byte on.
     */
    override fun upload(target: Upload, size: Long, modified: Long, open: (offset: Long) -> InputStream) =
        upload(target, size, modified, false, open)

    /** [replace]: a file of that name is there, the new one takes its place (the old one goes to the NAS's trash). */
    fun upload(target: Upload, size: Long, modified: Long, replace: Boolean, open: (offset: Long) -> InputStream) {
        post("/api/upload/abort", mapOf("share" to target.share, "path" to target.path, "name" to target.name))
        var offset = 0L
        var first = true
        var tries = 0
        while (first || offset < size) {
            try {
                val length = minOf(PIECE, size - offset)
                val body = object : RequestBody() {
                    override fun contentType() = BYTES
                    override fun contentLength() = length
                    override fun writeTo(sink: BufferedSink) {
                        open(offset).use { input ->
                            val buffer = ByteArray(64 * 1024)
                            var left = length
                            while (left > 0) {
                                val n = input.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
                                if (n < 0) throw IOException("The file got shorter while it was uploaded.")
                                sink.write(buffer, 0, n)
                                left -= n
                            }
                        }
                    }
                }
                val answer = send(request("/api/upload/piece?" + query(target, "&offset=$offset")).post(body))
                offset = json.decodeFromString<Sized>(answer).size
                first = false
                tries = 0
            } catch (e: IOException) {
                if (e is HubException && e.status in 400..499) throw e
                tries += 1
                if (tries > 5) throw e
                Thread.sleep(minOf(30_000L, 1500L shl tries))
                offset = json.decodeFromString<Sized>(send(request("/api/upload/status?" + query(target)).get())).size
                first = false
            }
        }
        @Serializable
        data class Finish(val share: String, val path: String, val name: String, val size: Long, val modified: Long, val replace: Boolean)
        post("/api/upload/finish", Finish(target.share, target.path, target.name, size, modified, replace))
    }
}
