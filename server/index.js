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
const { BuiltinMqttBroker } = require('./broker-service');

const pkg = require('../package.json');
const APP_VERSION = process.env.APP_VERSION || pkg.version;
const BUILD_REVISION = process.env.BUILD_REVISION || '';
const GH_REPO = process.env.UPDATE_REPO || 'cnMeeko/mqtt-smart-home';
const PORT = Number(process.env.PORT) || 9988;

const store = new Store();
store.init();
const bus = new EventsEmitter();
bus.setMaxListeners(50);

const logBook = new LogBook(store, bus);
logBook.init();

const mqttService = new MqttService(store, bus);
const evService = new EvService(store, bus);
const brokerService = new BuiltinMqttBroker(store, bus);
brokerService.configure().catch((err) => console.error('[builtin-mqtt] startup failed', err && err.stack || err));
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

// 多用户会话：token 只保存在服务内存，重启后需要重新登录
const sessions = new Map();

function sessionOf(req) {
  const token = String(req.get('x-token') || req.query.token || '');
  const sess = sessions.get(token);
  if (!sess) return null;
  const user = store.getUser(sess.userId);
  return user ? { token, user, scope: sess.scope || 'app' } : null;
}

app.use((req, res, next) => {
  if (!req.path.startsWith('/api')) return next();
  const publicPaths = new Set(['/api/auth/login', '/api/auth', '/api/system', '/api/update/check']);
  if (publicPaths.has(req.path)) return next();
  const sess = sessionOf(req);
  if (!sess) return res.status(401).json({ error: '未登录或登录已过期', needAuth: true });
  req.session = sess;
  req.user = sess.user;
  const isAdminApi = req.path.startsWith('/api/admin');
  const isAuthApi = req.path.startsWith('/api/auth');
  if (isAdminApi && sess.scope !== 'admin') return bad(res, '需要后台管理登录', 403);
  if (!isAdminApi && !isAuthApi && sess.scope === 'admin') return bad(res, '管理员账号仅可用于后台管理页面', 403);
  next();
});

app.post('/api/auth/login', (req, res) => {
  const body = req.body || {};
  const scope = String(body.scope || 'app') === 'admin' ? 'admin' : 'app';
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const user = store.getUserByName(username);
  if (!user || !verifyLoginPassword(password, user)) return bad(res, '账号或密码不正确', 401);
  if (scope === 'admin' && user.role !== 'admin') return bad(res, '普通用户请在手机 App 或网页面板登录', 403);
  if (scope === 'app' && user.role === 'admin') return bad(res, '管理员账号仅可登录后台管理页面', 403);
  const token = require('crypto').randomBytes(24).toString('hex');
  sessions.set(token, { userId: user.id, scope, createdAt: Date.now() });
  res.json({ ok: true, token, user: publicUserSafe(user), scope });
});

app.get('/api/auth', (req, res) => {
  const sess = sessionOf(req);
  res.json({ ok: true, needAuth: true, authorized: !!sess, token: sess ? sess.token : '', user: sess ? publicUserSafe(sess.user) : null });
});

app.post('/api/auth/logout', (req, res) => {
  const sess = sessionOf(req);
  if (sess) sessions.delete(sess.token);
  res.json({ ok: true });
});

app.post('/api/auth/account', (req, res) => {
  const body = req.body || {};
  try {
    const user = store.changeAccount(req.user.id, {
      oldPassword: String(body.oldPassword || ''),
      newPassword: String(body.newPassword || ''),
      username: String(body.username || ''),
    });
    res.json({ ok: true, user });
  } catch (e) {
    return bad(res, e.message, 400);
  }
});

function verifyLoginPassword(password, user) {
  return store.verifyUserPassword(password, user);
}

function publicUserSafe(user) {
  const { id, username, role, createdAt } = user;
  return { id, username, role, createdAt };
}

function requireAdmin(req, res) {
  if (!req.user || req.user.role !== 'admin') {
    bad(res, '需要管理员权限', 403);
    return false;
  }
  return true;
}

// 管理员：用户管理、跨用户设备管理
app.get('/api/admin/users', (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.json({ ok: true, users: store.listUsers() });
});

