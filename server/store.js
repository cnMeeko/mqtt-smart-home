'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const HISTORY_DIR = path.join(DATA_DIR, 'history');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

// 数据（执行记录）保留天数
const RETAIN_DAYS = 30;

const PROTOCOLS = ['mqtt', 'mqtts', 'ws', 'wss'];
// 指令载荷统一用小写 on / off；旧版默认的 JSON 载荷自动迁移
const LEGACY_ON = '{"cmd":"on"}';
const LEGACY_OFF = '{"cmd":"off"}';

function normPayload(p, fallback) {
  if (p === undefined || p === null || p === '') return fallback;
  const s = String(p);
  if (s.replace(/\s+/g, '') === LEGACY_ON.replace(/\s+/g, '')) return 'on';
  if (s.replace(/\s+/g, '') === LEGACY_OFF.replace(/\s+/g, '')) return 'off';
  return s;
}


function uid(n = 10) {
  return crypto.randomBytes(8).toString('hex').slice(0, n);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, record) {
  if (!record || !record.salt || !record.hash) return false;
  const check = crypto.scryptSync(String(password), record.salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(check, 'hex'), Buffer.from(record.hash, 'hex'));
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    role: u.role === 'admin' ? 'admin' : 'user',
    createdAt: Number(u.createdAt) || 0,
  };
}

function normalizeUser(input, base) {
  const cfg = Object.assign({}, base || {}, input || {});
  const id = String(cfg.id || '').trim() || uid(8);
  const role = cfg.role === 'admin' ? 'admin' : 'user';
  const username = String(cfg.username || '').trim().toLowerCase().replace(/^@/, '');
  return { id, username, role, salt: cfg.salt || '', hash: cfg.hash || '', createdAt: Number(cfg.createdAt) || Date.now() };
}

function defaultBroker(name) {
  return {
    id: uid(8),
    name: name || 'MQTT 服务器',
    protocol: 'mqtt',
    host: 'broker.emqx.io',
    port: 1883,
    path: '/mqtt',
    clientId: 'home-' + uid(6),
    username: '',
    password: '',
    subscribeTopic: 'doubao-home/#',
    publishTopic: 'doubao-home/cmd',
    qos: 0,
    retain: false,
    autoDiscover: true,
    offlineTimeoutSec: 180,
    enabled: true,
  };
}

function normalizeBroker(input, base) {
  const cfg = Object.assign({}, base || defaultBroker(), input || {});
  cfg.id = String(cfg.id || '').trim() || uid(8);
  cfg.name = String(cfg.name || '').trim() || (cfg.host ? String(cfg.host) : 'MQTT 服务器');
  cfg.protocol = PROTOCOLS.includes(cfg.protocol) ? cfg.protocol : 'mqtt';
  cfg.host = String(cfg.host || '').trim();
  cfg.port = Number(cfg.port) || (cfg.protocol === 'mqtts' ? 8883 : cfg.protocol === 'ws' ? 8083 : 1883);
  cfg.path = String(cfg.path || '/mqtt').trim();
  if (!cfg.path.startsWith('/')) cfg.path = '/' + cfg.path;
  cfg.clientId = String(cfg.clientId || '').trim() || 'home-' + uid(6);
  cfg.username = String(cfg.username || '');
  cfg.password = String(cfg.password || '');
  cfg.subscribeTopic = String(cfg.subscribeTopic || '').trim();
  cfg.publishTopic = String(cfg.publishTopic || '').trim();
  cfg.qos = [0, 1, 2].includes(Number(cfg.qos)) ? Number(cfg.qos) : 0;
  cfg.retain = !!cfg.retain;
  cfg.autoDiscover = cfg.autoDiscover !== false;
  cfg.offlineTimeoutSec = Math.min(86400, Math.max(10, Number(cfg.offlineTimeoutSec) || 180));
  cfg.enabled = cfg.enabled !== false;
  return cfg;
}

