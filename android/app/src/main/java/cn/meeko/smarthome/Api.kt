package cn.meeko.smarthome

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/* ================= 数据模型 ================= */

data class Broker(
    val id: String,
    val name: String,
    val protocol: String,
    val host: String,
    val port: Int,
    val path: String,
    val username: String,
    val password: String,
    val clientId: String,
    val offlineTimeoutSec: Int,
    val deviceCount: Int,
    val status: String,
)

data class Device(
    val id: String,
    val name: String,
    val kind: String,
    val online: Boolean,
    val state: String?,
    val stateTopic: String,
    val cmdTopic: String,
    val brokerId: String,
    val brokerHost: String,
    val brokerName: String,
    val evStatus: String,
    val evError: String,
    val evMachineNo: String,
    val evAccount: String,
    val evPassword: String,
    val onPayload: String,
    val offPayload: String,
    val lastSeen: Long,
)

data class Auto(
    val id: String,
    val name: String,
    val enabled: Boolean,
    val triggerText: String,
    val actionText: String,
    val triggerType: String,
    val triggerAt: String,
    val triggerDays: List<Int>,
    val triggerDeviceId: String,
    val triggerState: String,
    val triggerDelaySec: Int,
    val actionDeviceId: String,
    val actionCommand: String,
)

data class EvInfo(
    val status: String,
    val error: String,
    val machineNo: String,
    val saddle: Any?,
    val online: Boolean,
    val lat: Double?,
    val lon: Double?,
    val soc: Int?,
    val lock: Boolean?,
    val accPower: Boolean?,
    val start: Boolean?,
    val address: String,
    val posDt: String,
)

data class LogItem(val id: String, val t: Long, val type: String, val text: String)

data class HistoryItem(val t: Long, val s: String, val src: String, val note: String)

/* ================= 异常 ================= */

class ApiError(val code: Int, message: String) : Exception(message)

/* ================= 网络 ================= */

object Api {
    @Volatile
    var base: String = ""

    @Volatile
    var token: String = ""

    private fun url(path: String): String = base.trimEnd('/') + path

