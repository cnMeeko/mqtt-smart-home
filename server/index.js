'use strict';

const express = require('express');
const path = require('path');
const os = require('os');
const EventsEmitter = require('events');

const { Store, RETAIN_DAYS } = require('./store');
const { MqttService } = require('./mqtt');
const { EvService } = require('./ev');
const { AutomationEngine, nextTimeRun, DAY_NAMES } = require('./automation');
const { LogBook } = require('./log');

const pkg = require('../package.json');
const APP_VERSION = process.env.APP_VERSION || pkg.version;
const BUILD_REVISION = process.env.BUILD_REVISION || '';
const GH_REPO = process.env.UPDATE_REPO || 'cnMeeko/mqtt-smart-home';
const ACCESS_PASSWORD = process.env.ACCESS_PASSWORD || '';
const PORT = Number(process.env.PORT) || 8080;

const store = new Store();
store.init();
const bus = new EventsEmitter();
bus.setMaxListeners(50);

const logBook = new LogBook(store, bus);
logBook.init();

const mqttService = new MqttService(store, bus);
const evService = new EvService(store, bus);
// 自动化下发时按设备类型分流：MQTT 设备走 MQTT，电动车设备走电动车后台
const commander = {
  command(device, cmd, source, note) {
    if (device && device.kind === 'ev') return evService.command(device, cmd, source, note);
    return mqttService.command(device, cmd, source, note);
  },
};
const engine = new AutomationEngine(store, commander, bus);

// 状态变化 → 条件型自动化
bus.on('event', (e) => {
  if (e.type === 'device' && e.src !== 'automation') {
    engine.onDeviceState(e.id, e.state);
  }
});

mqttService.start();
evService.start();
engine.start();

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

// 轻量访问口令（口令可在 App 内修改，存 data/auth.json，优先于环境变量）
function currentPassword() {
  return store.getPassword();
}

app.use((req, res, next) => {
  const pwd = currentPassword();
  if (!pwd) return next();
  if (!req.path.startsWith('/api')) return next();
  if (req.path === '/api/auth') return next();
  const token = req.get('x-token') || req.query.token;
  if (token === pwd) return next();
  return res.status(401).json({ error: '未授权', needAuth: true });
});

app.get('/api/auth', (req, res) => {
  const pwd = currentPassword();
  const token = req.get('x-token') || req.query.token;
  res.json({ ok: true, needAuth: !!pwd, authorized: !pwd || token === pwd });
});

// 修改访问口令（旧口令 + 新口令 + 确认新口令）
app.post('/api/auth/password', (req, res) => {
  const body = req.body || {};
  const oldPassword = String(body.oldPassword || '');
  const newPassword = String(body.newPassword || '');
  const confirmPassword = String(body.confirmPassword || body.newPassword || '');
  const pwd = currentPassword();
  if (pwd && oldPassword !== pwd) return bad(res, '旧口令不正确', 400);
  if (newPassword.trim().length < 4) return bad(res, '新口令至少 4 位');
  if (newPassword.length > 64) return bad(res, '新口令最多 64 位');
  if (newPassword !== confirmPassword) return bad(res, '两次输入的新口令不一致');
  try {
    store.setPassword(newPassword);
    logBook.add('system', '访问口令已修改');
    res.json({ ok: true, password: newPassword });
  } catch (e) {
    return bad(res, e.message, 500);
  }
});

