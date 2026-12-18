package cn.meeko.smarthome

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

/* ================= 日志 ================= */

fun logColor(type: String): Color = when (type) {
    "conn-ok", "conn" -> C.green
    "conn-err" -> C.red
    "auto" -> C.blue
    "state" -> C.green.copy(alpha = 0.5f)
    else -> C.muted
}

@Composable
fun LogsScreen(state: AppState, onBack: () -> Unit) {
    var logs by remember { mutableStateOf<List<LogItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) {
        while (true) {
            try {
                val list = withContext(Dispatchers.IO) { Api.logs(200) }
                logs = list
                loading = false
            } catch (_: Exception) {
                loading = false
            }
            kotlinx.coroutines.delay(4000)
        }
    }

    Column(Modifier.fillMaxSize()) {
        PageHeader("日志", "设备连接 · 开关 · 自动化执行", onBack = onBack, right = {
            TextButton(onClick = { scope.launch { try { logs = withContext(Dispatchers.IO) { Api.logs(200) } } catch (_: Exception) {} } }) { Text("刷新", color = C.blue) }
        })
        if (loading && logs.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            return@Column
        }
        if (logs.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("还没有日志", color = C.muted) }
            return@Column
        }
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
            items(logs, key = { it.id }) { e ->
                Row(Modifier.fillMaxWidth().padding(vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(logColor(e.type)))
                    Spacer(Modifier.width(8.dp))
                    Text(e.text, fontSize = 13.sp, color = C.text, modifier = Modifier.weight(1f))
                    Spacer(Modifier.width(8.dp))
                    Text(fmtTime(e.t), fontSize = 11.sp, color = C.muted)
                }
            }
            item { Spacer(Modifier.height(16.dp)) }
        }
    }
}

/* ================= API 文档 ================= */

private val API_ROWS = listOf(
    "鉴权" to listOf(
        "POST /api/auth/login —— 普通端 {username,password,scope:\"app\"}；后台 scope:\"admin\"",
        "GET  /api/auth —— 校验当前 token",
        "POST /api/auth/account —— 修改账号或密码 {oldPassword, newPassword?, username?}",
        "POST /api/auth/logout —— 退出登录"
    ),
    "总览 / 状态" to listOf(
        "GET /api/bootstrap —— 全量数据：brokers / devices / automations / version",
        "GET /api/status —— 轻量状态",
        "GET /api/system —— 版本、镜像、运行时长",
        "GET /api/logs?limit=200 —— 运行日志",
        "GET /api/events —— SSE 实时事件流"
    ),
    "设备" to listOf(
        "GET /api/devices —— 设备列表（顺序即列表页顺序，online 表示是否已连接）",
        "POST /api/devices —— 新增：{kind, name, brokerId, stateTopic, cmdTopic, onPayload, offPayload}",
        "PUT /api/devices/:id —— 编辑设备",
        "DELETE /api/devices/:id —— 删除设备（连带执行记录与关联自动化）",
        "POST /api/devices/:id/move —— 排序 {dir: up|down}",
        "POST /api/devices/:id/command —— 开关 {command: on|off|toggle}",
        "GET /api/devices/:id/history?days=30 —— 执行记录"
    ),
    "智能电动车" to listOf(
        "GET /api/devices/:id/ev —— 车辆快照 {status, lat, lon, soc, lock, start, address}",
        "POST /api/devices/:id/ev/command —— {action: find|saddleLock|saddleUnlock|lock|unlock|start}"
    ),
    "自动化" to listOf(
        "GET /api/automations —— 列表",
        "POST /api/automations —— 新增 {name, trigger, action}",
        "PUT /api/automations/:id —— 编辑自动化",
        "DELETE /api/automations/:id —— 删除自动化",
        "POST /api/automations/:id/toggle —— 启停"
    ),
    "MQTT 服务器" to listOf(
        "GET /api/brokers —— 服务器列表（每台设备一个）",
        "POST /api/brokers —— 新增服务器",
        "PUT /api/brokers/:id —— 编辑",
        "POST /api/brokers/:id/reconnect —— 重连"
    )
)

@Composable
fun ApiDocScreen(onBack: () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        PageHeader("API 文档", "HTTP + JSON · 请求头 x-token", onBack = onBack)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp)) {
            Text("手机 App 开发用：先 POST /api/auth/login 取得 token，再拉 /api/bootstrap，之后用 SSE 或轮询做实时刷新。除登录外都要带 x-token。", color = C.muted, fontSize = 12.5.sp)
            Spacer(Modifier.height(10.dp))
            for ((title, rows) in API_ROWS) {
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Text(title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = C.text)
                        Spacer(Modifier.height(6.dp))
                        for (r in rows) {
                            Text(r, fontSize = 12.sp, color = C.muted, modifier = Modifier.padding(vertical = 3.dp))
                        }
                    }
                }
                Spacer(Modifier.height(10.dp))
            }
            Text("服务端源码：github.com/cnMeeko/mqtt-smart-home", color = C.muted, fontSize = 12.sp)
            Spacer(Modifier.height(24.dp))
        }
    }
}

/* ================= 修改账号密码 ================= */