app.post('/api/admin/users', (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const user = store.addUser(Object.assign({}, req.body || {}, { role: 'user' }));
    res.json({ ok: true, user });
  } catch (e) {
    return bad(res, e.message, 400);
  }
});

app.post('/api/admin/users/:id/reset-password', (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const user = store.resetUserPassword(req.params.id, String((req.body || {}).password || ''));
    res.json({ ok: true, user });
  } catch (e) {
    return bad(res, e.message, 400);
  }
});

app.delete('/api/admin/users/:id', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const r = store.deleteUser(req.params.id);
  if (!r.ok) return bad(res, r.error || '删除用户失败', 400);
  evService.syncLinks();
  bus.emit('event', { type: 'devices' });
  res.json({ ok: true });
});

app.put('/api/admin/users/:id', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const target = store.getUser(req.params.id);
  if (!target) return bad(res, '用户不存在', 404);
  if (target.role === 'admin') return bad(res, '管理员账号请在右上角修改密码', 400);
  try {
    const user = store.updateUserProfile(req.params.id, req.body || {});
    res.json({ ok: true, user });
  } catch (e) {
    return bad(res, e.message, 400);
  }
});

app.get('/api/admin/mqtt-broker', (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.json({ ok: true, ...brokerService.snapshot() });
});

app.put('/api/admin/mqtt-broker', (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const config = store.setMqttBrokerConfig(req.body || {});
    brokerService.restart();
    res.json({ ok: true, ...brokerService.snapshot(), config });
  } catch (e) {
    return bad(res, e.message, 400);
  }
});

app.post('/api/admin/mqtt/rules', (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const rule = store.addMqttRule(req.body || {});
    res.json({ ok: true, rule });
  } catch (e) {
    return bad(res, e.message, 400);
  }
});

app.put('/api/admin/mqtt/rules/:id', (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const rule = store.updateMqttRule(req.params.id, req.body || {});
    res.json({ ok: true, rule });
  } catch (e) {
    return bad(res, e.message, 400);
  }
});

app.delete('/api/admin/mqtt/rules/:id', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const ok = store.deleteMqttRule(req.params.id);
  res.json({ ok });
});

app.post('/api/admin/mqtt/clients/:clientId/block', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const rule = brokerService.blockClient(req.params.clientId);
  res.json({ ok: true, rule });
});

app.post('/api/admin/mqtt/clients/:clientId/kick', (req, res) => {
  if (!requireAdmin(req, res)) return;
  brokerService.kickClient(req.params.clientId);
  res.json({ ok: true });
});

function ownerName(ownerId) {
  const u = store.getUser(ownerId);
  return u ? u.username : '未知用户';
}

function parseAdminDeviceType(input) {
  const t = String((input && (input.type || input.kind)) || '').toLowerCase();
  if (t === 'ev' || t === '智能电动车' || t === 'electric-vehicle') return { kind: 'ev', protocol: '' };
  if (t === 'mqtt-ws' || t === 'mqtt-websocket' || t === 'websocket' || t === 'ws' || t === 'mqtt-websocket'.toLowerCase()) return { kind: 'mqtt', protocol: 'ws' };
  return { kind: 'mqtt', protocol: 'mqtt' };
}

function adminDevicePayload(dev) {
  const d = decorateDevice(dev);
  const broker = dev.kind === 'ev' ? null : store.brokerOfDevice(dev);
  const externalType = dev.kind === 'ev' ? 'ev' : (broker && broker.protocol === 'ws' ? 'mqtt-ws' : 'mqtt-tcp');
  return Object.assign(d, {
    type: externalType,
    ownerName: ownerName(dev.ownerId),
    brokerAdmin: broker ? {
      id: broker.id,
      ownerId: broker.ownerId,
      protocol: broker.protocol,
      name: broker.name,
      host: broker.host,
      port: broker.port,
      path: broker.path,
      clientId: broker.clientId,
      username: broker.username,
      password: broker.password,
      subscribeTopic: broker.subscribeTopic,
      publishTopic: broker.publishTopic,
      qos: broker.qos,
      retain: broker.retain,
      autoDiscover: broker.autoDiscover,
    } : null,
  });
}

