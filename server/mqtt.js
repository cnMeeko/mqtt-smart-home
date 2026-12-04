'use strict';

const mqtt = require('mqtt');

const ON_SET = ['on', '1', 'true', 'open', 'opened', 'yes', 'enable', 'enabled', '1.0'];
const OFF_SET = ['off', '0', 'false', 'close', 'closed', 'no', 'disable', 'disabled', '0.0'];
const PILL_ERR = { idle: '已关闭', connecting: '连接中', disconnected: '已断开', error: '连接错误' };

function parseState(payloadStr, dev) {
  const raw = String(payloadStr == null ? '' : payloadStr).trim();
  let val = raw;
  let obj = null;
  try {
    obj = JSON.parse(raw);
  } catch (_) {
    obj = null;
  }
  if (obj && typeof obj === 'object') {
    const fields = dev.stateField ? [dev.stateField] : ['state', 'power', 'status', 'switch', 'relay', 'cmd', 'value', 'on'];
    let found = false;
    for (const f of fields) {
      if (obj[f] !== undefined && obj[f] !== null) {
        val = String(obj[f]);
        found = true;
        break;
      }
    }
    if (!found) val = raw;
  }
  const lower = String(val).toLowerCase().trim();
  if (lower === String(dev.onValue || 'on').toLowerCase() || ON_SET.includes(lower)) return 'on';
  if (lower === String(dev.offValue || 'off').toLowerCase() || OFF_SET.includes(lower)) return 'off';
  return null;
}

function urlOf(cfg) {
  if (cfg.protocol === 'ws' || cfg.protocol === 'wss') {
    let p = cfg.path || '/mqtt';
    if (!p.startsWith('/')) p = '/' + p;
    return `${cfg.protocol}://${cfg.host}:${cfg.port}${p}`;
  }
  return `${cfg.protocol}://${cfg.host}:${cfg.port}`;
}

// 一台服务器 = 一个独立的长连接
class BrokerLink {
  constructor(store, bus, broker, manager) {
    this.store = store;
    this.bus = bus;
    this.broker = broker;
    this.manager = manager || null;
    this.id = broker.id;
    this.client = null;
    this.status = 'idle'; // idle | connecting | connected | disconnected | error
    this.error = '';
    this.since = Date.now();
    this.msgCount = 0;
    this.lastMessageAt = 0;
    this.subscribed = [];
    this.startAt = Date.now();
    this.lastConnectAt = 0;
    this.lastKick = 0;
  }

  snapshot() {
    return {
      id: this.id,
      name: this.broker.name,
      status: this.status,
      error: this.error,
      since: this.since,
      msgCount: this.msgCount,
      lastMessageAt: this.lastMessageAt,
      url: this.broker.host ? urlOf(this.broker) : '',
      subscribeTopic: this.broker.subscribeTopic,
      enabled: !!this.broker.enabled,
      subscribed: this.subscribed,
    };
  }

  setStatus(status, error = '') {
    this.status = status;
    this.error = error || '';
    this.since = Date.now();
    this.emitStatus();
  }

  emitStatus() {
    const broker = this.snapshot();
    const agg = this.manager ? this.manager.snapshot() : broker;
    this.bus.emit('event', { type: 'mqtt', brokerId: this.id, broker, status: agg });
  }

