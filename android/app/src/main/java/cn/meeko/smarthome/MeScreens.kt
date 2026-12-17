package cn.meeko.smarthome

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Divider
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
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

/* ================= 我的 ================= */

@Composable
fun MeScreen(
    state: AppState,
    onDeviceManage: () -> Unit,
    onAutomations: () -> Unit,
    onLogs: () -> Unit,
    onApiDoc: () -> Unit,
    onChangePwd: () -> Unit,
    onAbout: () -> Unit,
    onLogout: () -> Unit
) {
    var confirmLogout by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        Spacer(Modifier.height(8.dp))
        Text("我的", fontSize = 26.sp, fontWeight = FontWeight.Bold, color = C.text)
        Text("MQTT 已连接 ${state.devices.count { it.online }}/${state.devices.size}", color = C.muted, fontSize = 12.5.sp)
        Spacer(Modifier.height(10.dp))
        Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp)) {
            MeRow("📱", "设备管理", "${state.devices.size} 台设备", onDeviceManage)
            MeRow("⚡", "自动化管理", "${state.autos.size} 条自动化", onAutomations)
        }
        Spacer(Modifier.height(10.dp))
        Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp)) {
            MeRow("🔑", "修改账号密码", "验证旧密码后修改账号或密码", onChangePwd)
            MeRow("🔌", "API 文档", "开发手机 App 用的接口说明", onApiDoc)
            MeRow("📝", "日志", "设备连接 · 开关 · 自动化执行", onLogs)
            MeRow("ℹ️", "关于", "v" + state.version.ifEmpty { Ota.currentVersion() }, onAbout)
            MeRow("🚪", "退出登录", "退出当前账号并返回登录页") { confirmLogout = true }
        }
        Spacer(Modifier.height(12.dp))
        Text("执行记录保留 ${state.retainDays} 天 · 数据存于服务器本地", color = C.muted, fontSize = 12.sp, modifier = Modifier.fillMaxWidth())
    }

    if (confirmLogout) {
        AlertDialog(
            onDismissRequest = { confirmLogout = false },
            title = { Text("退出登录") },
            text = { Text("确定要退出当前账号吗？退出后需要重新输入账号和密码。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmLogout = false
                    onLogout()
                }) { Text("退出", color = C.red) }
            },
            dismissButton = {
                TextButton(onClick = { confirmLogout = false }) { Text("取消") }
            }
        )
    }
}

@Composable
fun MeRow(icon: String, title: String, sub: String, onClick: () -> Unit) {
    Column {
        Row(
            Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 13.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                Modifier.size(32.dp).clip(RoundedCornerShape(9.dp)).background(C.grey),
                contentAlignment = Alignment.Center
            ) { Text(icon, fontSize = 15.sp) }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = C.text)
                Text(sub, fontSize = 12.sp, color = C.muted)
            }
            Text("›", color = C.muted, fontSize = 18.sp)
        }
        HorizontalDivider(color = C.line, thickness = 0.7.dp)
    }
}

/* ================= 设备管理 ================= */

