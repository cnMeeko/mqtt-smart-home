package cn.meeko.smarthome

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.TimeZone
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/* ================= 应用内 OTA：GitHub Releases + 多代理测速 ================= */

object Ota {
    private const val REPO = "cnMeeko/mqtt-smart-home"

    // 多个可选下载代理；测速后选择响应最快的一个，直连也参与测速。
    private val PROXY_PREFIXES = listOf(
        "https://ghfast.top/",
        "https://gh-proxy.com/",
        "https://ghproxy.net/",
        "https://ghproxy.cc/"
    )

    data class Info(val version: String, val tag: String, val url: String, val notes: String, val size: Long)

    fun currentVersion(): String = BuildConfig.VERSION_NAME

    suspend fun check(): Info? = checkGithub()

    private suspend fun checkGithub(): Info? = withContext(Dispatchers.IO) {
        val conn = URL("https://api.github.com/repos/$REPO/releases/latest").openConnection() as HttpURLConnection
        conn.setRequestProperty("User-Agent", "PhoneCarControl-Android")
        conn.setRequestProperty("Accept", "application/vnd.github+json")
        conn.connectTimeout = 12000
        conn.readTimeout = 15000
        val code = conn.responseCode
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
            ?.bufferedReader()?.use { it.readText() } ?: ""
        if (code !in 200..299) throw Exception("检查更新失败（$code）")
        val o = JSONObject(text)
        val tag = o.optString("tag_name", "")
        val assets = o.optJSONArray("assets") ?: return@withContext null
        var apkUrl = ""
        var size = 0L
        for (i in 0 until assets.length()) {
            val a = assets.getJSONObject(i)
            val name = a.optString("name", "")
            if (name.endsWith(".apk")) {
                apkUrl = a.optString("browser_download_url", "")
                size = a.optLong("size", 0L)
                break
            }
        }
        val ver = tag.removePrefix("v").removePrefix("apk-")
        Info(ver, tag, apkUrl, o.optString("body", ""), size)
    }

    suspend fun download(ctx: Context, info: Info, onProgress: (Int) -> Unit): File = withContext(Dispatchers.IO) {
        cachedApk(ctx, info.version)?.let { return@withContext it }
        if (info.url.isEmpty()) throw Exception("这个版本没有上传 APK")

        val downloadUrl = if (likelyDomestic()) chooseFastestUrl(info.url) else info.url
        val dir = File(ctx.filesDir, "updates").apply { mkdirs() }
        val tmp = File(dir, "PhoneCarControl-${info.version}.tmp")
        val out = File(dir, "PhoneCarControl-${info.version}.apk")

        val conn = URL(downloadUrl).openConnection() as HttpURLConnection
        conn.setRequestProperty("User-Agent", "PhoneCarControl-Android")
        conn.instanceFollowRedirects = true
        conn.connectTimeout = 20000
        conn.readTimeout = 30000
        conn.connect()
        if (conn.responseCode !in 200..299) throw Exception("下载失败（${conn.responseCode}）")
        val total = conn.contentLengthLong.let { if (it > 0) it else info.size }
        conn.inputStream.use { input ->
            FileOutputStream(tmp).use { fos ->
                val buf = ByteArray(8192)
                var got = 0L
                var last = 0
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    fos.write(buf, 0, n)
                    got += n
                    val p = if (total > 0) ((got * 100) / total).toInt() else 0
                    if (p != last) {
                        last = p
                        onProgress(p)
                    }
                }
            }
        }
        if (out.exists()) out.delete()
        if (!tmp.renameTo(out)) {
            tmp.delete()
            throw Exception("安装包保存失败")
        }
        Prefs.setPendingVersion(info.version)
        out
    }

    fun cachedApk(ctx: Context, version: String): File? {
        if (version.isEmpty()) return null
        val dir = File(ctx.filesDir, "updates")
        if (!dir.exists()) return null
        val f = File(dir, "PhoneCarControl-$version.apk")
        return if (f.exists() && f.length() > 1_000_000) f else null
    }

    fun cleanupInstalled(ctx: Context) {
        val pending = Prefs.pendingVersion()
        if (pending.isNotEmpty() && cmpVersion(BuildConfig.VERSION_NAME, pending) >= 0) {
            File(ctx.filesDir, "updates").listFiles()?.forEach { f ->
                if (f.isFile && f.name.endsWith(".apk")) f.delete()
            }
            Prefs.clearPendingVersion()
        }
    }

    fun install(ctx: Context, file: File) {
        if (Build.VERSION.SDK_INT >= 26 && !ctx.packageManager.canRequestPackageInstalls()) {
            val i = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.packageName))
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(i)
            return
        }
        val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        ctx.startActivity(intent)
    }

    private suspend fun chooseFastestUrl(original: String): String = withContext(Dispatchers.IO) {
        val candidates = PROXY_PREFIXES.map { it + original } + original
        var best = original
        var bestMs = Long.MAX_VALUE
        for (url in candidates) {
            val ms = measure(url)
            if (ms != null && ms < bestMs) {
                best = url
                bestMs = ms
            }
        }
        best
    }

    private fun measure(url: String): Long? {
        var conn: HttpURLConnection? = null
        return try {
            val start = System.currentTimeMillis()
            conn = URL(url).openConnection() as HttpURLConnection
            conn.requestMethod = "HEAD"
            conn.connectTimeout = 2500
            conn.readTimeout = 3000
            conn.instanceFollowRedirects = true
            conn.setRequestProperty("User-Agent", "PhoneCarControl-Android")
            val code = conn.responseCode
            if (code in 200..399) System.currentTimeMillis() - start else null
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private suspend fun likelyDomestic(): Boolean = withContext(Dispatchers.IO) {
        try {
            val conn = URL("https://ipapi.co/json/").openConnection() as HttpURLConnection
            conn.connectTimeout = 3000
            conn.readTimeout = 3000
            val text = conn.inputStream.bufferedReader().use { it.readText() }
            JSONObject(text).optString("country_code", "") == "CN"
        } catch (_: Exception) {
            Locale.getDefault().country == "CN" || TimeZone.getDefault().id.contains("Shanghai")
        }
    }
}

/* ================= 版本号比较 ================= */

fun cmpVersion(a: String, b: String): Int {
    val pa = a.trim().removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
    val pb = b.trim().removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
    for (i in 0 until maxOf(pa.size, pb.size)) {
        val x = pa.getOrElse(i) { 0 }
        val y = pb.getOrElse(i) { 0 }
        if (x != y) return if (x > y) 1 else -1
    }
    return 0
}