  start() {
    this.stop();
    this.startAt = Date.now();
    const cfg = this.broker;
    if (!cfg.enabled || !cfg.host) {
      this.setStatus('idle', cfg.enabled ? '未填写服务器地址' : '已关闭连接');
      return;
    }
    const url = urlOf(cfg);
    this.setStatus('connecting');
    const opts = {
      clientId: cfg.clientId,
      username: cfg.username || undefined,
      password: cfg.password || undefined,
      clean: true,
      reconnectPeriod: 3000,
      connectTimeout: 10000,
      keepalive: 30,
      protocolVersion: 4,
      protocolId: 'MQTT',
    };
    console.log(`[mqtt:${cfg.name}] connecting`, url, 'clientId=', cfg.clientId);
    let client;
    try {
      client = mqtt.connect(url, opts);
    } catch (e) {
      this.setStatus('error', e.message);
      return;
    }
    this.client = client;

    client.on('connect', () => {
      this.lastConnectAt = Date.now();
      this.setStatus('connected');
      this.subscribed = [];
      this.topicsToSubscribe()
        .forEach((t) => {
          client.subscribe(t, { qos: cfg.qos }, (err) => {
            if (err) console.error(`[mqtt:${cfg.name}] subscribe failed`, t, err.message);
            else this.subscribed.push(t);
          });
        });
      this.emitStatus();
    });

    client.on('reconnect', () => this.setStatus('connecting', '正在重连…'));
    client.on('close', () => {
      if (this.status === 'connected') this.setStatus('disconnected');
    });
    client.on('offline', () => this.setStatus('disconnected', '网络离线'));
    client.on('error', (err) => this.setStatus('error', err && err.message ? err.message : String(err)));
    client.on('message', (topic, payload) => {
      this.msgCount++;
      this.lastMessageAt = Date.now();
      this.handleMessage(topic, payload.toString());
    });
  }

  // 订阅这台服务器上「配置的主题 + 挂在它下面的设备状态主题」
  topicsToSubscribe() {
    const set = new Set();
    const add = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean).forEach((t) => set.add(t));
    add(this.broker.subscribeTopic);
    this.store.devices.filter((d) => d.brokerId === this.id).forEach((d) => add(d.stateTopic));
    return Array.from(set);
  }

  handleMessage(topic, payloadStr) {
    // 忽略自己下发的指令回显（订阅范围通常覆盖了指令主题）；
    // 但单主题协议（状态和指令用同一个主题）不能丢，否则设备永远不会变成在线/已打开
    const isCmdTopic = this.store.devices.some((d) => d.brokerId === this.id && d.cmdTopic && d.cmdTopic === topic);
    const isStateTopic = this.store.devices.some((d) => d.brokerId === this.id && d.stateTopic && d.stateTopic === topic);
    if (isCmdTopic && !isStateTopic) return;
    // 只处理已添加设备的主题，不再自动发现新设备
    const dev = this.store.findDeviceByTopic(this.id, topic);
    if (!dev) return;
    this.store.touchDevice(dev.id, payloadStr);
    const state = parseState(payloadStr, dev);
    if (state) {
      const res = this.store.setDeviceState(dev.id, state, 'mqtt', '');
      if (res && res.changed) {
        this.bus.emit('event', { type: 'device', id: dev.id, state, at: Date.now(), src: 'mqtt' });
      } else {
        this.bus.emit('event', { type: 'device-seen', id: dev.id, at: Date.now() });
      }
    } else {
      this.bus.emit('event', { type: 'device-seen', id: dev.id, at: Date.now() });
    }
  }

  publish(topic, payload, opts = {}) {
    const cfg = this.broker;
    if (!this.client || this.status !== 'connected') {
      throw new Error(`服务器「${cfg.name || cfg.host}」未连接，指令未发送`);
    }
    if (!topic) throw new Error('设备未配置指令主题');
    return new Promise((resolve, reject) => {
      this.client.publish(
        topic,
        payload,
        { qos: opts.qos === undefined ? cfg.qos : opts.qos, retain: opts.retain === undefined ? cfg.retain : opts.retain },
        (err) => (err ? reject(err) : resolve(true))
      );
    });
  }

  stop() {
    if (this.client) {
      try {
        this.client.removeAllListeners();
        this.client.end(true);
      } catch (_) {}
      this.client = null;
    }
  }
}

class MqttService {
  constructor(store, bus) {
    this.store = store;
    this.bus = bus;
    this.links = new Map();
    this.msgCount = 0;
    this.lastMessageAt = 0;
    this.watchdog = null;
  }

  linkOf(id) {
    return this.links.get(id) || null;
  }

  // 按 store 里的 brokers 列表对齐连接（新增的建连、删除的断开）
  syncLinks() {
    const ids = new Set(this.store.brokers.map((b) => b.id));
    for (const [id, link] of this.links) {
      if (!ids.has(id)) {
        link.stop();
        this.links.delete(id);
      }
    }
    for (const b of this.store.brokers) {
      const existing = this.links.get(b.id);
      if (existing) existing.broker = b;
      else this.links.set(b.id, new BrokerLink(this.store, this.bus, b, this));
    }
  }