    fun request(method: String, path: String, body: String? = null, tokenOverride: String? = null): JSONObject {
        val conn = URL(url(path)).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = 12000
        conn.readTimeout = 15000
        conn.setRequestProperty("Accept", "application/json")
        val tk = tokenOverride ?: token
        if (tk.isNotEmpty()) conn.setRequestProperty("x-token", tk)
        if (body != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toByteArray()) }
        }
        val code = try {
            conn.responseCode
        } catch (e: Exception) {
            throw ApiError(0, "连不上服务器：${e.message ?: "网络错误"}")
        }
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.let { BufferedReader(InputStreamReader(it, "UTF-8")).use { r -> r.readText() } } ?: ""
        if (code == 401) throw ApiError(401, "账号或密码不对，或登录已失效")
        if (code !in 200..299) {
            val msg = try {
                JSONObject(text).optString("error", "请求失败($code)")
            } catch (_: Exception) {
                "请求失败($code)"
            }
            throw ApiError(code, msg)
        }
        if (text.isBlank()) return JSONObject()
        return try {
            JSONObject(text)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    /* ---------- 解析 ---------- */

    private fun str(o: JSONObject, k: String, def: String = ""): String =
        if (o.isNull(k)) def else o.optString(k, def)

    fun parseDevice(o: JSONObject): Device {
        val ev = o.optJSONObject("ev")
        return Device(
            id = str(o, "id"),
            name = str(o, "name"),
            kind = str(o, "kind", "mqtt"),
            online = o.optBoolean("online", false),
            state = if (o.isNull("state")) null else str(o, "state"),
            stateTopic = str(o, "stateTopic"),
            cmdTopic = str(o, "cmdTopic"),
            brokerId = str(o, "brokerId"),
            brokerHost = str(o, "brokerHost"),
            brokerName = str(o, "brokerName"),
            evStatus = str(o, "evStatus"),
            evError = str(o, "evError"),
            evMachineNo = if (ev != null) str(ev, "machineNo") else str(o, "evMachineNo"),
            evAccount = str(o, "evAccount"),
            evPassword = str(o, "evPassword"),
            onPayload = str(o, "onPayload", "on"),
            offPayload = str(o, "offPayload", "off"),
            lastSeen = o.optLong("lastSeen", 0L),
        )
    }

    fun parseDevices(arr: JSONArray): List<Device> =
        (0 until arr.length()).map { parseDevice(arr.getJSONObject(it)) }

    fun parseBroker(o: JSONObject): Broker {
        val st = o.opt("status")
        val status = when (st) {
            is JSONObject -> st.optString("status", "idle")
            is String -> st
            else -> "idle"
        }
        return Broker(
            id = str(o, "id"),
            name = str(o, "name"),
            protocol = str(o, "protocol", "mqtt"),
            host = str(o, "host"),
            port = o.optInt("port", 1883),
            path = str(o, "path"),
            username = str(o, "username"),
            password = str(o, "password"),
            clientId = str(o, "clientId"),
            offlineTimeoutSec = o.optInt("offlineTimeoutSec", 180),
            deviceCount = o.optInt("deviceCount", 0),
            status = status,
        )
    }

    fun parseAuto(o: JSONObject): Auto {
        val tr = o.optJSONObject("trigger") ?: JSONObject()
        val ac = o.optJSONObject("action") ?: JSONObject()
        val days = tr.optJSONArray("days") ?: org.json.JSONArray()
        return Auto(
            id = str(o, "id"),
            name = str(o, "name"),
            enabled = o.optBoolean("enabled", true),
            triggerText = str(o, "triggerText"),
            actionText = str(o, "actionText"),
            triggerType = str(tr, "type", "time"),
            triggerAt = str(tr, "at", "07:30"),
            triggerDays = (0 until days.length()).map { days.optInt(it) },
            triggerDeviceId = str(tr, "deviceId"),
            triggerState = str(tr, "state", "on"),
            triggerDelaySec = tr.optInt("delaySec", 0),
            actionDeviceId = str(ac, "deviceId"),
            actionCommand = str(ac, "command", "on"),
        )
    }

    fun parseAutoList(arr: JSONArray): List<Auto> =
        (0 until arr.length()).map { parseAuto(arr.getJSONObject(it)) }

    fun parseEv(o: JSONObject?): EvInfo {
        if (o == null) return EvInfo("idle", "", "", null, false, null, null, null, null, null, null, "", "")
        return EvInfo(
            status = str(o, "status", "idle"),
            error = str(o, "error"),
            machineNo = str(o, "machineNo"),
            saddle = o.opt("saddle"),
            online = o.optBoolean("online", false),
            lat = if (o.isNull("lat")) null else o.optDouble("lat"),
            lon = if (o.isNull("lon")) null else o.optDouble("lon"),
            soc = if (o.isNull("soc")) null else o.optInt("soc"),
            lock = if (o.isNull("lock")) null else o.optBoolean("lock"),
            accPower = if (o.isNull("accPower")) null else o.optBoolean("accPower"),
            start = if (o.isNull("start")) null else o.optBoolean("start"),
            address = str(o, "address"),
            posDt = str(o, "posDt"),
        )
    }

    fun login(username: String, password: String): JSONObject {
        val body = JSONObject().put("username", username.trim()).put("password", password).put("scope", "app").toString()
        return request("POST", "/api/auth/login", body)
    }

    fun logout() {
        try { request("POST", "/api/auth/logout", "{}") } catch (_: Exception) {}
    }

    fun changeAccount(oldPassword: String, newPassword: String, username: String?): JSONObject {
        val body = JSONObject().put("oldPassword", oldPassword)
        if (!newPassword.isNullOrBlank()) body.put("newPassword", newPassword)
        if (!username.isNullOrBlank()) body.put("username", username.trim())
        return request("POST", "/api/auth/account", body.toString())
    }

    fun logs(limit: Int = 200): List<LogItem> {
        val r = request("GET", "/api/logs?limit=$limit")
        val arr = r.optJSONArray("logs") ?: JSONArray()
        return (0 until arr.length()).map {
            val o = arr.getJSONObject(it)
            LogItem(str(o, "id"), o.optLong("t", 0L), str(o, "type"), str(o, "text"))
        }
    }

    fun history(id: String): Pair<List<HistoryItem>, Device?> {
        val r = request("GET", "/api/devices/$id/history?days=30")
        val arr = r.optJSONArray("events") ?: JSONArray()
        val list = (0 until arr.length()).map {
            val o = arr.getJSONObject(it)
            HistoryItem(o.optLong("t", 0L), str(o, "s"), str(o, "src"), str(o, "note"))
        }
        val dev = r.optJSONObject("device")?.let { parseDevice(it) }
        return list to dev
    }
}

/* ================= 本地存储 ================= */

object Prefs {
    private const val NAME = "smarthome"
    private lateinit var sp: android.content.SharedPreferences

    fun init(ctx: Context) {
        sp = ctx.getSharedPreferences(NAME, Context.MODE_PRIVATE)
        Api.base = sp.getString("base", "") ?: ""
        Api.token = sp.getString("token", "") ?: ""
    }

    fun setBase(v: String) {
        Api.base = v
        sp.edit().putString("base", v).apply()
    }

    fun setToken(v: String) {
        Api.token = v
        sp.edit().putString("token", v).apply()
    }

    fun setUsername(v: String) {
        sp.edit().putString("username", v).apply()
    }

    fun username(): String = sp.getString("username", "") ?: ""

    fun setPassword(v: String) {
        sp.edit().putString("password", v).apply()
    }

    fun password(): String = sp.getString("password", "") ?: ""

    fun clearPassword() {
        sp.edit().remove("password").apply()
    }

    fun setRememberPassword(v: Boolean) {
        sp.edit().putBoolean("remember_password", v).apply()
    }

    fun rememberPassword(): Boolean = sp.getBoolean("remember_password", true)

    fun pendingVersion(): String = sp.getString("pending_version", "") ?: ""

    fun setPendingVersion(v: String) {
        sp.edit().putString("pending_version", v).apply()
    }

    fun clearPendingVersion() {
        sp.edit().remove("pending_version").apply()
    }

    fun clear() {
        Api.token = ""
        sp.edit().remove("token").apply()
        if (!rememberPassword()) sp.edit().remove("password").apply()
    }

    fun encode(s: String): String = try {
        URLEncoder.encode(s, "UTF-8")
    } catch (_: Exception) {
        s
    }
}