// ---------------- SSE ----------------
const sseClients = new Set();
bus.on('event', (e) => {
  const data = `data: ${JSON.stringify(e)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch (_) {}
  }
});

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  res.write(`data: ${JSON.stringify({ type: 'hello', at: Date.now() })}\n\n`);
  sseClients.add(res);
  const keep = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (_) {}
  }, 25000);
  req.on('close', () => {
    clearInterval(keep);
    sseClients.delete(res);
  });
});

// ---------------- helpers ----------------
function linkStatus(broker) {
  if (!broker) return 'unknown';
  const link = mqttService.linkOf(broker.id);
  const st = link ? link.snapshot().status : broker.status;
  return (typeof st === 'string' ? st : (st && st.status)) || 'unknown';
}

function decorateDevice(d) {
  // 电动车设备：这台设备自己的后台会话登录成功且在轮询中 = 已连接（绿）
  if (d.kind === 'ev') {
    const ev = evService.snapshotOf(d.id);
    const st = ev ? ev.status : 'idle';
    return Object.assign({}, d, {
      online: st === 'connected',
      brokerStatus: st,
      brokerName: '',
      brokerHost: '电动车后台',
      evStatus: st,
      evError: (ev && ev.error) || '',
      ev: ev || null,
    });
  }
  const broker = store.brokerOfDevice(d);
  const timeout = ((broker && broker.enabled ? broker.offlineTimeoutSec : 180) || 180) * 1000;
  // 每台设备独立连接：连接在=在线（绿），连接断开/报错=离线（红）；最近有消息也算在线
  const linked = linkStatus(broker) === 'connected';
  const online = linked || (d.lastSeen > 0 && Date.now() - d.lastSeen <= timeout);
  return Object.assign({}, d, {
    online,
    brokerStatus: linkStatus(broker),
    brokerName: broker ? broker.name : '',
    brokerHost: broker ? `${broker.host}:${broker.port}` : '',
    kind: 'mqtt',
  });
}

function allDevices() {
  // 按设备自己的排序值（order）输出，列表顺序与「设备管理」里排的一致
  return store.devices.slice().map(decorateDevice);
}

function allAutomations() {
  return store.automations.map((a) => Object.assign({}, a, { triggerText: describeTrigger(a), actionText: describeAction(a) })).sort((a, b) => a.createdAt - b.createdAt);
}

function describeTrigger(a) {
  const t = a.trigger;
  if (t.type === 'time') {
    const days = Array.isArray(t.days) && t.days.length ? t.days.map((d) => DAY_NAMES[d]).join(' ') : '每天';
    return `定时 ${t.at}（${days}）`;
  }
  if (t.type === 'countdown') {
    const s = t.seconds;
    const human = s >= 3600 ? `${(s / 3600).toFixed(s % 3600 ? 1 : 0)} 小时` : s >= 60 ? `${Math.round(s / 60)} 分钟` : `${s} 秒`;
    return `倒计时 ${human}${t.repeat ? '（循环）' : '（一次）'}`;
  }
  const dev = store.getDevice(t.deviceId);
  const stateTxt = t.state === 'on' ? '已打开' : '已关闭';
  return `当「${dev ? dev.name : '未知设备'}」${stateTxt}${t.delaySec ? `，延迟 ${t.delaySec}s` : ''}`;
}

function describeAction(a) {
  const dev = store.getDevice(a.action.deviceId);
  const map = { on: '打开', off: '关闭', toggle: '切换' };
  return `${map[a.action.command] || '打开'}「${dev ? dev.name : '未知设备'}」`;
}

function bad(res, msg, code = 400) {
  return res.status(code).json({ error: msg });
}

// ---------------- bootstrap ----------------
app.get('/api/bootstrap', (req, res) => {
  res.json({
    brokers: brokerList(),
    devices: allDevices(),
    automations: allAutomations(),
    mqtt: mqttService.snapshot(),
    version: APP_VERSION,
    retainDays: RETAIN_DAYS,
    serverNow: Date.now(),
    authRequired: !!ACCESS_PASSWORD,
  });
});

app.get('/api/logs', (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  res.json({ logs: logBook.list(limit), total: logBook.entries.length });
});

app.get('/api/status', (req, res) => {
  res.json({
    mqtt: mqttService.snapshot(),
    devices: allDevices(),
    automations: allAutomations(),
    version: APP_VERSION,
    uptime: Math.round(process.uptime()),
    retainDays: RETAIN_DAYS,
  });
});

// ---------------- brokers（每台设备可以挂到不同的 MQTT 服务器） ----------------
function brokerList() {
  return store.brokers.map((b) => {
    const link = mqttService.linkOf(b.id);
    return Object.assign({}, b, {
      status: link ? link.snapshot() : { status: 'idle', error: '', msgCount: 0, url: '' },
      deviceCount: store.devices.filter((d) => d.brokerId === b.id).length,
    });
  });
}

app.get('/api/brokers', (req, res) => res.json({ brokers: brokerList(), mqtt: mqttService.snapshot() }));

app.post('/api/brokers', (req, res) => {
  const body = req.body || {};
  if (!String(body.host || '').trim()) return bad(res, '请填写服务器地址');
  try {
    const b = store.addBroker(body);
    mqttService.reconfigureBroker(b.id);
    res.json({ broker: brokerList().find((x) => x.id === b.id), mqtt: mqttService.snapshot() });
  } catch (e) {
    return bad(res, e.message);
  }
});

app.put('/api/brokers/:id', (req, res) => {
  const body = req.body || {};
  if ('host' in body && !String(body.host || '').trim()) return bad(res, '请填写服务器地址');
  const b = store.updateBroker(req.params.id, body);
  if (!b) return bad(res, '服务器不存在', 404);
  mqttService.reconfigureBroker(b.id);
  res.json({ broker: brokerList().find((x) => x.id === b.id), mqtt: mqttService.snapshot() });
});

app.delete('/api/brokers/:id', (req, res) => {
  const r = store.deleteBroker(req.params.id);
  if (!r.ok) return bad(res, r.error || '删除失败');
  mqttService.syncLinks();
  mqttService.stop();
  setTimeout(() => mqttService.start(), 200);
  res.json({ ok: true, mqtt: mqttService.snapshot() });
});

app.post('/api/brokers/:id/reconnect', (req, res) => {
  if (!store.getBroker(req.params.id)) return bad(res, '服务器不存在', 404);
  mqttService.reconfigureBroker(req.params.id);
  res.json({ mqtt: mqttService.snapshot() });
});

// 旧版单服务器接口（保留兼容，操作第一台）
app.put('/api/config', (req, res) => {
  const first = store.brokers[0];
  if (!first) return bad(res, '没有可用的服务器');
  const next = store.updateBroker(first.id, req.body || {});
  mqttService.reconfigureBroker(first.id);
  res.json({ config: next, brokers: store.brokers, mqtt: mqttService.snapshot() });
});

app.post('/api/mqtt/reconnect', (req, res) => {
  mqttService.reconfigure();
  res.json({ mqtt: mqttService.snapshot() });
});

// ---------------- devices ----------------
app.get('/api/devices', (req, res) => res.json({ devices: allDevices() }));

function brokerTakenBy(brokerId, selfId) {
  if (!brokerId) return null;
  return (store.devices || []).find((x) => x.brokerId === brokerId && x.id !== selfId) || null;
}

app.post('/api/devices', (req, res) => {
  const body = req.body || {};
  const kind = body.kind === 'ev' ? 'ev' : 'mqtt';
  if (!String(body.name || '').trim()) return bad(res, '设备名称不能为空');
  if (kind === 'ev') {
    if (!String(body.evAccount || '').trim()) return bad(res, '请填写电动车账号');
    if (!String(body.evPassword || '')) return bad(res, '请填写电动车密码');
  } else {
    if (!String(body.stateTopic || '').trim()) return bad(res, '状态主题不能为空');
    if (body.brokerId && !store.getBroker(body.brokerId)) return bad(res, '所选 MQTT 服务器不存在');
    const taken = brokerTakenBy(body.brokerId, null);
    if (taken) return bad(res, `这台服务器已被「${taken.name}」占用，每台设备必须用自己独立的服务器连接`);
  }
  const dev = store.addDevice(Object.assign({}, body, { kind }));
  if (kind === 'ev') {
    evService.syncLinks();
    const link = evService.linkOf(dev.id);
    if (link) link.start();
  }
  bus.emit('event', { type: 'devices' });
  res.json({ device: decorateDevice(dev) });
});

app.put('/api/devices/:id', (req, res) => {
  const body = req.body || {};
  const prev = store.getDevice(req.params.id);
  if (!prev) return bad(res, '设备不存在', 404);
  const kind = body.kind === 'ev' ? 'ev' : body.kind === 'mqtt' ? 'mqtt' : prev.kind || 'mqtt';
  if (kind === 'ev') {
    if (body.evAccount !== undefined && !String(body.evAccount || '').trim()) return bad(res, '请填写电动车账号');
    if (body.evPassword !== undefined && !String(body.evPassword || '')) return bad(res, '请填写电动车密码');
  } else {
    if (body.brokerId && !store.getBroker(body.brokerId)) return bad(res, '所选 MQTT 服务器不存在');
    const taken = brokerTakenBy(body.brokerId, req.params.id);
    if (taken) return bad(res, `这台服务器已被「${taken.name}」占用，每台设备必须用自己独立的服务器连接`);
  }
  const dev = store.updateDevice(req.params.id, Object.assign({}, body, { kind }));
  if (!dev) return bad(res, '设备不存在', 404);
  evService.syncLinks();
  if (kind === 'ev') {
    const link = evService.linkOf(dev.id);
    if (link && link.status === 'idle') link.start();
  }
  bus.emit('event', { type: 'devices' });
  res.json({ device: decorateDevice(dev) });
});

app.delete('/api/devices/:id', (req, res) => {
  const ok = store.deleteDevice(req.params.id);
  if (!ok) return bad(res, '设备不存在', 404);
  evService.syncLinks();
  brokerList();
  bus.emit('event', { type: 'devices' });
  res.json({ ok: true });
});

app.get('/api/devices/:id/history', (req, res) => {
  const dev = store.getDevice(req.params.id);
  if (!dev) return bad(res, '设备不存在', 404);
  const days = Math.min(RETAIN_DAYS, Math.max(1, Number(req.query.days) || RETAIN_DAYS));
  const events = store.readHistory(dev.id, days);
  res.json({
    device: decorateDevice(dev),
    events,
    retainDays: RETAIN_DAYS,
    stats: {
      total: events.length,
      on: events.filter((e) => e.s === 'on').length,
      off: events.filter((e) => e.s === 'off').length,
      lastEventAt: events.length ? events[events.length - 1].t : 0,
    },
  });
});

// 设备排序：上移 / 下移一位
app.post('/api/devices/:id/move', (req, res) => {
  const dir = String((req.body || {}).dir || '');
  if (dir !== 'up' && dir !== 'down') return bad(res, '排序方向不合法');
  if (!store.getDevice(req.params.id)) return bad(res, '设备不存在', 404);
  const list = store.moveDevice(req.params.id, dir);
  if (!list) return bad(res, '设备不存在', 404);
  bus.emit('event', { type: 'devices' });
  res.json({ ok: true, devices: allDevices() });
});

app.post('/api/devices/:id/command', async (req, res) => {
  const dev = store.getDevice(req.params.id);
  if (!dev) return bad(res, '设备不存在', 404);
  let command = String((req.body || {}).command || '');
  if (!['on', 'off', 'toggle'].includes(command)) return bad(res, '指令不合法');
  try {
    const result = await commander.command(dev, command, 'manual', '手机端操作');
    res.json({
      ok: true,
      state: result.state,
      action: result.action || '',
      device: decorateDevice(store.getDevice(dev.id)),
    });
  } catch (e) {
    return bad(res, e.message, 502);
  }
});

// ---------------- 电动车（智能电动车后台） ----------------
app.get('/api/devices/:id/ev', (req, res) => {
  const dev = store.getDevice(req.params.id);
  if (!dev) return bad(res, '设备不存在', 404);
  if (dev.kind !== 'ev') return bad(res, '这台设备不是电动车', 400);
  res.json({ device: decorateDevice(dev), ev: evService.snapshotOf(dev.id) });
});

app.post('/api/devices/:id/ev/command', async (req, res) => {
  const dev = store.getDevice(req.params.id);
  if (!dev) return bad(res, '设备不存在', 404);
  if (dev.kind !== 'ev') return bad(res, '这台设备不是电动车', 400);
  const action = String((req.body || {}).action || '');
  if (!['find', 'saddle', 'saddleLock', 'saddleUnlock', 'lock', 'unlock', 'start'].includes(action)) {
    return bad(res, '不支持的指令');
  }
  try {
    const result = await evService.command(dev, action, 'manual', '手机端操作');
    res.json({
      ok: true,
      action: result.action || '',
      ev: evService.snapshotOf(dev.id),
      device: decorateDevice(store.getDevice(dev.id)),
    });
  } catch (e) {
    return bad(res, e.message, 502);
  }
});

// ---------------- automations ----------------
app.get('/api/automations', (req, res) => res.json({ automations: allAutomations() }));

app.post('/api/automations', (req, res) => {
  const body = req.body || {};
  if (!String(body.name || '').trim()) return bad(res, '自动化名称不能为空');
  if (!String((body.action || {}).deviceId || '').trim()) return bad(res, '请选择要操作的设备');
  const a = store.addAutomation(body);
  engine.reschedule(a);
  store.save();
  bus.emit('event', { type: 'automations' });
  res.json({ automation: allAutomations().find((x) => x.id === a.id) });
});

app.put('/api/automations/:id', (req, res) => {
  const a = store.updateAutomation(req.params.id, req.body || {});
  if (!a) return bad(res, '自动化不存在', 404);
  engine.reschedule(a);
  store.save();
  bus.emit('event', { type: 'automations' });
  res.json({ automation: allAutomations().find((x) => x.id === a.id) });
});

app.post('/api/automations/:id/toggle', (req, res) => {
  const a = store.getAutomation(req.params.id);
  if (!a) return bad(res, '自动化不存在', 404);
  a.enabled = !a.enabled;
  engine.reschedule(a);
  store.save();
  bus.emit('event', { type: 'automations' });
  res.json({ automation: allAutomations().find((x) => x.id === a.id) });
});

app.post('/api/automations/:id/run', async (req, res) => {
  const a = store.getAutomation(req.params.id);
  if (!a) return bad(res, '自动化不存在', 404);
  try {
    await engine.run(a, 'manual');
    store.save();
    res.json({ ok: true, automation: allAutomations().find((x) => x.id === a.id) });
  } catch (e) {
    return bad(res, e.message, 502);
  }
});

app.delete('/api/automations/:id', (req, res) => {
  const ok = store.deleteAutomation(req.params.id);
  if (!ok) return bad(res, '自动化不存在', 404);
  bus.emit('event', { type: 'automations' });
  res.json({ ok: true });
});

// ---------------- system / OTA ----------------
app.get('/api/system', (req, res) => {
  const mem = process.memoryUsage();
  res.json({
    version: APP_VERSION,
    image: process.env.IMAGE_NAME || 'ghcr.io/cnMeeko/mqtt-smart-home:latest',
    node: process.version,
    uptime: Math.round(process.uptime()),
    startedAt: Date.now() - Math.round(process.uptime()) * 1000,
    host: os.hostname(),
    platform: `${process.platform}/${process.arch}`,
    memUsedMB: Math.round(mem.rss / 1048576),
    retainDays: RETAIN_DAYS,
    deviceCount: store.devices.length,
    automationCount: store.automations.length,
    brokerCount: store.brokers.length,
    mqtt: mqttService.snapshot(),
    updateRepo: GH_REPO,
  });
});

function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

const OTA_NOTE = 'Docker 部署下已启用 Watchtower 监控，镜像发布后约 5 分钟内自动拉取并重启完成升级';

function decodeXml(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// GitHub 的 atom 订阅源不需要 token、不受匿名 API 限流影响
async function fetchAtom(pathname) {
  const r = await fetch(`https://github.com/${GH_REPO}/${pathname}`, {
    headers: { 'User-Agent': 'mqtt-smart-home' },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`GitHub 返回 ${r.status}`);
  return r.text();
}

