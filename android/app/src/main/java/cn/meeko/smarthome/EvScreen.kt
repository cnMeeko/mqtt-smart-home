package cn.meeko.smarthome

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.Canvas
import androidx.compose.ui.text.font.FontWeight
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.tan

/* ================= 电动车车辆页 ================= */

@Composable
fun EvScreen(state: AppState, id: String, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var ev by remember { mutableStateOf(EvInfo("idle", "", "", null, false, null, null, null, null, null, null, "", "")) }
    var busy by remember { mutableStateOf("") }
    val dev = state.devices.find { it.id == id }

    suspend fun load() {
        try {
            val r = withContext(Dispatchers.IO) { Api.request("GET", "/api/devices/$id/ev") }
            ev = Api.parseEv(r.optJSONObject("ev"))
        } catch (_: Exception) {
        }
    }

    LaunchedEffect(id) {
        while (true) {
            load()
            delay(5000)
        }
    }

    Column(Modifier.fillMaxSize()) {
        PageHeader(dev?.name ?: "电动车", "车辆编号 ${ev.machineNo.ifEmpty { dev?.evMachineNo ?: "-" }}", onBack = onBack)

        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            EvBtn("📢", "寻车", busy == "find", Modifier.weight(1f)) {
                busy = "find"
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) { Api.request("POST", "/api/devices/$id/ev/command", JSONObject().put("action", "find").toString()) }
                        state.toast("已下发寻车")
                        delay(1200)
                        load()
                    } catch (e: Exception) {
                        state.toast(e.message ?: "寻车失败")
                    }
                    busy = ""
                }
            }
            EvBtn("🔒", "鞍座锁", busy == "saddleLock", Modifier.weight(1f)) {
                busy = "saddleLock"
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) { Api.request("POST", "/api/devices/$id/ev/command", JSONObject().put("action", "saddleLock").toString()) }
                        state.toast("已下发鞍座锁")
                        delay(1200)
                        load()
                    } catch (e: Exception) {
                        state.toast(e.message ?: "操作失败")
                    }
                    busy = ""
                }
            }
        }

        Spacer(Modifier.height(10.dp))

        Box(Modifier.fillMaxWidth().padding(horizontal = 14.dp).height(280.dp).clip(RoundedCornerShape(14.dp)).background(Color(0xFFE8EAEE))) {
            TileMap(ev.lat, ev.lon, Modifier.fillMaxSize())
            if (ev.lat == null || ev.lon == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("暂无定位", color = C.muted, fontSize = 13.sp)
                }
            }
        }

        Spacer(Modifier.height(10.dp))

        Card(colors = CardDefaults.cardColors(containerColor = C.card), shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp)) {
            Column(Modifier.padding(horizontal = 14.dp, vertical = 6.dp)) {
                Kv("后台状态", when (ev.status) {
                    "connected" -> "已连接"
                    "connecting" -> "连接中"
                    "error" -> "连接失败"
                    "idle" -> "未启动"
                    else -> ev.status
                })
                Kv("车辆状态", if (ev.online) "在线" else "离线")
                Kv("启动", if (ev.start == true) "已启动" else "未启动")
                Kv("车锁", if (ev.lock == true) "已加锁" else "已解锁")
                Kv("鞍座", when (ev.saddle) {
                    true -> "已上锁"
                    false -> "已开锁"
                    else -> "-"
                })
                Kv("电量", ev.soc?.let { "$it%" } ?: "-")
                Kv("位置", ev.address.ifEmpty { if (ev.lat != null && ev.lon != null) "%.5f, %.5f".format(ev.lat, ev.lon) else "-" })
                Kv("定位时间", ev.posDt.ifEmpty { "-" })
                if (ev.error.isNotEmpty()) Kv("错误", ev.error)
            }
        }
        Spacer(Modifier.height(14.dp))
        Text("「寻车」会让车辆响铃；「鞍座锁」下发鞍座上锁。列表页的「开」= 启动，「关」= 加锁。", color = C.muted, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 14.dp))
    }
}

