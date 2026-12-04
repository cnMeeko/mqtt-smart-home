'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'logs.json');
const MAX = 1500;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const CONN_TEXT = {
  connected: '已连接',
  connecting: '正在连接',
  disconnected: '连接断开',
  error: '连接失败',
  idle: '已关闭',
};

function uid() {
  return Date.now().toString(36) + Math.random().toString(16).slice(2, 6);
}

// 运行日志：设备连接变化、开关动作、自动化执行
class LogBook {
  constructor(store, bus) {
    this.store = store;
    this.bus = bus;
    this.entries = [];
    this.lastStatus = new Map();
    this.errLoggedAt = new Map();
    this.saveTimer = null;
  }

  init() {
    try {
      const raw = fs.readFileSync(FILE, 'utf8');
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) this.entries = arr.slice(-MAX);
    } catch (_) {
      this.entries = [];
    }
    this.bus.on('event', (e) => this.onEvent(e));
    this.prune();
  }

  onEvent(e) {
    if (!e || !e.type) return;
    if (e.type === 'mqtt') {
      const b = e.broker || {};
      const st = b.status || (e.status && e.status.status) || 'idle';
      const prev = this.lastStatus.get(b.id);
      this.lastStatus.set(b.id, st);
      if (prev === st) return;
      if (st === 'connecting' || st === 'idle') return;
      if (st === 'connected') {
        this.errLoggedAt.delete(b.id);
        this.add('conn-ok', `${b.name || '服务器'} 已连接`);
        return;
      }
      // 断开/失败：只记录从“已连接”掉下来的情况，或首次失败（同一服务器 5 分钟内不重复记）
      const fromConnected = prev === 'connected';
      const lastErr = this.errLoggedAt.get(b.id) || 0;
      if (!fromConnected && Date.now() - lastErr < 5 * 60 * 1000) return;
      this.errLoggedAt.set(b.id, Date.now());
      const word = st === 'error' ? '连接失败' : '连接断开';
      this.add(st === 'error' ? 'conn-err' : 'conn', `${b.name || '服务器'} ${word}${b.error ? '（' + b.error + '）' : ''}`);
      return;
    }
    if (e.type === 'ev-conn') {
      const d = this.store.getDevice(e.deviceId);
      if (!d) return;
      const key = 'ev:' + d.id;
      const prev = this.lastStatus.get(key);
      this.lastStatus.set(key, e.status);
      if (prev === e.status) return;
      if (e.status === 'connecting' || e.status === 'idle') return;
      if (e.status === 'connected') {
        this.errLoggedAt.delete(key);
        this.add('conn-ok', `「${d.name}」电动车后台已连接`, { deviceId: d.id });
        return;
      }
      const lastErr = this.errLoggedAt.get(key) || 0;
      if (prev !== 'connected' && Date.now() - lastErr < 5 * 60 * 1000) return;
      this.errLoggedAt.set(key, Date.now());
      this.add('conn-err', `「${d.name}」电动车后台连接失败${e.error ? '（' + e.error + '）' : ''}`, { deviceId: d.id });
      return;
    }
    if (e.type === 'ev-action') {
      const d = this.store.getDevice(e.deviceId);
      if (!d) return;
      this.add('state', `「${d.name}」${e.action || '指令'}已下发 · 手机端`, { deviceId: d.id });
      return;
    }
    if (e.type === 'device') {
      const d = this.store.getDevice(e.id);
      if (!d) return;
      const src = e.src === 'manual' ? '手机端' : e.src === 'automation' ? `自动化${e.note ? '「' + e.note + '」' : ''}` : '设备上报';
      const text = `「${d.name}」${e.state === 'on' ? '已打开' : '已关闭'} · ${src}`;
      this.add('state', text, { deviceId: d.id });
      return;
    }
    if (e.type === 'automation') {
      const a = this.store.getAutomation(e.id);
      if (!a) return;
      const dev = this.store.getDevice(a.action.deviceId);
      const cmdTxt = a.action.command === 'off' ? '关闭' : a.action.command === 'toggle' ? '切换' : '打开';
      const trig = a.trigger || {};
      const desc = trig.type === 'time' ? `定时 ${trig.at || ''}`.trim() : trig.type === 'countdown' ? `倒计时 ${trig.seconds || 0}s` : '条件触发';
      this.add('auto', `自动化「${a.name}」执行（${desc}）→ ${cmdTxt}「${dev ? dev.name : '未知设备'}」`);
    }
  }

  add(type, text, extra = {}) {
    const entry = Object.assign({ id: uid(), t: Date.now(), type, text }, extra);
    this.entries.push(entry);
    if (this.entries.length > MAX) this.entries = this.entries.slice(-MAX);
    this.scheduleSave();
    this.bus.emit('event', { type: 'log', entry });
    return entry;
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 800);
  }

  save() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(this.entries.slice(-MAX)));
    } catch (_) {}
  }

  prune() {
    this.entries = this.entries.filter((x) => x && x.t && Date.now() - x.t <= KEEP_MS);
    this.save();
  }

  list(limit = 200) {
    return this.entries
      .slice()
      .sort((a, b) => b.t - a.t)
      .slice(0, Math.max(1, Math.min(MAX, limit)));
  }
}

module.exports = { LogBook };