  start() {
    this.syncLinks();
    for (const link of this.links.values()) link.start();
    this.startWatchdog();
  }

  // 保活看门狗：45 秒还没连上就强制重建连接（之后的每个周期最多重启一次）
  startWatchdog() {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = setInterval(() => this.keepAlive(), 10000);
  }

  keepAlive() {
    const now = Date.now();
    for (const link of this.links.values()) {
      const client = link.client;
      const ok = client && link.status === 'connected' && client.connected !== false;
      if (ok) continue;
      const base = Math.max(link.lastConnectAt || 0, link.startAt || 0);
      if (now - base < 45000) continue;
      if (now - (link.lastKick || 0) < 45000) continue;
      link.lastKick = now;
      console.log(`[mqtt:${link.broker.name}] 保活重启连接，状态=${link.status}`);
      link.start();
    }
  }

  // 聚合状态：给前端一个总览，同时给出每台服务器的明细
  snapshot() {
    const list = Array.from(this.links.values()).map((l) => l.snapshot());
    const total = list.length;
    const connected = list.filter((l) => l.status === 'connected').length;
    const connecting = list.filter((l) => l.status === 'connecting').length;
    let status = 'idle';
    if (total) {
      if (connected === total) status = 'connected';
      else if (connected > 0) status = 'connected';
      else if (connecting > 0) status = 'connecting';
      else status = 'error';
    }
    const bad = list.filter((l) => l.status !== 'connected');
    const error = bad.map((l) => `${l.name}: ${l.error || PILL_ERR[l.status] || '未连接'}`).join('；');
    return {
      status,
      error: connected === total ? '' : error,
      connectedCount: connected,
      total,
      since: list.length ? Math.min(...list.map((l) => l.since)) : Date.now(),
      msgCount: list.reduce((s, l) => s + (l.msgCount || 0), 0),
      lastMessageAt: list.reduce((s, l) => Math.max(s, l.lastMessageAt || 0), 0),
      url: list.length === 1 ? list[0].url : '',
      subscribeTopic: list.length === 1 ? list[0].subscribeTopic : '',
      brokers: list,
    };
  }

  async command(device, command, source = 'manual', note = '') {
    if (!device) throw new Error('设备不存在');
    const link = this.linkOf(device.brokerId);
    if (!link) throw new Error('设备所属的 MQTT 服务器不存在');
    let finalCmd = command;
    if (command === 'toggle') finalCmd = device.state === 'on' ? 'off' : 'on';
    if (finalCmd !== 'on' && finalCmd !== 'off') throw new Error('指令不合法');
    let raw = String(finalCmd === 'on' ? device.onPayload : device.offPayload || '').trim();
    // 旧版默认的 JSON 载荷兼容成 on / off；on/off 一律小写发送，自定义载荷保持原样
    const compact = raw.replace(/\s+/g, '');
    if (compact === '{"cmd":"on"}') raw = 'on';
    if (compact === '{"cmd":"off"}') raw = 'off';
    const low = raw.toLowerCase();
    const payload = low === 'on' || low === 'off' ? low : raw;
    // 发布指令时带 retain（状态保留），后订阅该主题也能立刻拿到最后一条指令
    await link.publish(device.cmdTopic, payload, { retain: true });
    const res = this.store.setDeviceState(device.id, finalCmd, source, note);
    this.bus.emit('event', { type: 'device', id: device.id, state: finalCmd, at: Date.now(), src: source });
    return { state: finalCmd, changed: !!(res && res.changed) };
  }

  stop() {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    for (const link of this.links.values()) link.stop();
    this.links.clear();
  }

  reconfigure() {
    this.stop();
    setTimeout(() => this.start(), 200);
  }

  // 单台服务器改参数后只重连它自己，不影响其它设备
  reconfigureBroker(id) {
    this.syncLinks();
    const link = this.links.get(id);
    if (link) {
      const b = this.store.getBroker(id);
      if (b) link.broker = b;
      link.start();
    }
    this.bus.emit('event', { type: 'mqtt', brokerId: id, status: this.snapshot() });
  }
}

module.exports = { MqttService, BrokerLink, parseState, urlOf };