app.get('/api/admin/devices', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const devices = store.devices.slice().sort((a, b) => a.order - b.order).map(adminDevicePayload);
  res.json({ ok: true, devices, users: store.listUsers() });
});

app.post('/api/admin/devices', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const body = req.body || {};
  const ownerId = String(body.ownerId || '');
  if (!store.getUser(ownerId)) return bad(res, '请选择归属用户', 400);
  const deviceInput = body.device || {};
  const brokerInput = body.broker || {};
  const mapped = parseAdminDeviceType(deviceInput);
  const kind = mapped.kind;
  if (!String(deviceInput.name || '').trim()) return bad(res, '设备名称不能为空');
  let broker = null;
  if (kind === 'mqtt') {
    if (!String(deviceInput.stateTopic || '').trim()) return bad(res, '状态主题不能为空');
    broker = store.addBroker(Object.assign({}, brokerInput, { ownerId, protocol: mapped.protocol }));
    mqttService.reconfigureBroker(broker.id);
  }
  const dev = store.addDevice(Object.assign({}, deviceInput, {
    kind,
    ownerId,
    brokerId: broker ? broker.id : undefined,
  }));
  if (kind === 'ev') {
    evService.syncLinks();
    const link = evService.linkOf(dev.id);
    if (link) link.start();
  }
  bus.emit('event', { type: 'devices' });
  res.json({ ok: true, device: adminDevicePayload(dev) });
});

app.put('/api/admin/devices/:id', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const prev = store.getDevice(req.params.id);
  if (!prev) return bad(res, '设备不存在', 404);
  const body = req.body || {};
  const ownerId = String(body.ownerId || '');
  if (!store.getUser(ownerId)) return bad(res, '请选择归属用户', 400);
  const deviceInput = body.device || {};
  const brokerInput = body.broker || {};
  const mapped = parseAdminDeviceType(deviceInput);
  const kind = mapped.kind;
  let brokerId = prev.brokerId;
  if (kind === 'mqtt') {
    if (brokerId && store.getBroker(brokerId)) {
      store.updateBroker(brokerId, Object.assign({}, brokerInput, { ownerId, protocol: mapped.protocol }));
    } else {
      const broker = store.addBroker(Object.assign({}, brokerInput, { ownerId, protocol: mapped.protocol }));
      brokerId = broker.id;
    }
    mqttService.reconfigureBroker(brokerId);
  } else {
    brokerId = undefined;
  }
  const dev = store.updateDevice(req.params.id, Object.assign({}, deviceInput, { kind, ownerId, brokerId }));
  if (!dev) return bad(res, '设备不存在', 404);
  evService.syncLinks();
  if (kind === 'ev') {
    const link = evService.linkOf(dev.id);
    if (link && link.status === 'idle') link.start();
  }
  bus.emit('event', { type: 'devices' });
  res.json({ ok: true, device: adminDevicePayload(dev) });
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

function isAdmin(req) {
  return !!req.user && req.user.role === 'admin';
}

function allDevices(req) {
  const admin = isAdmin(req);
  return store.visibleDevices(req.user.id, admin).slice().map(decorateDevice);
}

function allAutomations(req) {
  const admin = isAdmin(req);
  return store.visibleAutomations(req.user.id, admin)
    .map((a) => Object.assign({}, a, { triggerText: describeTrigger(a), actionText: describeAction(a) }))
    .sort((a, b) => a.createdAt - b.createdAt);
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
    user: publicUserSafe(req.user),
    brokers: brokerList(req),
    devices: allDevices(req),
    automations: allAutomations(req),
    mqtt: mqttService.snapshot(),
    version: APP_VERSION,
    retainDays: RETAIN_DAYS,
    serverNow: Date.now(),
    authRequired: true,
  });
});

app.get('/api/logs', (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  res.json({ logs: logBook.list(limit), total: logBook.entries.length });
});

app.get('/api/status', (req, res) => {
  res.json({
    mqtt: mqttService.snapshot(),
    devices: allDevices(req),
    automations: allAutomations(req),
    version: APP_VERSION,
    uptime: Math.round(process.uptime()),
    retainDays: RETAIN_DAYS,
  });
});