function defaultMqttBrokerConfig() {
  return {
    enabled: true,
    tcpPort: 11883,
    wsPort: 18083,
    wssPort: 18084,
    wsPath: '/mqtt',
    protocolVersions: ['3.1.1', '5.0'],
    qosSupport: [0, 1, 2],
    anonymous: true,
    mode: 'blacklist',
    maxMessageSize: 64 * 1024,
  };
}

function normalizeMqttBrokerConfig(input) {
  const base = defaultMqttBrokerConfig();
  const cfg = Object.assign({}, base, input || {});
  cfg.enabled = cfg.enabled !== false;
  cfg.tcpPort = Math.min(65535, Math.max(1024, Number(cfg.tcpPort) || base.tcpPort));
  cfg.wsPort = Math.min(65535, Math.max(1024, Number(cfg.wsPort) || base.wsPort));
  cfg.wssPort = Math.min(65535, Math.max(1024, Number(cfg.wssPort) || base.wssPort));
  cfg.wsPath = String(cfg.wsPath || '/mqtt').trim() || '/mqtt';
  if (!cfg.wsPath.startsWith('/')) cfg.wsPath = '/' + cfg.wsPath;
  cfg.protocolVersions = Array.isArray(cfg.protocolVersions) && cfg.protocolVersions.length
    ? cfg.protocolVersions.map(String).filter((v) => ['3.1.1', '5.0'].includes(v))
    : base.protocolVersions;
  cfg.qosSupport = Array.isArray(cfg.qosSupport) && cfg.qosSupport.length
    ? cfg.qosSupport.map(Number).filter((q) => [0, 1, 2].includes(q))
    : base.qosSupport;
  cfg.anonymous = cfg.anonymous !== false;
  cfg.mode = cfg.mode === 'whitelist' ? 'whitelist' : 'blacklist';
  cfg.maxMessageSize = Math.min(256 * 1024, Math.max(1024, Number(cfg.maxMessageSize) || base.maxMessageSize));
  return cfg;
}

function normalizeMqttRule(input, base) {
  const cfg = Object.assign({}, base || {}, input || {});
  cfg.id = String(cfg.id || '').trim() || uid(8);
  cfg.matchType = ['clientId', 'username', 'ip'].includes(cfg.matchType) ? cfg.matchType : 'clientId';
  cfg.value = String(cfg.value || '').trim();
  cfg.topics = String(cfg.topics || '').split(',').map((s) => s.trim()).filter(Boolean);
  cfg.allowPublish = cfg.allowPublish !== false;
  cfg.note = String(cfg.note || '').trim();
  cfg.createdAt = Number(cfg.createdAt) || Date.now();
  return cfg;
}

class Store {
  constructor() {
    this.state = null;
    this._saveTimer = null;
  }