function parseAtom(xml) {
  const out = [];
  const re = /<entry>([\\s\\S]*?)<\\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const chunk = m[1];
    const id = (chunk.match(/<id>([^<]+)<\\/id>/) || [])[1] || '';
    const title = decodeXml((chunk.match(/<title>([^<]*)<\\/title>/) || [])[1] || '');
    const updated = (chunk.match(/<updated>([^<]+)<\\/updated>/) || [])[1] || '';
    const link = (chunk.match(/<link[^>]+href="([^"]+)"/) || [])[1] || '';
    const sha = (id.match(/Commit\\/([0-9a-f]{7,40})/) || [])[1] || '';
    const tag = (link.match(/\\/releases\\/tag\\/([^/]+)$/) || [])[1] || '';
    out.push({ sha, title, updated, link, tag });
  }
  return out;
}

app.get('/api/update/check', async (req, res) => {
  try {
    const commits = parseAtom(await fetchAtom('commits/main.atom'));
    const head = commits[0] || {};
    let release = null;
    try {
      const rels = parseAtom(await fetchAtom('releases.atom'));
      if (rels.length) {
        release = rels.find((x) => cmpVersion(String(x.tag).replace(/^v/, ''), APP_VERSION) > 0) || rels[0];
      }
    } catch (_) {}

    const hasNewRelease = release ? cmpVersion(String(release.tag).replace(/^v/, ''), APP_VERSION) > 0 : false;
    const hasNewCommit = BUILD_REVISION ? head.sha !== BUILD_REVISION : false;
    const hasUpdate = hasNewRelease || hasNewCommit;

    res.json({
      ok: true,
      mode: release ? 'release' : 'commit',
      current: APP_VERSION,
      revision: BUILD_REVISION ? BUILD_REVISION.slice(0, 7) : '',
      latest: release ? String(release.tag).replace(/^v/, '') : head.sha ? 'main@' + head.sha.slice(0, 7) : '',
      hasUpdate,
      name: String(release ? release.title : head.title || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
      publishedAt: release ? release.updated : head.updated || '',
      htmlUrl: release ? release.link : head.link || `https://github.com/${GH_REPO}`,
      repo: GH_REPO,
      ota: OTA_NOTE,
    });
  } catch (e) {
    res.json({ ok: false, current: APP_VERSION, error: '检查更新失败：' + e.message, repo: GH_REPO });
  }
});

// ---------------- static ----------------
app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);
app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error('[api] error', err);
  res.status(500).json({ error: err.message || '服务器异常' });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`[app] mqtt-smart-home v${APP_VERSION} listening on :${PORT}  dir=${process.env.DATA_DIR || './data'}`);
  console.log(`[app] github=${GH_REPO} auth=${ACCESS_PASSWORD ? 'on' : 'off'}`);
});

function shutdown(sig) {
  console.log(`[app] ${sig} 退出，保存数据`);
  try {
    store.saveNow();
    mqttService.stop();
    evService.stop();
    engine.stop();
  } catch (_) {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