// ---------------- brokers（每台设备可以挂到不同的 MQTT 服务器） ----------------
function brokerList(req) {
  const admin = req ? isAdmin(req) : true;
  const userId = req ? req.user.id : '';
  return store.visibleBrokers(userId, admin).map((b) => {
    const link = mqttService.linkOf(b.id);
    return Object.assign({}, b, {
      status: link ? link.snapshot() : { status: 'idle', error: '', msgCount: 0, url: '' },
      deviceCount: store.devices.filter((d) => d.brokerId === b.id && (admin || d.ownerId === userId)).length,
    });
  });
}

app.get('/api/brokers', (req, res) => res.json({ brokers: brokerList(req), mqtt: mqttService.snapshot() }));

app.post('/api/brokers', (req, res) => {
  const body = req.body || {};
  if (!String(body.host || '').trim()) return bad(res, '请填写服务器地址');
  try {
    if (!isAdmin(req)) body.ownerId = req.user.id;
    else if (!store.getUser(String(body.ownerId || ''))) return bad(res, '所选归属用户不存在', 400);
    const b = store.addBroker(body);
    mqttService.reconfigureBroker(b.id);
    res.json({ broker: brokerList(req).find((x) => x.id === b.id), mqtt: mqttService.snapshot() });
  } catch (e) {
    return bad(res, e.message);
  }
});

