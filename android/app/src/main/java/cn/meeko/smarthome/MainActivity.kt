package cn.meeko.smarthome

import android.content.Context
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateListOf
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/* ================= 颜色 ================= */

object C {
    val bg = Color(0xFFF5F6F8)
    val card = Color.White
    val text = Color(0xFF1D2129)
    val muted = Color(0xFF8A919C)
    val line = Color(0x14000000)
    val green = Color(0xFF10A05A)
    val red = Color(0xFFE0453C)
    val blue = Color(0xFF2B6CF6)
    val grey = Color(0xFFF2F3F6)
}

@Composable
fun AppTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = C.blue,
            background = C.bg,
            surface = C.card,
            onSurface = C.text
        ),
        content = content
    )
}

/* ================= 页面栈 ================= */

sealed class Screen {
    object List : Screen()
    object Auto : Screen()
    object Me : Screen()
    data class Ev(val id: String) : Screen()
    data class History(val id: String) : Screen()
    data class DeviceForm(val id: String?) : Screen()
    object DeviceManage : Screen()
    object AutoManage : Screen()
    data class AutoForm(val id: String?) : Screen()
    object Logs : Screen()
    object ApiDoc : Screen()
    object ChangePwd : Screen()
    object About : Screen()
}

/* ================= 全局状态 ================= */

class AppState(val ctx: Context) {
    var devices by mutableStateOf<List<Device>>(emptyList())
    var autos by mutableStateOf<List<Auto>>(emptyList())
    var brokers by mutableStateOf<List<Broker>>(emptyList())
    var version by mutableStateOf("")
    var retainDays by mutableStateOf(30)
    var authed by mutableStateOf(false)
    var msg by mutableStateOf("")
    var busy by mutableStateOf(false)

    fun toast(t: String) {
        msg = t
    }

    suspend fun refresh(allowRetry: Boolean = true) {
        try {
            val r = withContext(Dispatchers.IO) { Api.request("GET", "/api/bootstrap") }
            val dv = Api.parseDevices(r.optJSONArray("devices") ?: org.json.JSONArray())
            val au = Api.parseAutoList(r.optJSONArray("automations") ?: org.json.JSONArray())
            val br = (r.optJSONArray("brokers") ?: org.json.JSONArray()).let { arr ->
                (0 until arr.length()).map { Api.parseBroker(arr.getJSONObject(it)) }
            }
            // 数据没变就不写状态，避免每 3 秒整页重组导致卡顿
            if (dv != devices) devices = dv
            if (au != autos) autos = au
            if (br != brokers) brokers = br
            version = r.optString("version", "")
            retainDays = r.optInt("retainDays", 30)
            authed = true
        } catch (e: ApiError) {
            if (e.code == 401) {
                val savedUser = Prefs.username()
                val savedPwd = Prefs.password()
                if (allowRetry && Api.base.isNotEmpty() && savedUser.isNotEmpty() && savedPwd.isNotEmpty()) {
                    try {
                        val r = withContext(Dispatchers.IO) { Api.login(savedUser, savedPwd) }
                        Prefs.setToken(r.optString("token", ""))
                        refresh(false)
                    } catch (_: Exception) {
                        authed = false
                    }
                } else {
                    authed = false
                }
            } else if (e.code == 0) {
                toast(e.message ?: "网络异常")
            }
        } catch (_: Exception) {
        }
    }

    suspend fun command(d: Device, cmd: String): Boolean {
        return try {
            withContext(Dispatchers.IO) {
                Api.request("POST", "/api/devices/${d.id}/command", JSONObject().put("command", cmd).toString())
            }
            toast(if (cmd == "on") "已发送打开指令" else "已发送关闭指令")
            refresh()
            true
        } catch (e: Exception) {
            toast(e.message ?: "操作失败")
            false
        }
    }
}

/* ================= Activity ================= */

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        Ota.cleanupInstalled(this)
        setContent {
            AppTheme { AppRoot() }
        }
    }
}

