package cn.meeko.smarthome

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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/* ================= 自动化 ================= */

@Composable
fun AutoScreen(state: AppState) {
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize()) {
        PageHeader("自动化", "${state.autos.size} 条规则")
        if (state.autos.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("自动化规则可在「我的 → 自动化管理」中添加和编辑", color = C.muted, fontSize = 13.sp)
            }
            return@Column
        }
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(state.autos, key = { it.id }) { a ->
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(a.name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = C.text, modifier = Modifier.weight(1f))
                            Switch(checked = a.enabled, onCheckedChange = {
                                scope.launch {
                                    try {
                                        withContext(Dispatchers.IO) { Api.request("POST", "/api/automations/${a.id}/toggle") }
                                        state.refresh()
                                    } catch (e: Exception) {
                                        state.toast(e.message ?: "操作失败")
                                    }
                                }
                            })
                        }
                        Text("${a.triggerText} → ${a.actionText}", color = C.muted, fontSize = 12.5.sp, modifier = Modifier.padding(top = 4.dp))
                    }
                }
            }
            item { Spacer(Modifier.height(16.dp)) }
        }
    }
}

@Composable
fun AutoManageScreen(
    state: AppState,
    onBack: () -> Unit,
    onAdd: () -> Unit,
    onEdit: (String) -> Unit
) {
    val scope = rememberCoroutineScope()

    Column(Modifier.fillMaxSize()) {
        PageHeader("自动化管理", "${state.autos.size} 条规则", onBack = onBack, right = {
            TextButton(onClick = onAdd) { Text("添加", color = C.blue) }
        })
        if (state.autos.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("还没有自动化，点右上角「添加」", color = C.muted, fontSize = 13.sp)
            }
            return@Column
        }
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(state.autos, key = { it.id }) { a ->
                Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(a.name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = C.text, maxLines = 1)
                                Text("${a.triggerText} → ${a.actionText}", color = C.muted, fontSize = 12.5.sp, maxLines = 1)
                            }
                            SmallBtn("编辑") { onEdit(a.id) }
                            Spacer(Modifier.width(6.dp))
                            SmallBtn("删除", danger = true) {
                                scope.launch {
                                    try {
                                        withContext(Dispatchers.IO) { Api.request("DELETE", "/api/automations/${a.id}") }
                                        state.refresh()
                                        state.toast("已删除")
                                    } catch (e: Exception) {
                                        state.toast(e.message ?: "删除失败")
                                    }
                                }
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Switch(checked = a.enabled, onCheckedChange = {
                                scope.launch {
                                    try {
                                        withContext(Dispatchers.IO) { Api.request("POST", "/api/automations/${a.id}/toggle") }
                                        state.refresh()
                                    } catch (e: Exception) {
                                        state.toast(e.message ?: "操作失败")
                                    }
                                }
                            })
                            Text(if (a.enabled) "已启用" else "已停用", color = C.muted, fontSize = 12.sp)
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(16.dp)) }
        }
    }
}