@Composable
fun EvBtn(icon: String, label: String, busy: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Card(
        colors = CardDefaults.cardColors(containerColor = C.card),
        shape = RoundedCornerShape(14.dp),
        modifier = modifier
    ) {
        Column(
            Modifier.fillMaxWidth().padding(vertical = 14.dp).pointerInput(busy) { },
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            TextButton(onClick = onClick, enabled = !busy) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(icon, fontSize = 22.sp)
                    Text(if (busy) "下发中…" else label, fontSize = 15.sp, color = C.text, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

/* ================= 瓦片地图 ================= */

private val tileCache = HashMap<String, ImageBitmap>()

private fun fetchTile(key: String): ImageBitmap? {
    val parts = key.split(",")
    if (parts.size < 3) return null
    val x = parts[0].toIntOrNull() ?: return null
    val y = parts[1].toIntOrNull() ?: return null
    val z = parts[2].toIntOrNull() ?: return null
    val s = ((x + y) % 4) + 1
    val url = "https://webrd0$s.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=$x&y=$y&z=$z"
    return try {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.setRequestProperty("User-Agent", "Mozilla/5.0")
        conn.connectTimeout = 8000
        conn.readTimeout = 8000
        if (conn.responseCode !in 200..299) return null
        val bytes = conn.inputStream.use { it.readBytes() }
        android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
    } catch (_: Exception) {
        null
    }
}

@Composable
fun TileMap(lat: Double?, lon: Double?, modifier: Modifier = Modifier) {
    if (lat == null || lon == null) {
        Box(modifier)
        return
    }
    val z = 16
    val n = 2.0.pow(z)
    val tx = (lon + 180.0) / 360.0 * n
    val latRad = Math.toRadians(lat)
    val ty = (1.0 - ln(tan(latRad) + 1.0 / cos(latRad)) / PI) / 2.0 * n

    var size by remember { mutableStateOf(Size.Zero) }
    var offX by remember(lat, lon) { mutableStateOf(0f) }
    var offY by remember(lat, lon) { mutableStateOf(0f) }
    val scope = rememberCoroutineScope()
    var tick by remember { mutableStateOf(0) }
    val images = remember { mutableStateMapOf<String, ImageBitmap>() }

    val needed = remember(size, offX, offY, tick) {
        if (size.width <= 0f) emptyList() else {
            val cx = ((tx - floor(tx)) + floor(tx)) * 256.0
            val cy = ty * 256.0
            val x0 = cx - size.width / 2.0 - offX
            val x1 = cx + size.width / 2.0 - offX
            val y0 = cy - size.height / 2.0 - offY
            val y1 = cy + size.height / 2.0 - offY
            val list = ArrayList<String>()
            var ix = floor(x0 / 256.0).toInt()
            var iy: Int
            while (ix <= floor(x1 / 256.0).toInt()) {
                iy = floor(y0 / 256.0).toInt()
                while (iy <= floor(y1 / 256.0).toInt()) {
                    list.add("$ix,$iy,$z")
                    iy++
                }
                ix++
            }
            list
        }
    }

    LaunchedEffect(needed) {
        val missing = needed.filter { !images.containsKey(it) }
        if (missing.isEmpty()) return@LaunchedEffect
        val got = withContext(Dispatchers.IO) {
            missing.mapNotNull { k ->
                val img = tileCache[k] ?: fetchTile(k)
                if (img != null) {
                    tileCache[k] = img
                    k to img
                } else null
            }
        }
        got.forEach { images[it.first] = it.second }
    }

    val cxWorld = tx * 256.0
    val cyWorld = ty * 256.0

    Canvas(
        modifier = modifier
            .onSizeChanged { size = Size(it.width.toFloat(), it.height.toFloat()); tick++ }
            .pointerInput(Unit) {
                detectDragGestures { change, drag ->
                    change.consume()
                    offX += drag.x
                    offY += drag.y
                }
            }
    ) {
        for ((key, img) in images) {
            val p = key.split(",")
            val ix = p[0].toIntOrNull() ?: continue
            val iy = p[1].toIntOrNull() ?: continue
            val sx = (ix * 256.0 - cxWorld + size.width / 2.0 + offX)
            val sy = (iy * 256.0 - cyWorld + size.height / 2.0 + offY)
            drawImage(
                image = img,
                srcOffset = IntOffset.Zero,
                srcSize = IntSize(img.width, img.height),
                dstOffset = IntOffset(sx.roundToInt(), sy.roundToInt()),
                dstSize = IntSize(256, 256)
            )
        }
        val markerX = size.width / 2f + offX
        val markerY = size.height / 2f + offY
        val pinPath = Path().apply {
            moveTo(markerX - 10f, markerY + 2f)
            lineTo(markerX, markerY + 23f)
            lineTo(markerX + 10f, markerY + 2f)
            close()
        }
        drawPath(pinPath, Color(0xFF2B6CF6))
        drawCircle(color = Color.White, radius = 13f, center = Offset(markerX, markerY - 5f))
        drawCircle(color = Color(0xFF2B6CF6), radius = 7f, center = Offset(markerX, markerY - 5f))
    }
}

/* ================= 执行记录 ================= */

@Composable
fun HistoryScreen(state: AppState, id: String, onBack: () -> Unit) {
    var items by remember { mutableStateOf<List<HistoryItem>>(emptyList()) }
    var dev by remember { mutableStateOf<Device?>(null) }
    var loading by remember { mutableStateOf(true) }

    LaunchedEffect(id) {
        try {
            val r = withContext(Dispatchers.IO) { Api.history(id) }
            items = r.first
            dev = r.second
        } catch (_: Exception) {
        }
        loading = false
    }

    Column(Modifier.fillMaxSize()) {
        PageHeader("执行记录", (dev?.name ?: "") + " · 近 30 天", onBack = onBack)
        if (loading) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("加载中…", color = C.muted) }
            return@Column
        }
        if (items.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("还没有记录", color = C.muted) }
            return@Column
        }
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
            items(items.reversed(), key = { it.t.toString() + it.s }) { e ->
                Row(Modifier.fillMaxWidth().padding(vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(if (e.s == "on") "已打开" else "已关闭", color = if (e.s == "on") C.green else C.red, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        if (e.note.isNotEmpty()) Text(e.note, color = C.muted, fontSize = 11.5.sp)
                    }
                    Text(fmtTime(e.t), color = C.muted, fontSize = 11.5.sp)
                }
            }
        }
    }
}