  init() {
    fs.mkdirSync(HISTORY_DIR, { recursive: true });
    let loaded = null;
    if (fs.existsSync(STATE_FILE)) {
      try {
        loaded = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      } catch (e) {
        // 损坏时备份，避免继续写坏
        try {
          fs.renameSync(STATE_FILE, STATE_FILE + '.broken.' + Date.now());
        } catch (_) {}
      }
    }
    const base = loaded && typeof loaded === 'object' ? loaded : {};
    // 兼容旧版单服务器配置：把 config 迁移成 brokers[0]
    let rawBrokers = Array.isArray(base.brokers) ? base.brokers.slice() : [];
    if (!rawBrokers.length && base.config) rawBrokers = [base.config];
    if (!rawBrokers.length) rawBrokers = [{}];
    const brokers = rawBrokers
      .slice(0, 20)
      .map((b, i) => normalizeBroker(b, defaultBroker('服务器 ' + (i + 1))));
    const users = Array.isArray(base.users) ? base.users.map((u) => normalizeUser(u)) : [];
    if (!users.some((u) => u.role === 'admin')) {
      const adminCred = hashPassword('admin');
      users.unshift(Object.assign({ id: 'admin', username: 'admin', role: 'admin', createdAt: Date.now() }, adminCred));
    }
    const admin = users.find((u) => u.role === 'admin') || users[0];
    this.state = {
      users,
      brokers,
      devices: Array.isArray(base.devices) ? base.devices : [],
      automations: Array.isArray(base.automations) ? base.automations : [],
      mqttBroker: normalizeMqttBrokerConfig(base.mqttBroker),
      mqttRules: Array.isArray(base.mqttRules) ? base.mqttRules.map((r) => normalizeMqttRule(r)) : [],
      createdAt: base.createdAt || Date.now(),
    };
    this.state.brokers.forEach((b) => { b.ownerId = b.ownerId || admin.id; });
    // 校验/补全设备字段
    this.state.devices = this.state.devices
      .filter((d) => d && d.id)
      .map((d) => ({
        id: d.id,
        ownerId: d.ownerId || admin.id,
        kind: d.kind === 'ev' ? 'ev' : 'mqtt',
        evAccount: String(d.evAccount || ''),
        evPassword: String(d.evPassword || ''),
        evMachineNo: String(d.evMachineNo || ''),
        brokerId: brokers.some((b) => b.id === d.brokerId) ? d.brokerId : brokers[0].id,
        name: d.name || d.id,
        stateTopic: d.stateTopic || '',
        cmdTopic: d.cmdTopic || '',
        onPayload: normPayload(d.onPayload, 'on'),
        offPayload: normPayload(d.offPayload, 'off'),
        stateField: d.stateField || '',
        onValue: d.onValue || 'on',
        offValue: d.offValue || 'off',
        state: d.state === 'on' || d.state === 'off' ? d.state : null,
        lastSeen: Number(d.lastSeen) || 0,
        lastPayload: d.lastPayload || '',
        createdAt: d.createdAt || Date.now(),
        source: d.source || 'manual',
        order: Number(d.order),
      }));
    // 排序值：老数据没有 order 就按原来的添加顺序补上
    this.state.devices.forEach((d, i) => {
      if (!Number.isFinite(d.order)) d.order = i;
    });
    this.state.devices.sort((a, b) => a.order - b.order);
    this.state.devices.forEach((d, i) => {
      d.order = i;
    });
    this.state.automations = (this.state.automations || []).map((a) => Object.assign({}, a, { ownerId: a.ownerId || admin.id }));

    this.saveNow();
    this.prune();
    this._pruneTimer = setInterval(() => this.prune(), 6 * 60 * 60 * 1000);
    if (this._pruneTimer.unref) this._pruneTimer.unref();
    return this.state;
  }

  get brokers() {
    return this.state.brokers;
  }

  // 兼容旧调用：默认指向第一台服务器
  get config() {
    return this.state.brokers[0];
  }

  get devices() {
    return this.state.devices;
  }

  get automations() {
    return this.state.automations;
  }

  // ---------- users ----------
  getUser(id) {
    return this.state.users.find((u) => u.id === id) || null;
  }

  verifyUserPassword(password, user) {
    return !!user && verifyPassword(password, user);
  }

  getUserByName(name) {
    const n = String(name || '').trim().toLowerCase().replace(/^@/, '');
    return this.state.users.find((u) => u.username.toLowerCase() === n) || null;
  }

  listUsers() {
    return this.state.users.map(publicUser);
  }