@Composable
fun DeviceManageScreen(state: AppState, onBack: () -> Unit, onAdd: () -> Unit, onEdit: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize()) {
        PageHeader("设备管理", "${state.devices.size} 台设备", onBack = onBack, right = {
            TextButton(onClick = onAdd) { Text("添加", color = C.blue) }
        })
        Column(Modifier.padding(horizontal = 14.dp)) {
            if (state.devices.isEmpty()) {
                Text("还没有设备，点右上角「添加」", color = C.muted, fontSize = 13.sp)
            } else {
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp)) {
                    Column {
                        for ((i, d) in state.devices.withIndex()) {
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(d.name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = C.text)
                                    Text(
                                        if (d.kind == "ev") "智能电动车 · ${d.evMachineNo}" else (d.stateTopic.ifEmpty { "未设置主题" }),
                                        fontSize = 11.5.sp, color = C.muted
                                    )
                                }
                                SmallBtn("↑", enabled = i > 0) {
                                    scope.launch {
                                        try {
                                            withContext(Dispatchers.IO) {
                                                Api.request("POST", "/api/devices/${d.id}/move", JSONObject().put("dir", "up").toString())
                                            }
                                            state.refresh()
                                        } catch (e: Exception) {
                                            state.toast(e.message ?: "排序失败")
                                        }
                                    }
                                }
                                Spacer(Modifier.width(4.dp))
                                SmallBtn("↓", enabled = i < state.devices.size - 1) {
                                    scope.launch {
                                        try {
                                            withContext(Dispatchers.IO) {
                                                Api.request("POST", "/api/devices/${d.id}/move", JSONObject().put("dir", "down").toString())
                                            }
                                            state.refresh()
                                        } catch (e: Exception) {
                                            state.toast(e.message ?: "排序失败")
                                        }
                                    }
                                }
                                Spacer(Modifier.width(6.dp))
                                SmallBtn("编辑", enabled = true) { onEdit(d.id) }
                                Spacer(Modifier.width(6.dp))
                                SmallBtn("删除", enabled = true, danger = true) {
                                    scope.launch {
                                        try {
                                            withContext(Dispatchers.IO) { Api.request("DELETE", "/api/devices/${d.id}") }
                                            state.refresh()
                                            state.toast("已删除")
                                        } catch (e: Exception) {
                                            state.toast(e.message ?: "删除失败")
                                        }
                                    }
                                }
                            }
                            if (i < state.devices.size - 1) HorizontalDivider(color = C.line, thickness = 0.7.dp)
                        }
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            Text("用 ↑ ↓ 调整设备顺序，列表页会同步变化。删除设备会同时删除它的执行记录和关联自动化。", color = C.muted, fontSize = 12.sp)
        }
    }
}