@Composable
fun AppRoot() {
    val ctx = LocalContext.current
    val state = remember { AppState(ctx) }
    val scope = rememberCoroutineScope()
    val stack = remember { mutableStateListOf<Screen>() }
    var tab by remember { mutableStateOf(0) }

    // 首次进来先校验一次登录态
    LaunchedEffect(Unit) {
        if (Api.token.isNotEmpty() && Api.base.isNotEmpty()) {
            state.refresh()
        }
    }

    // 列表页 3 秒轮询；进入子页面时暂停，避免无谓刷屏和卡顿
    LaunchedEffect(Unit) {
        while (true) {
            if (state.authed && stack.isEmpty()) state.refresh()
            delay(3000)
        }
    }

    if (!state.authed) {
        LoginScreen(state) {
            state.authed = true
            scope.launch { state.refresh() }
        }
        return
    }

    val cur = stack.lastOrNull()
    BackHandler(enabled = stack.isNotEmpty()) { stack.removeAt(stack.lastIndex) }

    Scaffold(
        containerColor = C.bg,
        bottomBar = {
            if (cur == null) BottomBar(tab) { tab = it }
        }
    ) { pad ->
        Box(Modifier.padding(pad).fillMaxSize()) {
            when (cur) {
                null -> when (tab) {
                    0 -> ListScreen(state, onOpenEv = { stack.add(Screen.Ev(it)) }, onHistory = { stack.add(Screen.History(it)) })
                    1 -> AutoScreen(state)
                    else -> MeScreen(
                        state,
                        onDeviceManage = { stack.add(Screen.DeviceManage) },
                        onAutomations = { stack.add(Screen.AutoManage) },
                        onLogs = { stack.add(Screen.Logs) },
                        onApiDoc = { stack.add(Screen.ApiDoc) },
                        onChangePwd = { stack.add(Screen.ChangePwd) },
                        onAbout = { stack.add(Screen.About) },
                        onLogout = {
                            scope.launch {
                                Api.logout()
                                Prefs.clear()
                                stack.clear()
                                state.authed = false
                            }
                        }
                    )
                }
                is Screen.Ev -> EvScreen(state, cur.id) { stack.removeAt(stack.lastIndex) }
                is Screen.History -> HistoryScreen(state, cur.id) { stack.removeAt(stack.lastIndex) }
                Screen.DeviceManage -> DeviceManageScreen(state, onBack = { stack.removeAt(stack.lastIndex) }, onAdd = { stack.add(Screen.DeviceForm(null)) }, onEdit = { stack.add(Screen.DeviceForm(it)) })
                is Screen.DeviceForm -> DeviceFormScreen(state, cur.id) { stack.removeAt(stack.lastIndex) }
                Screen.AutoManage -> AutoManageScreen(
                    state,
                    onBack = { stack.removeAt(stack.lastIndex) },
                    onAdd = { stack.add(Screen.AutoForm(null)) },
                    onEdit = { stack.add(Screen.AutoForm(it)) }
                )
                is Screen.AutoForm -> AutoFormScreen(state, state.autos.find { it.id == cur.id }) { stack.removeAt(stack.lastIndex) }
                Screen.Logs -> LogsScreen(state) { stack.removeAt(stack.lastIndex) }
                Screen.ApiDoc -> ApiDocScreen { stack.removeAt(stack.lastIndex) }
                Screen.ChangePwd -> ChangePwdScreen(state) { stack.removeAt(stack.lastIndex) }
                Screen.About -> AboutScreen(state) { stack.removeAt(stack.lastIndex) }
                else -> {}
            }
        }
    }

    if (state.msg.isNotEmpty()) {
        LaunchedEffect(state.msg) {
            delay(2200)
            state.msg = ""
        }
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
            Surface(color = Color(0xE620242B), shape = RoundedCornerShape(22.dp), modifier = Modifier.padding(bottom = 92.dp)) {
                Text(state.msg, color = Color.White, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp))
            }
        }
    }
}

@Composable
fun BottomBar(tab: Int, onTab: (Int) -> Unit) {
    Surface(color = Color.White, shadowElevation = 8.dp) {
        Row(
            Modifier.fillMaxWidth().navigationBarsPadding().height(42.dp)
        ) {
            TabItem(Modifier.weight(1f), "列表", tab == 0) { onTab(0) }
            TabItem(Modifier.weight(1f), "自动化", tab == 1) { onTab(1) }
            TabItem(Modifier.weight(1f), "我的", tab == 2) { onTab(2) }
        }
    }
}