  addUser(input) {
    const username = String(input.username || '').trim().toLowerCase().replace(/^@/, '');
    const password = String(input.password || '');
    if (!username) throw new Error('账号不能为空');
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) throw new Error('账号只能包含字母、数字、下划线、点或短横线');
    if (password.length < 4) throw new Error('密码至少 4 位');
    if (this.getUserByName(username)) throw new Error('账号已存在');
    const role = input.role === 'admin' ? 'admin' : 'user';
    const cred = hashPassword(password);
    const user = Object.assign({ id: uid(8), role, username, createdAt: Date.now() }, cred);
    this.state.users.push(user);
    this.save();
    return publicUser(user);
  }

  resetUserPassword(id, password) {
    const user = this.getUser(id);
    if (!user) throw new Error('用户不存在');
    if (String(password || '').length < 4) throw new Error('密码至少 4 位');
    Object.assign(user, hashPassword(password));
    this.save();
    return publicUser(user);
  }

  changeAccount(id, input) {
    const user = this.getUser(id);
    if (!user) throw new Error('用户不存在');
    if (!verifyPassword(input.oldPassword, user)) throw new Error('旧密码不正确');
    const newPassword = String(input.newPassword || '');
    if (newPassword && newPassword.length < 4) throw new Error('新密码至少 4 位');
    const username = String(input.username || user.username).trim().toLowerCase().replace(/^@/, '');
    if (!username) throw new Error('账号不能为空');
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) throw new Error('账号只能包含字母、数字、下划线、点或短横线');
    const other = this.getUserByName(username);
    if (other && other.id !== user.id) throw new Error('账号已被使用');
    user.username = username;
    if (newPassword) Object.assign(user, hashPassword(newPassword));
    this.save();
    return publicUser(user);
  }

  updateUserProfile(id, input) {
    const user = this.getUser(id);
    if (!user) throw new Error('用户不存在');
    const username = String(input.username || user.username).trim().toLowerCase().replace(/^@/, '');
    if (!username) throw new Error('账号不能为空');
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) throw new Error('账号只能包含字母、数字、下划线、点或短横线');
    const other = this.getUserByName(username);
    if (other && other.id !== user.id) throw new Error('账号已被使用');
    user.username = username;
    const newPassword = String(input.newPassword || '');
    if (newPassword) {
      if (newPassword.length < 4) throw new Error('密码至少 4 位');
      Object.assign(user, hashPassword(newPassword));
    }
    this.save();
    return publicUser(user);
  }

  deleteUser(id) {
    const user = this.getUser(id);
    if (!user) return { ok: false, error: '用户不存在' };
    const admins = this.state.users.filter((u) => u.role === 'admin');
    if (user.role === 'admin' && admins.length <= 1) return { ok: false, error: '至少保留一个管理员' };
    this.state.users = this.state.users.filter((u) => u.id !== id);
    this.state.brokers = this.state.brokers.filter((b) => b.ownerId !== id);
    this.state.automations = this.state.automations.filter((a) => a.ownerId !== id);
    const removed = this.state.devices.filter((d) => d.ownerId === id).map((d) => d.id);
    this.state.devices = this.state.devices.filter((d) => d.ownerId !== id);
    for (const did of removed) {
      try { fs.unlinkSync(this.historyFile(did)); } catch (_) {}
    }
    this.save();
    return { ok: true };
  }

  visibleBrokers(userId, isAdmin) {
    return this.state.brokers.filter((b) => isAdmin || b.ownerId === userId);
  }

  visibleDevices(userId, isAdmin) {
    return this.state.devices.filter((d) => isAdmin || d.ownerId === userId);
  }

  visibleAutomations(userId, isAdmin) {
    return this.state.automations.filter((a) => isAdmin || a.ownerId === userId);
  }

  ownsBroker(id, userId, isAdmin) {
    return isAdmin || !!(this.getBroker(id) && this.getBroker(id).ownerId === userId);
  }

  ownsDevice(id, userId, isAdmin) {
    return isAdmin || !!(this.getDevice(id) && this.getDevice(id).ownerId === userId);
  }

  ownsAutomation(id, userId, isAdmin) {
    return isAdmin || !!(this.getAutomation(id) && this.getAutomation(id).ownerId === userId);
  }

  getMqttBrokerConfig() {
    return normalizeMqttBrokerConfig(this.state.mqttBroker);
  }

  setMqttBrokerConfig(input) {
    this.state.mqttBroker = normalizeMqttBrokerConfig(input);
    this.save();
    return this.getMqttBrokerConfig();
  }

  getMqttRules() {
    return this.state.mqttRules.map((r) => normalizeMqttRule(r));
  }

  addMqttRule(input) {
    const rule = normalizeMqttRule(input);
    this.state.mqttRules.push(rule);
    this.save();
    return normalizeMqttRule(rule);
  }

  updateMqttRule(id, patch) {
    const idx = this.state.mqttRules.findIndex((r) => r.id === id);
    if (idx < 0) throw new Error('规则不存在');
    this.state.mqttRules[idx] = normalizeMqttRule(Object.assign({}, this.state.mqttRules[idx], patch || {}));
    this.save();
    return normalizeMqttRule(this.state.mqttRules[idx]);
  }

  deleteMqttRule(id) {
    const before = this.state.mqttRules.length;
    this.state.mqttRules = this.state.mqttRules.filter((r) => r.id !== id);
    if (this.state.mqttRules.length === before) return false;
    this.save();
    return true;
  }

  saveNow() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = STATE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, STATE_FILE);
    } catch (e) {
      console.error('[store] save failed:', e.message);
    }
  }

  save() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.saveNow();
    }, 150);
  }

  // ---------- brokers ----------
  getBroker(id) {
    return this.state.brokers.find((b) => b.id === id) || null;
  }

  brokerOfDevice(dev) {
    return dev ? this.getBroker(dev.brokerId) || this.state.brokers[0] : this.state.brokers[0];
  }

  addBroker(input) {
    if (this.state.brokers.length >= 20) throw new Error('最多支持 20 台 MQTT 服务器');
    const b = normalizeBroker(input || {}, defaultBroker('服务器 ' + (this.state.brokers.length + 1)));
    b.id = uid(8);
    const adminId = (this.state.users.find((u) => u.role === 'admin') || {}).id || 'admin';
    b.ownerId = String(input.ownerId || '') || adminId;
    this.state.brokers.push(b);
    this.save();
    return b;
  }

  updateBroker(id, patch) {
    const idx = this.state.brokers.findIndex((b) => b.id === id);
    if (idx < 0) return null;
    this.state.brokers[idx] = normalizeBroker(
      Object.assign({}, this.state.brokers[idx], patch || {}, { id }),
      defaultBroker()
    );
    this.save();
    return this.state.brokers[idx];
  }

  deleteBroker(id) {
    if (this.state.brokers.length <= 1) return { ok: false, error: '至少保留一台服务器' };
    const used = this.state.devices.filter((d) => d.brokerId === id).length;
    if (used) return { ok: false, error: `该服务器下还有 ${used} 台设备，请先移动或删除这些设备` };
    const idx = this.state.brokers.findIndex((b) => b.id === id);
    if (idx < 0) return { ok: false, error: '服务器不存在' };
    this.state.brokers.splice(idx, 1);
    this.save();
    return { ok: true };
  }

  // ---------- devices ----------
  getDevice(id) {
    return this.state.devices.find((d) => d.id === id) || null;
  }

  findDeviceByTopic(brokerId, topic) {
    return this.state.devices.find((d) => d.brokerId === brokerId && d.stateTopic === topic) || null;
  }

  addDevice(input) {
    const brokerId = this.state.brokers.some((b) => b.id === input.brokerId) ? input.brokerId : this.state.brokers[0].id;
    const kind = input.kind === 'ev' ? 'ev' : 'mqtt';
    const adminId = (this.state.users.find((u) => u.role === 'admin') || {}).id || 'admin';
    const dev = {
      id: uid(10),
      ownerId: String(input.ownerId || '') || adminId,
      kind,
      evAccount: kind === 'ev' ? String(input.evAccount || '').trim() : '',
      evPassword: kind === 'ev' ? String(input.evPassword || '') : '',
      evMachineNo: kind === 'ev' ? String(input.evMachineNo || '').trim() : '',
      brokerId,
      name: String(input.name || '').trim() || '未命名设备',
      stateTopic: String(input.stateTopic || '').trim(),
      cmdTopic: String(input.cmdTopic || '').trim(),
      onPayload: normPayload(input.onPayload, 'on'),
      offPayload: normPayload(input.offPayload, 'off'),
      stateField: String(input.stateField || '').trim(),
      onValue: String(input.onValue || 'on'),
      offValue: String(input.offValue || 'off'),
      state: null,
      lastSeen: 0,
      lastPayload: '',
      createdAt: Date.now(),
      source: input.source || 'manual',
      order: this.state.devices.length,
    };
    this.state.devices.push(dev);
    this.save();
    return dev;
  }

  createAutoDevice(brokerId, topic) {
    const broker = this.getBroker(brokerId) || this.state.brokers[0];
    // 常见约定：<前缀>/<设备key>/state → 指令主题 <前缀>/<设备key>/set
    const segs = topic.split('/').filter(Boolean);
    const last = (segs[segs.length - 1] || '').toLowerCase();
    const cmdBase = (broker.publishTopic || 'doubao-home/cmd').replace(/\/+$/, '');
    const suffix = ['state', 'status', 'power', 'switch', 'relay'].includes(last);
    let key = segs[segs.length - 1] || topic;
    let cmdTopic;
    if (suffix && segs.length >= 2) {
      key = segs[segs.length - 2];
      cmdTopic = segs.slice(0, -1).concat('set').join('/');
    } else {
      cmdTopic = `${cmdBase}/${key}`;
    }
    const dev = this.addDevice({
      brokerId: broker.id,
      name: key,
      stateTopic: topic,
      cmdTopic,
      source: 'auto',
    });
    return dev;
  }

  updateDevice(id, patch) {
    const dev = this.getDevice(id);
    if (!dev) return null;
    if (patch.kind === 'ev' || patch.kind === 'mqtt') dev.kind = patch.kind;
    for (const k of ['evAccount', 'evPassword', 'evMachineNo']) {
      if (patch[k] !== undefined) dev[k] = String(patch[k]);
    }
    const keys = ['name', 'stateTopic', 'cmdTopic', 'onPayload', 'offPayload', 'stateField', 'onValue', 'offValue', 'brokerId', 'ownerId'];
    for (const k of keys) {
      if (patch[k] !== undefined) dev[k] = String(patch[k]);
    }
    if (!this.state.brokers.some((b) => b.id === dev.brokerId)) dev.brokerId = this.state.brokers[0].id;
    dev.name = dev.name.trim() || '未命名设备';
    this.save();
    return dev;
  }

  // 设备排序：把设备在列表里上移/下移一位（dir = up | down）
  moveDevice(id, dir) {
    const list = this.state.devices;
    const idx = list.findIndex((d) => d.id === id);
    if (idx < 0) return null;
    const step = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
    const to = idx + step;
    if (!step || to < 0 || to >= list.length) return list;
    const item = list.splice(idx, 1)[0];
    list.splice(to, 0, item);
    list.forEach((d, i) => {
      d.order = i;
    });
    this.save();
    return list;
  }

  deleteDevice(id) {
    const idx = this.state.devices.findIndex((d) => d.id === id);
    if (idx < 0) return false;
    this.state.devices.splice(idx, 1);
    this.state.devices.forEach((d, i) => {
      d.order = i;
    });
    // 关联自动化一并移除，避免悬空引用
    this.state.automations = this.state.automations.filter(
      (a) => a.action.deviceId !== id && (!a.trigger.deviceId || a.trigger.deviceId !== id)
    );
    this.save();
    try {
      fs.unlinkSync(path.join(HISTORY_DIR, id + '.jsonl'));
    } catch (_) {}
    return true;
  }

  touchDevice(id, payload) {
    const dev = this.getDevice(id);
    if (!dev) return null;
    dev.lastSeen = Date.now();
    dev.lastPayload = String(payload).slice(0, 200);
    this.save();
    return dev;
  }

  // ---------- history ----------
  historyFile(id) {
    return path.join(HISTORY_DIR, id + '.jsonl');
  }

  appendEvent(id, event) {
    const line = JSON.stringify(event) + '\n';
    try {
      fs.appendFileSync(this.historyFile(id), line);
    } catch (e) {
      console.error('[store] append history failed:', e.message);
    }
  }

  setDeviceState(id, state, source = 'mqtt', note = '') {
    const dev = this.getDevice(id);
    if (!dev) return null;
    const changed = dev.state !== state;
    dev.state = state;
    if (changed) {
      this.appendEvent(id, { t: Date.now(), s: state, src: source, note: note || '', p: dev.lastPayload });
    }
    this.save();
    return { device: dev, changed };
  }

  readHistory(id, days = RETAIN_DAYS) {
    const file = this.historyFile(id);
    if (!fs.existsSync(file)) return [];
    const cutoff = Date.now() - days * 86400000;
    const out = [];
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (_) {
      return [];
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        if (ev && ev.t > cutoff) out.push(ev);
      } catch (_) {}
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  prune() {
    const cutoff = Date.now() - RETAIN_DAYS * 86400000;
    let removed = 0;
    try {
      for (const f of fs.readdirSync(HISTORY_DIR)) {
        if (!f.endsWith('.jsonl')) continue;
        const file = path.join(HISTORY_DIR, f);
        const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
        const keep = [];
        for (const line of lines) {
          try {
            const ev = JSON.parse(line);
            if (ev.t >= cutoff) keep.push(line);
            else removed++;
          } catch (_) {}
        }
        if (keep.length !== lines.length) fs.writeFileSync(file, keep.join('\n') + (keep.length ? '\n' : ''));
      }
    } catch (e) {
      console.error('[store] prune failed:', e.message);
    }
    if (removed) console.log(`[store] 清理过期执行记录 ${removed} 条`);
  }

  // ---------- automations ----------
  getAutomation(id) {
    return this.state.automations.find((a) => a.id === id) || null;
  }

  addAutomation(input) {
    const a = this.normalizeAutomation(Object.assign({ id: uid(10), createdAt: Date.now() }, input));
    this.state.automations.push(a);
    this.save();
    return a;
  }

  updateAutomation(id, input) {
    const idx = this.state.automations.findIndex((a) => a.id === id);
    if (idx < 0) return null;
    const merged = this.normalizeAutomation(Object.assign({}, this.state.automations[idx], input, { id }));
    this.state.automations[idx] = merged;
    this.save();
    return merged;
  }

  normalizeAutomation(a) {
    const trig = a.trigger || {};
    const trigger = { type: trig.type === 'countdown' || trig.type === 'condition' ? trig.type : 'time' };
    if (trigger.type === 'time') {
      trigger.at = /^\d{1,2}:\d{2}$/.test(trig.at || '') ? trig.at : '07:00';
      trigger.days = Array.isArray(trig.days)
        ? trig.days.map(Number).filter((d) => d >= 0 && d <= 6)
        : [];
    } else if (trigger.type === 'countdown') {
      trigger.seconds = Math.min(7 * 86400, Math.max(1, Number(trig.seconds) || 60));
      trigger.repeat = !!trig.repeat;
    } else {
      trigger.deviceId = String(trig.deviceId || '');
      trigger.state = trig.state === 'off' ? 'off' : 'on';
      trigger.delaySec = Math.min(86400, Math.max(0, Number(trig.delaySec) || 0));
    }
    const act = a.action || {};
    return {
      id: a.id,
      ownerId: String(a.ownerId || ''),
      name: String(a.name || '').trim() || '未命名自动化',
      enabled: a.enabled !== false,
      trigger,
      action: {
        deviceId: String(act.deviceId || ''),
        command: ['on', 'off', 'toggle'].includes(act.command) ? act.command : 'on',
      },
      createdAt: a.createdAt || Date.now(),
      updatedAt: Date.now(),
      lastRun: Number(a.lastRun) || 0,
      nextRun: Number(a.nextRun) || 0,
    };
  }

  deleteAutomation(id) {
    const idx = this.state.automations.findIndex((a) => a.id === id);
    if (idx < 0) return false;
    this.state.automations.splice(idx, 1);
    this.save();
    return true;
  }
}

module.exports = { Store, DATA_DIR, RETAIN_DAYS, defaultBroker, normalizeBroker, uid };