@Composable
fun ChangePwdScreen(state: AppState, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var account by remember { mutableStateOf(Prefs.username()) }
    var old by remember { mutableStateOf("") }
    var new by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize()) {
        PageHeader("修改账号密码", "必须验证旧密码", onBack = onBack)
        Column(Modifier.padding(horizontal = 14.dp)) {
            Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    OutlinedTextField(account, { account = it }, label = { Text("账号（可留空保持不变）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(10.dp))
                    FieldPwd("旧密码", old) { old = it }
                    FieldPwd("新密码", new) { new = it }
                    FieldPwd("确认新密码", confirm) { confirm = it }
                }
            }
            Spacer(Modifier.height(12.dp))
            Button(
                onClick = {
                    if (old.isEmpty()) { state.toast("请填写旧密码"); return@Button }
                    if (new.isNotBlank() && new.trim().length < 4) { state.toast("新密码至少 4 位"); return@Button }
                    if (new.isNotBlank() && new != confirm) { state.toast("两次输入的新密码不一致"); return@Button }
                    if (account.isBlank() && new.isBlank()) { state.toast("请填写要修改的账号或新密码"); return@Button }
                    busy = true
                    scope.launch {
                        try {
                            val r = withContext(Dispatchers.IO) { Api.changeAccount(old, new, account) }
                            val user = r.optJSONObject("user")
                            val savedUser = user?.optString("username", "")?.ifBlank { account.trim() } ?: account.trim()
                            if (savedUser.isNotBlank()) Prefs.setUsername(savedUser)
                            Prefs.setPassword(if (new.isNotBlank()) new.trim() else old)
                            state.toast("账号密码已修改")
                            busy = false
                            onBack()
                        } catch (e: Exception) {
                            busy = false
                            state.toast(e.message ?: "修改失败")
                        }
                    }
                },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth().height(46.dp),
                shape = RoundedCornerShape(12.dp)
            ) { Text(if (busy) "保存中…" else "保存", fontSize = 15.sp) }
            Spacer(Modifier.height(10.dp))
            Text("账号或密码修改后，其他设备需要重新登录。", color = C.muted, fontSize = 12.sp)
        }
    }
}

@Composable
fun FieldPwd(label: String, value: String, onChange: (String) -> Unit) {
    OutlinedTextField(
        value, onChange,
        label = { Text(label) },
        singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
    )
}

/* ================= 关于 + OTA ================= */

@Composable
fun AboutScreen(state: AppState, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var checking by remember { mutableStateOf(false) }
    var info by remember { mutableStateOf<Ota.Info?>(null) }
    var err by remember { mutableStateOf("") }
    var downloading by remember { mutableStateOf(false) }
    var progress by remember { mutableStateOf(0) }
    var apk by remember { mutableStateOf<File?>(null) }

    Column(Modifier.fillMaxSize()) {
        PageHeader("关于", "v" + Ota.currentVersion() + " · Build " + BuildConfig.VERSION_CODE, onBack = onBack)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp)) {
            Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("🚗", fontSize = 34.sp)
                    Text("手机控车", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = C.text)
                    Text("版本 v" + Ota.currentVersion() + " (Build " + BuildConfig.VERSION_CODE + ")", color = C.muted, fontSize = 12.5.sp)
                }
            }
            Spacer(Modifier.height(10.dp))
            Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    Kv("当前版本", "v" + Ota.currentVersion())
                    Kv("服务器", Api.base)
                    Kv("已登录口令", if (Api.token.isEmpty()) "-" else "已设置")
                    Kv("更新来源", "GitHub Releases")
                }
            }
            Spacer(Modifier.height(12.dp))
            if (err.isNotEmpty()) Text(err, color = C.red, fontSize = 12.5.sp)
            if (info != null) {
                val i = info!!
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Kv("最新版本", "v" + i.version)
                        Kv("发布说明", i.notes.ifEmpty { "-" }.take(200))
                    }
                }
                Spacer(Modifier.height(10.dp))
                if (cmpVersion(i.version, Ota.currentVersion()) > 0) {
                    if (downloading) {
                        Column {
                            LinearProgressIndicator(progress = { progress / 100f }, modifier = Modifier.fillMaxWidth().height(6.dp))
                            Spacer(Modifier.height(6.dp))
                            Text("正在下载 $progress%", color = C.muted, fontSize = 12.sp)
                        }
                    } else if (apk != null) {
                        Button(
                            onClick = { Ota.install(ctx, apk!!) },
                            modifier = Modifier.fillMaxWidth().height(46.dp),
                            shape = RoundedCornerShape(12.dp)
                        ) { Text("安装更新", fontSize = 15.sp) }
                    } else {
                        Button(
                            onClick = {
                                downloading = true
                                scope.launch {
                                    try {
                                        val f = Ota.download(ctx, i) { p -> progress = p }
                                        apk = f
                                        downloading = false
                                        Ota.install(ctx, f)
                                    } catch (e: Exception) {
                                        downloading = false
                                        state.toast(e.message ?: "下载失败")
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth().height(46.dp),
                            shape = RoundedCornerShape(12.dp)
                        ) { Text("下载并安装", fontSize = 15.sp) }
                    }
                } else {
                    Text("已是最新版本", color = C.green, fontSize = 13.sp)
                }
                Spacer(Modifier.height(10.dp))
            }
            OutlinedButton(
                onClick = {
                    checking = true
                    err = ""
                    info = null
                    scope.launch {
                        try {
                            info = Ota.check()
                            apk = info?.let { Ota.cachedApk(ctx, it.version) }
                            checking = false
                        } catch (e: Exception) {
                            checking = false
                            err = e.message ?: "检查更新失败"
                        }
                    }
                },
                enabled = !checking,
                modifier = Modifier.fillMaxWidth().height(44.dp),
                shape = RoundedCornerShape(12.dp)
            ) { Text(if (checking) "检查中…" else "检查更新", fontSize = 14.sp) }
            Spacer(Modifier.height(10.dp))
            Text("发布新版本后 App 会提示更新，下载完直接调起系统安装；升级保留数据，不需要卸载。", color = C.muted, fontSize = 12.sp)
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
fun Kv(k: String, v: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp)) {
        Text(k, color = C.muted, fontSize = 13.sp, modifier = Modifier.width(96.dp))
        Text(v, color = C.text, fontSize = 13.sp, modifier = Modifier.weight(1f))
    }
}