@Composable
fun TabItem(modifier: Modifier, label: String, active: Boolean, onClick: () -> Unit) {
    Box(
        modifier
            .fillMaxHeight()
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Text(label, color = if (active) C.blue else C.muted, fontSize = 13.5.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
    }
}

/* ================= 登录 ================= */

@Composable
fun LoginScreen(state: AppState, onOk: () -> Unit) {
    var base by remember { mutableStateOf(Api.base.ifEmpty { "http://127.0.0.1:9988" }) }
    var username by remember { mutableStateOf(Prefs.username()) }
    var pwd by remember { mutableStateOf(Prefs.password()) }
    var remember by remember { mutableStateOf(Prefs.rememberPassword()) }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()

    Column(Modifier.fillMaxSize().statusBarsPadding().padding(24.dp), verticalArrangement = Arrangement.Center) {
        Text("手机控车", fontSize = 26.sp, fontWeight = FontWeight.Bold, color = C.text)
        Spacer(Modifier.height(6.dp))
        Text("输入服务器地址、账号和密码", color = C.muted, fontSize = 13.sp)
        Spacer(Modifier.height(22.dp))
        OutlinedTextField(base, { base = it }, label = { Text("服务器地址") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(username, { username = it }, label = { Text("账号") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(pwd, { pwd = it }, label = { Text("密码") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = remember, onCheckedChange = { remember = it })
            Text("记住密码", color = C.muted, fontSize = 13.sp)
        }
        if (err.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            Text(err, color = C.red, fontSize = 12.5.sp)
        }
        Spacer(Modifier.height(20.dp))
        Button(
            onClick = {
                val b = base.trim()
                if (b.isEmpty()) { err = "请填写服务器地址"; return@Button }
                if (username.trim().isEmpty()) { err = "请填写账号"; return@Button }
                if (pwd.isEmpty()) { err = "请填写密码"; return@Button }
                if (!b.startsWith("http://") && !b.startsWith("https://")) {
                    err = "地址要以 http:// 或 https:// 开头"
                    return@Button
                }
                busy = true
                err = ""
                Api.base = b.trimEnd('/')
                scope.launch {
                    try {
                        val r = withContext(Dispatchers.IO) { Api.login(username, pwd) }
                        Prefs.setBase(b)
                        Prefs.setToken(r.optString("token", ""))
                        Prefs.setUsername(username.trim())
                        Prefs.setRememberPassword(remember)
                        if (remember) Prefs.setPassword(pwd) else Prefs.clearPassword()
                        busy = false
                        onOk()
                    } catch (e: Exception) {
                        busy = false
                        err = e.message ?: "连接失败"
                    }
                }
            },
            enabled = !busy,
            modifier = Modifier.fillMaxWidth().height(46.dp),
            shape = RoundedCornerShape(12.dp)
        ) { Text(if (busy) "连接中…" else "进入", fontSize = 15.sp) }
    }
}

/* ================= 列表 ================= */

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ListScreen(state: AppState, onOpenEv: (String) -> Unit, onHistory: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 14.dp)) {
        Spacer(Modifier.height(8.dp))
        Text("列表", fontSize = 26.sp, fontWeight = FontWeight.Bold, color = C.text)
        Spacer(Modifier.height(2.dp))
        val onCount = state.devices.count { it.online }
        Text("MQTT 已连接 $onCount/${state.devices.size} · 长按设备名看记录/车辆", color = C.muted, fontSize = 12.5.sp)
        Spacer(Modifier.height(8.dp))
        if (state.devices.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("还没有设备，去「我的」里添加", color = C.muted)
            }
            return
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            items(state.devices, key = { it.id }) { d ->
                DeviceRow(d, state, scope, onOpenEv, onHistory)
            }
            item { Spacer(Modifier.height(14.dp)) }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DeviceRow(d: Device, state: AppState, scope: kotlinx.coroutines.CoroutineScope, onOpenEv: (String) -> Unit, onHistory: (String) -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(
                Modifier.weight(1f).combinedClickable(
                    onClick = { if (d.kind == "ev") onOpenEv(d.id) else onHistory(d.id) },
                    onLongClick = { if (d.kind == "ev") onOpenEv(d.id) else onHistory(d.id) }
                )
            ) {
                Text(
                    d.name,
                    color = if (d.online) C.green else C.red,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    if (d.kind == "ev") "电动车 · ${d.evMachineNo}" else (d.stateTopic.ifEmpty { "未设置主题" }),
                    color = C.muted,
                    fontSize = 10.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Text(
                when (d.state) {
                    "on" -> "已打开"
                    "off" -> "已关闭"
                    else -> if (d.online) "状态未知" else "离线"
                },
                color = when (d.state) {
                    "on" -> C.green
                    "off" -> C.red
                    else -> C.muted
                },
                fontSize = 11.5.sp,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(when (d.state) { "on" -> Color(0x1410A05A); "off" -> Color(0x14E0453C); else -> C.grey })
                    .padding(horizontal = 7.dp, vertical = 3.dp)
            )
            Spacer(Modifier.width(6.dp))
            OutlinedButton(
                onClick = { scope.launch { state.command(d, "on") } },
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.height(32.dp),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp)
            ) { Text("开", fontSize = 13.sp, color = C.text) }
            Spacer(Modifier.width(4.dp))
            Button(
                onClick = { scope.launch { state.command(d, "off") } },
                colors = ButtonDefaults.buttonColors(containerColor = C.red),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.height(32.dp),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp)
            ) { Text("关", fontSize = 13.sp) }
        }
    }
}

/* ================= 通用小组件 ================= */

@Composable
fun PageHeader(title: String, sub: String, onBack: (() -> Unit)? = null, right: (@Composable () -> Unit)? = null) {
    Column(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 14.dp)) {
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (onBack != null) {
                TextButton(onClick = onBack) { Text("返回", color = C.blue) }
                Spacer(Modifier.width(4.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(title, fontSize = 22.sp, fontWeight = FontWeight.Bold, color = C.text)
                if (sub.isNotEmpty()) Text(sub, color = C.muted, fontSize = 12.5.sp)
            }
            right?.invoke()
        }
        Spacer(Modifier.height(8.dp))
    }
}

fun fmtTime(ms: Long): String {
    if (ms <= 0) return "-"
    val fmt = java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.CHINA)
    return fmt.format(java.util.Date(ms))
}