app.put('/api/brokers/:id', (req, res) => {
  if (!store.ownsBroker(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该服务器', 403);
  const body = req.body || {};
  if ('host' in body && !String(body.host || '').trim()) return bad(res, '请填写服务器地址');
  const b = store.updateBroker(req.params.id, body);
  if (!b) return bad(res, '服务器不存在', 404);
  mqttService.reconfigureBroker(b.id);
  res.json({ broker: brokerList(req).find((x) => x.id === b.id), mqtt: mqttService.snapshot() });
});

app.delete('/api/brokers/:id', (req, res) => {
  if (!store.ownsBroker(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该服务器', 403);
  const r = store.deleteBroker(req.params.id);
  if (!r.ok) return bad(res, r.error || '删除失败');
  mqttService.syncLinks();
  mqttService.stop();
  setTimeout(() => mqttService.start(), 200);
  res.json({ ok: true, mqtt: mqttService.snapshot() });
});

app.post('/api/brokers/:id/reconnect', (req, res) => {
  if (!store.ownsBroker(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该服务器', 403);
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
app.get('/api/devices', (req, res) => res.json({ devices: allDevices(req) }));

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
  if (!isAdmin(req)) body.ownerId = req.user.id;
  else if (!store.getUser(String(body.ownerId || ''))) return bad(res, '所选归属用户不存在', 400);
  body.ownerId = String(body.ownerId || req.user.id);
  if (kind === 'mqtt' && body.brokerId && !store.ownsBroker(body.brokerId, req.user.id, isAdmin(req))) return bad(res, '无权使用该 MQTT 服务器', 403);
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
  if (!store.ownsDevice(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该设备', 403);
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
  if (!store.ownsDevice(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该设备', 403);
  const ok = store.deleteDevice(req.params.id);
  if (!ok) return bad(res, '设备不存在', 404);
  evService.syncLinks();
  bus.emit('event', { type: 'devices' });
  res.json({ ok: true });
});

app.get('/api/devices/:id/history', (req, res) => {
  const dev = store.getDevice(req.params.id);
  if (!dev) return bad(res, '设备不存在', 404);
  if (!store.ownsDevice(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权查看该设备', 403);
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
  if (!store.ownsDevice(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该设备', 403);
  const list = store.moveDevice(req.params.id, dir);
  if (!list) return bad(res, '设备不存在', 404);
  bus.emit('event', { type: 'devices' });
  res.json({ ok: true, devices: allDevices(req) });
});

app.post('/api/devices/:id/command', async (req, res) => {
  const dev = store.getDevice(req.params.id);
  if (!dev) return bad(res, '设备不存在', 404);
  if (!store.ownsDevice(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该设备', 403);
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
  if (!store.ownsDevice(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权查看该设备', 403);
  if (dev.kind !== 'ev') return bad(res, '这台设备不是电动车', 400);
  res.json({ device: decorateDevice(dev), ev: evService.snapshotOf(dev.id) });
});

app.post('/api/devices/:id/ev/command', async (req, res) => {
  const dev = store.getDevice(req.params.id);
  if (!dev) return bad(res, '设备不存在', 404);
  if (!store.ownsDevice(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该设备', 403);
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
app.get('/api/automations', (req, res) => res.json({ automations: allAutomations(req) }));

app.post('/api/automations', (req, res) => {
  const body = req.body || {};
  if (!String(body.name || '').trim()) return bad(res, '自动化名称不能为空');
  if (!String((body.action || {}).deviceId || '').trim()) return bad(res, '请选择要操作的设备');
  if (!store.ownsDevice(body.action.deviceId, req.user.id, isAdmin(req))) return bad(res, '无权选择该设备', 403);
  body.ownerId = req.user.id;
  const a = store.addAutomation(body);
  engine.reschedule(a);
  store.save();
  bus.emit('event', { type: 'automations' });
  res.json({ automation: allAutomations(req).find((x) => x.id === a.id) });
});

app.put('/api/automations/:id', (req, res) => {
  if (!store.ownsAutomation(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该自动化', 403);
  const a = store.updateAutomation(req.params.id, req.body || {});
  if (!a) return bad(res, '自动化不存在', 404);
  engine.reschedule(a);
  store.save();
  bus.emit('event', { type: 'automations' });
  res.json({ automation: allAutomations(req).find((x) => x.id === a.id) });
});

app.post('/api/automations/:id/toggle', (req, res) => {
  const a = store.getAutomation(req.params.id);
  if (!a) return bad(res, '自动化不存在', 404);
  if (!store.ownsAutomation(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该自动化', 403);
  a.enabled = !a.enabled;
  engine.reschedule(a);
  store.save();
  bus.emit('event', { type: 'automations' });
  res.json({ automation: allAutomations(req).find((x) => x.id === a.id) });
});

app.post('/api/automations/:id/run', async (req, res) => {
  const a = store.getAutomation(req.params.id);
  if (!a) return bad(res, '自动化不存在', 404);
  if (!store.ownsAutomation(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该自动化', 403);
  try {
    await engine.run(a, 'manual');
    store.save();
    res.json({ ok: true, automation: allAutomations(req).find((x) => x.id === a.id) });
  } catch (e) {
    return bad(res, e.message, 502);
  }
});

app.delete('/api/automations/:id', (req, res) => {
  if (!store.ownsAutomation(req.params.id, req.user.id, isAdmin(req))) return bad(res, '无权操作该自动化', 403);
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
    image: process.env.IMAGE_NAME || 'ghcr.io/cnmeeko/phone-car-control:latest',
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

const OTA_NOTE = 'Docker 镜像由 GitHub Actions 构建；Android APK 发布到 GitHub Releases，App 内可覆盖安装升级';

function decodeXml(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// 用 GitHub 的 atom 订阅源：不需要 token，也不受匿名 API 限流影响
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
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const chunk = m[1];
    const id = (chunk.match(/<id>([^<]+)<\/id>/) || [])[1] || '';
    const title = decodeXml((chunk.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
    const updated = (chunk.match(/<updated>([^<]+)<\/updated>/) || [])[1] || '';
    const link = (chunk.match(/<link[^>]+href="([^"]+)"/) || [])[1] || '';
    const sha = (id.match(/Commit\/([0-9a-f]{7,40})/) || [])[1] || '';
    const tag = (link.match(/\/releases\/tag\/([^/]+)$/) || [])[1] || '';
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
      name: String(release ? release.title : head.title || '').replace(/\s+/g, ' ').trim().slice(0, 120),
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
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin.html')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error('[api] error', err);
  res.status(500).json({ error: err.message || '服务器异常' });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`[app] 手机控车 v${APP_VERSION} listening on :${PORT}  dir=${process.env.DATA_DIR || './data'}`);
  console.log(`[app] github=${GH_REPO}`);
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