@Composable
fun AutoFormScreen(state: AppState, auto: Auto?, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(auto?.name ?: "") }
    var trigger by remember { mutableStateOf(auto?.triggerType ?: "time") }
    var at by remember { mutableStateOf(auto?.triggerAt ?: "07:30") }
    var condDevice by remember { mutableStateOf(auto?.triggerDeviceId ?: "") }
    var condState by remember { mutableStateOf(auto?.triggerState ?: "on") }
    var delaySec by remember { mutableStateOf(auto?.triggerDelaySec?.toString() ?: "0") }
    var actDevice by remember { mutableStateOf(auto?.actionDeviceId ?: "") }
    var actCmd by remember { mutableStateOf(auto?.actionCommand ?: "on") }
    var busy by remember { mutableStateOf(false) }
    var picker by remember { mutableStateOf("") }

    val deviceName: (String) -> String = { id -> state.devices.find { it.id == id }?.name ?: "选择设备" }

    Column(Modifier.fillMaxSize()) {
        PageHeader(if (auto == null) "添加自动化" else "编辑自动化", "", onBack = onBack, right = {
            TextButton(enabled = !busy && name.trim().isNotEmpty() && actDevice.isNotEmpty(), onClick = {
                busy = true
                scope.launch {
                    try {
                        val trig = JSONObject().apply {
                            put("type", trigger)
                            if (trigger == "time") {
                                put("at", at)
                                val days = org.json.JSONArray()
                                (auto?.triggerDays ?: emptyList()).forEach { days.put(it) }
                                put("days", days)
                            } else {
                                put("deviceId", condDevice)
                                put("state", condState)
                                put("delaySec", delaySec.toIntOrNull() ?: 0)
                            }
                        }
                        val act = JSONObject().apply {
                            put("deviceId", actDevice)
                            put("command", actCmd)
                        }
                        val body = JSONObject().apply {
                            put("name", name.trim())
                            put("enabled", auto?.enabled ?: true)
                            put("trigger", trig)
                            put("action", act)
                        }.toString()
                        val method = if (auto == null) "POST" else "PUT"
                        val path = if (auto == null) "/api/automations" else "/api/automations/${auto.id}"
                        withContext(Dispatchers.IO) { Api.request(method, path, body) }
                        state.refresh()
                        state.toast(if (auto == null) "已添加" else "已保存")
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
                Column(Modifier.padding(12.dp)) { Field("自动化名称", name, { name = it }, "早上开灯") }
            }
            Spacer(Modifier.height(10.dp))
            Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    Text("触发方式", fontSize = 12.5.sp, color = C.muted)
                    Row {
                        SegBtn("定时", trigger == "time") { trigger = "time" }
                        Spacer(Modifier.width(8.dp))
                        SegBtn("某设备状态变化", trigger == "condition") { trigger = "condition" }
                    }
                    if (trigger == "time") {
                        Field("时间（HH:MM）", at, { at = it }, "07:30")
                        Text("不选星期表示每天执行", color = C.muted, fontSize = 11.5.sp)
                    } else {
                        PickerRow("触发设备", deviceName(condDevice)) { picker = "cond" }
                        Row {
                            SegBtn("变为已打开", condState == "on") { condState = "on" }
                            Spacer(Modifier.width(8.dp))
                            SegBtn("变为已关闭", condState == "off") { condState = "off" }
                        }
                        Field("延迟秒数", delaySec, { delaySec = it }, "0")
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    Text("执行动作", fontSize = 12.5.sp, color = C.muted)
                    PickerRow("目标设备", deviceName(actDevice)) { picker = "act" }
                    Row {
                        SegBtn("打开", actCmd == "on") { actCmd = "on" }
                        Spacer(Modifier.width(8.dp))
                        SegBtn("关闭", actCmd == "off") { actCmd = "off" }
                        Spacer(Modifier.width(8.dp))
                        SegBtn("切换", actCmd == "toggle") { actCmd = "toggle" }
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }

    if (picker.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = { picker = "" },
            confirmButton = { TextButton(onClick = { picker = "" }) { Text("取消") } },
            title = { Text("选择设备") },
            text = {
                Column {
                    for (d in state.devices) {
                        Text(
                            d.name,
                            fontSize = 14.sp,
                            color = C.text,
                            modifier = Modifier.fillMaxWidth().clickable {
                                if (picker == "cond") condDevice = d.id else actDevice = d.id
                                picker = ""
                            }.padding(vertical = 10.dp)
                        )
                    }
                }
            }
        )
    }
}

@Composable
fun PickerRow(label: String, value: String, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable { onClick() }.padding(vertical = 10.dp)) {
        Text(label, fontSize = 12.5.sp, color = C.muted)
        Text(value, fontSize = 14.sp, color = C.text)
    }
    HorizontalDivider(color = C.line, thickness = 0.7.dp)
}