@Composable
fun SmallBtn(label: String, enabled: Boolean = true, danger: Boolean = false, onClick: () -> Unit) {
    Box(
        Modifier
            .size(width = if (label.length > 1) 46.dp else 32.dp, height = 30.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(if (enabled) C.grey else C.grey.copy(alpha = 0.5f))
            .clickable(enabled = enabled) { onClick() },
        contentAlignment = Alignment.Center
    ) {
        Text(label, fontSize = if (label.length > 1) 12.5.sp else 15.sp, color = if (danger) C.red else if (enabled) C.text else C.muted)
    }
}

/* ================= 设备表单 ================= */

@Composable
fun DeviceFormScreen(state: AppState, id: String?, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val dev = id?.let { d -> state.devices.find { it.id == d } }
    var kind by remember { mutableStateOf(dev?.kind ?: "mqtt") }
    var name by remember { mutableStateOf(dev?.name ?: "") }
    var stateTopic by remember { mutableStateOf(dev?.stateTopic ?: "") }
    var cmdTopic by remember { mutableStateOf(dev?.cmdTopic ?: "") }
    var onPayload by remember { mutableStateOf(dev?.onPayload ?: "on") }
    var offPayload by remember { mutableStateOf(dev?.offPayload ?: "off") }
    val broker = state.brokers.find { b -> b.id == dev?.brokerId }
    var ws by remember { mutableStateOf(broker?.protocol == "ws" || broker?.protocol == "wss") }
    var tls by remember { mutableStateOf(broker?.protocol == "wss") }
    var host by remember { mutableStateOf(broker?.host ?: "") }
    var port by remember { mutableStateOf((broker?.port ?: 1883).toString()) }
    var path by remember { mutableStateOf(broker?.path?.ifEmpty { "/mqtt" } ?: "/mqtt") }
    var user by remember { mutableStateOf(broker?.username ?: "") }
    var pass by remember { mutableStateOf(broker?.password ?: "") }
    var clientId by remember { mutableStateOf(broker?.clientId ?: ("home-" + (100000..999999).random())) }
    var offline by remember { mutableStateOf((broker?.offlineTimeoutSec ?: 180).toString()) }
    var evAccount by remember { mutableStateOf(dev?.evAccount ?: "") }
    var evPassword by remember { mutableStateOf(dev?.evPassword ?: "") }
    var evMachineNo by remember { mutableStateOf(dev?.evMachineNo ?: "") }
    var busy by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize()) {
        PageHeader(if (id == null) "添加设备" else "编辑设备", "", onBack = onBack, right = {
            TextButton(enabled = !busy, onClick = {
                if (name.trim().isEmpty()) { state.toast("请填写设备名称"); return@TextButton }
                busy = true
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) { save(state, id, kind, name, stateTopic, cmdTopic, onPayload, offPayload, ws, tls, host, port, path, user, pass, clientId, offline, evAccount, evPassword, evMachineNo) }
                        state.refresh()
                        state.toast(if (id == null) "已添加" else "已保存")
                        busy = false
                        onBack()
                    } catch (e: Exception) {
                        busy = false
                        state.toast(e.message ?: "保存失败")
                    }
                }
            }) { Text(if (busy) "保存中…" else "保存", color = C.blue) }
        })
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp)) {
            Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    Text("接入方式", fontSize = 12.5.sp, color = C.muted)
                    Row {
                        SegBtn("MQTT 设备", kind == "mqtt") { kind = "mqtt"; ws = false }
                        Spacer(Modifier.width(8.dp))
                        SegBtn("智能电动车", kind == "ev") { kind = "ev" }
                    }
                    Spacer(Modifier.height(6.dp))
                    Field("设备名称", name, { name = it }, "客厅灯 / 我的电动车")
                }
            }
            Spacer(Modifier.height(10.dp))
            if (kind == "mqtt") {
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Text("这台设备的主题", fontSize = 12.5.sp, color = C.muted)
                        Field("状态主题", stateTopic, { stateTopic = it }, "home/living/state")
                        Field("指令主题", cmdTopic, { cmdTopic = it }, "home/living/set")
                    }
                }
                Spacer(Modifier.height(10.dp))
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Text("这台设备自己的 MQTT 服务器", fontSize = 12.5.sp, color = C.muted)
                        Spacer(Modifier.height(6.dp))
                        Text("协议", fontSize = 12.5.sp, color = C.muted)
                        Row {
                            SegBtn("TCP", !ws) { ws = false }
                            Spacer(Modifier.width(8.dp))
                            SegBtn("WebSocket", ws) { ws = true; if (port == "1883") port = if (tls) "8084" else "8083" }
                        }
                        if (ws) {
                            Spacer(Modifier.height(6.dp))
                            Text("WebSocket 加密", fontSize = 12.5.sp, color = C.muted)
                            Row {
                                SegBtn("ws://", !tls) { tls = false }
                                Spacer(Modifier.width(8.dp))
                                SegBtn("wss://", tls) { tls = true; if (port == "8083") port = "8084" }
                            }
                        }
                        Field("地址", host, { host = it }, "broker.emqx.io")
                        Field("端口", port, { port = it }, "1883")
                        if (ws) Field("路径（WebSocket 用）", path, { path = it }, "/mqtt")
                        Field("用户名", user, { user = it }, "可留空")
                        Field("密码", pass, { pass = it }, "可留空")
                        Field("客户端 ID", clientId, { clientId = it }, "")
                        Field("离线判定（秒）", offline, { offline = it }, "180")
                    }
                }
                Spacer(Modifier.height(10.dp))
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Text("指令内容（发送到指令主题的消息）", fontSize = 12.5.sp, color = C.muted)
                        Field("打开指令", onPayload, { onPayload = it }, "on")
                        Field("关闭指令", offPayload, { offPayload = it }, "off")
                    }
                }
                Spacer(Modifier.height(8.dp))
                Text("每台设备都连自己的服务器：保存后会新建这条连接并订阅状态主题。TCP 只需地址+端口；WebSocket 才需要路径。", color = C.muted, fontSize = 12.sp)
            } else {
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Text("电动车账号", fontSize = 12.5.sp, color = C.muted)
                        Field("账号", evAccount, { evAccount = it }, "手机号或邮箱")
                        OutlinedTextField(
                            evPassword, { evPassword = it },
                            label = { Text("密码") }, singleLine = true,
                            visualTransformation = PasswordVisualTransformation(),
                            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
                        )
                        Field("车辆编号（可留空）", evMachineNo, { evMachineNo = it }, "留空自动取第一台车")
                    }
                }
                Spacer(Modifier.height(8.dp))
                Text("电动车由后端单独登录并轮询，不走 MQTT。列表页绿色=已连上后台；「开」= 启动，「关」= 加锁。长按设备名进入车辆页。", color = C.muted, fontSize = 12.sp)
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
fun SegBtn(label: String, active: Boolean, onClick: () -> Unit) {
    Box(
        Modifier
            .clip(RoundedCornerShape(9.dp))
            .background(if (active) C.blue else C.grey)
            .clickable { onClick() }
            .padding(horizontal = 12.dp, vertical = 7.dp)
    ) { Text(label, color = if (active) Color.White else C.text, fontSize = 12.5.sp) }
}

