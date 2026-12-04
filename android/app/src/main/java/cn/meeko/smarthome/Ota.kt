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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/* ================= 应用内 OTA：优先自家服务器，其次 GitHub Releases ================= */

object Ota {
    private const val REPO = "cnMeeko/mqtt-smart-home"

    data class Info(val version: String, val tag: String, val url: String, val notes: String, val size: Long)

    fun currentVersion(): String = BuildConfig.VERSION_NAME

    // 更新包主张由自家服务器提供（国内访问更稳）；连不上再退回 GitHub Releases
    fun otaBase(): String {
        val b = Api.base.trim().trimEnd('/')
        if (b.isEmpty()) return "http://bm35.cn:35530"
        return try {
            val u = java.net.URI(b)
            val scheme = u.scheme ?: "http"
            val host = u.host ?: return "http://bm35.cn:35530"
            "$scheme://$host:35530"
        } catch (_: Exception) {
            "http://bm35.cn:35530"
        }
    }

    suspend fun check(): Info? {
        val fromSelf = try {
            checkSelf()
        } catch (_: Exception) {
            null
        }
        if (fromSelf != null) return fromSelf
        return checkGithub()
    }

    private suspend fun checkSelf(): Info? = withContext(Dispatchers.IO) {
        val url = otaBase() + "/version.json"
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.setRequestProperty("User-Agent", "SmartHome-Android")
        conn.connectTimeout = 8000
        conn.readTimeout = 8000
        val code = conn.responseCode
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
            ?.bufferedReader()?.use { it.readText() } ?: ""
        if (code !in 200..299) throw Exception("服务器没有发布安卓版（$code）")
        val o = JSONObject(text)
        val ver = o.optString("version", "").removePrefix("v")
        val apk = o.optString("url", "")
        if (ver.isEmpty() || apk.isEmpty()) throw Exception("版本信息不完整")
        Info(ver, "v$ver", apk, o.optString("notes", ""), o.optLong("size", 0L))
    }

    private suspend fun checkGithub(): Info? = withContext(Dispatchers.IO) {
        val conn = URL("https://api.github.com/repos/$REPO/releases/latest").openConnection() as HttpURLConnection
        conn.setRequestProperty("User-Agent", "SmartHome-Android")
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
        if (info.url.isEmpty()) throw Exception("这个版本没有上传 APK")
        val conn = URL(info.url).openConnection() as HttpURLConnection
        conn.setRequestProperty("User-Agent", "SmartHome-Android")
        conn.instanceFollowRedirects = true
        conn.connectTimeout = 20000
        conn.readTimeout = 30000
        conn.connect()
        if (conn.responseCode !in 200..299) throw Exception("下载失败（${conn.responseCode}）")
        val total = conn.contentLengthLong.let { if (it > 0) it else info.size }
        val dir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        val out = File(dir, "smart-home-${info.version}.apk")
        conn.inputStream.use { input ->
            FileOutputStream(out).use { fos ->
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
        out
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
