'use strict';

const mqtt = require('mqtt');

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
    const fields = dev.stateField
      ? [dev.stateField]
      : ['state', 'power', 'status', 'switch', 'relay', 'cmd', 'value', 'on'];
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
  const onSet = ['on', '1', 'true', 'open', 'opened', 'yes', 'enable', 'enabled', '1.0'];
  const offSet = ['off', '0', 'false', 'close', 'closed', 'no', 'disable', 'disabled', '0.0'];
  if (lower === String(dev.onValue || 'on').toLowerCase() || onSet.includes(lower)) return 'on';
  if (lower === String(dev.offValue || 'off').toLowerCase() || offSet.includes(lower)) return 'off';
  return null;
}

class MqttService {
  constructor(store, bus) {
    this.store = store;
    this.bus = bus;
    this.client = null;
    this.status = 'idle'; // idle | connecting | connected | disconnected | error
    this.error = '';
    this.since = Date.now();
    this.msgCount = 0;
    this.lastMessageAt = 0;
    this.subscribed = [];
  }

  urlOf(cfg) {
    if (cfg.protocol === 'ws' || cfg.protocol === 'wss') {
      let p = cfg.path || '/mqtt';
      if (!p.startsWith('/')) p = '/' + p;
      return `${cfg.protocol}://${cfg.host}:${cfg.port}${p}`;
    }
    return `${cfg.protocol}://${cfg.host}:${cfg.port}`;
  }

  snapshot() {
    const cfg = this.store.config;
    return {
      status: this.status,
      error: this.error,
      since: this.since,
      msgCount: this.msgCount,
      lastMessageAt: this.lastMessageAt,
      url: cfg.host ? this.urlOf(cfg) : '',
      subscribed: this.subscribed,
    };
  }

  setStatus(status, error = '') {
    this.status = status;
    this.error = error || '';
    this.since = Date.now();
    this.bus.emit('event', { type: 'mqtt', status: this.snapshot() });
  }

  start() {
    this.stop();
    const cfg = this.store.config;
    if (!cfg.enabled || !cfg.host) {
      this.setStatus('idle', cfg.enabled ? '未填写服务器地址' : '已关闭连接');
      return;
    }
    const url = this.urlOf(cfg);
    this.setStatus('connecting');
    const opts = {
      clientId: cfg.clientId,
      username: cfg.username || undefined,
      password: cfg.password || undefined,
      clean: true,
      reconnectPeriod: 5000,
      connectTimeout: 15000,
      keepalive: 60,
      protocolVersion: 4,
      protocolId: 'MQTT',
    };
    console.log('[mqtt] connecting to', url, 'clientId=', cfg.clientId);
    let client;
    try {
      client = mqtt.connect(url, opts);
    } catch (e) {
      this.setStatus('error', e.message);
      return;
    }
    this.client = client;

    client.on('connect', () => {
      this.setStatus('connected');
      this.subscribed = [];
      const topics = String(cfg.subscribeTopic || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      topics.forEach((t) => {
        client.subscribe(t, { qos: cfg.qos }, (err) => {
          if (err) console.error('[mqtt] subscribe failed', t, err.message);
          else this.subscribed.push(t);
        });
      });
      this.msgCount = this.msgCount || 0;
      this.bus.emit('event', { type: 'mqtt', status: this.snapshot() });
    });

    client.on('reconnect', () => this.setStatus('connecting', '正在重连…'));
    client.on('close', () => {
      if (this.status === 'connected') this.setStatus('disconnected');
    });
    client.on('offline', () => this.setStatus('disconnected', '网络离线'));
    client.on('error', (err) => {
      this.setStatus('error', err && err.message ? err.message : String(err));
    });
    client.on('message', (topic, payload) => {
      this.msgCount++;
      this.lastMessageAt = Date.now();
      this.handleMessage(topic, payload.toString());
    });
  }

  handleMessage(topic, payloadStr) {
    const cfg = this.store.config;
    // 忽略自己下发的指令回显（订阅范围通常覆盖了指令主题）
    const isCmdTopic = this.store.devices.some((d) => d.cmdTopic && d.cmdTopic === topic);
    if (isCmdTopic) return;
    let dev = this.store.findDeviceByTopic(topic);
    if (!dev) {
      if (!cfg.autoDiscover) return;
      // 指令类主题不参与自动发现（set / cmd / command 等）
      const lastSeg = (topic.split('/').filter(Boolean).pop() || '').toLowerCase();
      if (['set', 'cmd', 'command', 'write', 'sub', 'get'].includes(lastSeg)) return;
      // 只有能解析出开/关状态的主题才自动建设备，避免把无关主题（心跳、日志）建成设备
      const preview = parseState(payloadStr, { onValue: 'on', offValue: 'off' });
      if (!preview) return;
      dev = this.store.createAutoDevice(topic);
      this.bus.emit('event', { type: 'devices', reason: 'discovered' });
    }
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
    const cfg = this.store.config;
    if (!this.client || this.status !== 'connected') {
      throw new Error('MQTT 未连接，指令未发送');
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

  async command(device, command, source = 'manual', note = '') {
    if (!device) throw new Error('设备不存在');
    let finalCmd = command;
    if (command === 'toggle') finalCmd = device.state === 'on' ? 'off' : 'on';
    if (finalCmd !== 'on' && finalCmd !== 'off') throw new Error('指令不合法');
    const payload = finalCmd === 'on' ? device.onPayload : device.offPayload;
    await this.publish(device.cmdTopic, payload);
    const res = this.store.setDeviceState(device.id, finalCmd, source, note);
    this.bus.emit('event', { type: 'device', id: device.id, state: finalCmd, at: Date.now(), src: source });
    return { state: finalCmd, changed: !!(res && res.changed) };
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

  reconfigure() {
    this.stop();
    setTimeout(() => this.start(), 200);
  }
}

module.exports = { MqttService, parseState };