@Composable
fun Field(label: String, value: String, onChange: (String) -> Unit, placeholder: String = "") {
    OutlinedTextField(
        value, onChange,
        label = { Text(label) },
        placeholder = { Text(placeholder) },
        singleLine = true,
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
    )
}

private suspend fun save(
    state: AppState, id: String?, kind: String, name: String, stateTopic: String, cmdTopic: String,
    onPayload: String, offPayload: String, ws: Boolean, tls: Boolean, host: String, port: String,
    path: String, user: String, pass: String, clientId: String, offline: String,
    evAccount: String, evPassword: String, evMachineNo: String
) {
    if (kind == "ev") {
        if (evAccount.trim().isEmpty()) throw Exception("请填写电动车账号")
        if (evPassword.isEmpty()) throw Exception("请填写电动车密码")
        val body = JSONObject().apply {
            put("kind", "ev"); put("name", name.trim()); put("evAccount", evAccount.trim())
            put("evPassword", evPassword); put("evMachineNo", evMachineNo.trim())
        }.toString()
        if (id == null) Api.request("POST", "/api/devices", body) else Api.request("PUT", "/api/devices/$id", body)
        return
    }
    if (stateTopic.trim().isEmpty()) throw Exception("请填写状态主题")
    if (host.trim().isEmpty()) throw Exception("请填写 MQTT 服务器地址")
    val protocol = if (ws) (if (tls) "wss" else "ws") else "mqtt"
    val brokerBody = JSONObject().apply {
        put("name", name.trim() + " 的服务器")
        put("protocol", protocol)
        put("host", host.trim())
        put("port", port.toIntOrNull() ?: 1883)
        put("path", if (ws) (path.trim().ifEmpty { "/mqtt" }) else "")
        put("clientId", clientId.trim())
        put("username", user.trim())
        put("password", pass)
        put("subscribeTopic", stateTopic.trim())
        put("publishTopic", "")
        put("qos", 0)
        put("retain", false)
        put("autoDiscover", false)
        put("offlineTimeoutSec", offline.toIntOrNull() ?: 180)
        put("enabled", true)
    }.toString()

    val existing = id?.let { d -> state.devices.find { it.id == d } }
    val oldBroker = existing?.let { d -> state.brokers.find { it.id == d.brokerId } }
    var brokerId = oldBroker?.id ?: ""
    if (oldBroker != null && oldBroker.deviceCount <= 1) {
        Api.request("PUT", "/api/brokers/${oldBroker.id}", brokerBody)
    } else {
        val r = Api.request("POST", "/api/brokers", brokerBody)
        brokerId = r.optJSONObject("broker")?.optString("id", "") ?: ""
    }
    val devBody = JSONObject().apply {
        put("kind", "mqtt")
        put("brokerId", brokerId)
        put("name", name.trim())
        put("stateTopic", stateTopic.trim())
        put("cmdTopic", cmdTopic.trim())
        put("onPayload", onPayload.ifEmpty { "on" })
        put("offPayload", offPayload.ifEmpty { "off" })
        put("onValue", "on")
        put("offValue", "off")
    }.toString()
    if (id == null) Api.request("POST", "/api/devices", devBody) else Api.request("PUT", "/api/devices/$id", devBody)
}
