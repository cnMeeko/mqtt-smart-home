'use strict';

const express = require('express');
const path = require('path');
const os = require('os');
const EventsEmitter = require('events');

const { Store, RETAIN_DAYS } = require('./store');
const { MqttService } = require('./mqtt');
const { AutomationEngine, nextTimeRun, DAY_NAMES } = require('./automation');

const pkg = require('../package.json');
const APP_VERSION = process.env.APP_VERSION || pkg.version;
const GH_REPO = process.env.UPDATE_REPO || 'cnMeeko/mqtt-smart-home';
const ACCESS_PASSWORD = process.env.ACCESS_PASSWORD || '';
const PORT = Number(process.env.PORT) || 8080;

const store = new Store();
store.init();
const bus = new EventsEmitter();
bus.setMaxListeners(50);

const mqttService = new MqttService(store, bus);
const engine = new AutomationEngine(store, mqttService, bus);

// 状态变化 → 条件型自动化
bus.on('event', (e) => {
  if (e.type === 'device' && e.src !== 'automation') {
    engine.onDeviceState(e.id, e.state);
  }
});

mqttService.start();
engine.start();

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

// 轻量访问口令（可选，设置 ACCESS_PASSWORD 后生效）
app.use((req, res, next) => {
  if (!ACCESS_PASSWORD) return next();
  if (!req.path.startsWith('/api')) return next();
  if (req.path === '/api/auth') return next();
  const token = req.get('x-token') || req.query.token;
  if (token === ACCESS_PASSWORD) return next();
  return res.status(401).json({ error: '未授权', needAuth: true });
});

app.get('/api/auth', (req, res) => {
  const token = req.get('x-token') || req.query.token;
  res.json({ ok: true, needAuth: !!ACCESS_PASSWORD, authorized: !ACCESS_PASSWORD || token === ACCESS_PASSWORD });
});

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

function decorateDevice(d) {
  const cfg = store.config;
  const online = d.lastSeen > 0 && Date.now() - d.lastSeen <= cfg.offlineTimeoutSec * 1000;
  return Object.assign({}, d, { online });
}

function allDevices() {
  return store.devices
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(decorateDevice);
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

app.get('/api/bootstrap', (req, res) => {
  res.json({
    config: store.config,
    devices: allDevices(),
    automations: allAutomations(),
    mqtt: mqttService.snapshot(),
    version: APP_VERSION,
    retainDays: RETAIN_DAYS,
    serverNow: Date.now(),
    authRequired: !!ACCESS_PASSWORD,
  });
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

app.put('/api/config', (req, res) => {
  const body = req.body || {};
  const next = store.updateConfig(body);
  mqttService.reconfigure();
  res.json({ config: next, mqtt: mqttService.snapshot() });
});

app.post('/api/mqtt/reconnect', (req, res) => {
  mqttService.reconfigure();
  res.json({ mqtt: mqttService.snapshot() });
});

app.get('/api/devices', (req, res) => res.json({ devices: allDevices() }));

app.post('/api/devices', (req, res) => {
  const body = req.body || {};
  if (!String(body.name || '').trim()) return bad(res, '设备名称不能为空');
  if (!String(body.stateTopic || '').trim()) return bad(res, '状态主题不能为空');
  const dev = store.addDevice(body);
  bus.emit('event', { type: 'devices' });
  res.json({ device: decorateDevice(dev) });
});

app.put('/api/devices/:id', (req, res) => {
  const dev = store.updateDevice(req.params.id, req.body || {});
  if (!dev) return bad(res, '设备不存在', 404);
  bus.emit('event', { type: 'devices' });
  res.json({ device: decorateDevice(dev) });
});

app.delete('/api/devices/:id', (req, res) => {
  const ok = store.deleteDevice(req.params.id);
  if (!ok) return bad(res, '设备不存在', 404);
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

app.post('/api/devices/:id/command', async (req, res) => {
  const dev = store.getDevice(req.params.id);
  if (!dev) return bad(res, '设备不存在', 404);
  let command = String((req.body || {}).command || '');
  if (!['on', 'off', 'toggle'].includes(command)) return bad(res, '指令不合法');
  try {
    const result = await mqttService.command(dev, command, 'manual', '手机端操作');
    res.json({ ok: true, state: result.state, device: decorateDevice(store.getDevice(dev.id)) });
  } catch (e) {
    return bad(res, e.message, 502);
  }
});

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

app.get('/api/update/check', async (req, res) => {
  try {
    const r = await fetch(`https://api.github.com/repos/${GH_REPO}/releases/latest`, {
      headers: { 'User-Agent': 'mqtt-smart-home', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) {
      return res.json({ ok: false, current: APP_VERSION, error: `GitHub 返回 ${r.status}`, repo: GH_REPO });
    }
    const rel = await r.json();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    const hasUpdate = latest ? cmpVersion(latest, APP_VERSION) > 0 : false;
    res.json({
      ok: true,
      current: APP_VERSION,
      latest,
      hasUpdate,
      name: rel.name || '',
      body: rel.body || '',
      publishedAt: rel.published_at,
      htmlUrl: rel.html_url,
      repo: GH_REPO,
      ota: 'Docker 部署下已启用 Watchtower 监控，镜像发布后约 5 分钟内自动拉取并重启完成升级',
    });
  } catch (e) {
    res.json({ ok: false, current: APP_VERSION, error: '检查更新失败：' + e.message, repo: GH_REPO });
  }
});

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
    engine.stop();
  } catch (_) {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
