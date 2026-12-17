'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

let TOKEN = localStorage.getItem('home_token') || '';
const S = {
  user: null,
  config: {},
  brokers: [],
  devices: [],
  automations: [],
  mqtt: { status: 'idle' },
  version: '',
  retainDays: 30,
  openHistoryId: null,
  currentTab: 'list',
};

/* ================= utils ================= */
function pad(n) { return String(n).padStart(2, '0'); }
function fmtHM(ts) { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function fmtHMS(ts) { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function sameDay(a, b) {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}
function dayLabel(ts) {
  const now = Date.now();
  const d = new Date(ts);
  if (sameDay(ts, now)) return '今天 · ' + `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (sameDay(ts, now - 86400000)) return '昨天 · ' + `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 周${'日一二三四五六'[d.getDay()]}`;
}
function durText(ms) {
  if (ms < 0) ms = 0;
  if (ms < 60000) return Math.max(1, Math.round(ms / 1000)) + ' 秒';
  const m = Math.floor(ms / 60000);
  const h = Math.floor(m / 60);
  if (h >= 24) return `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
  if (h > 0) return `${h} 小时 ${m % 60} 分`;
  return `${m} 分钟`;
}
function esc(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => (el.hidden = true), 220);
  }, 2200);
}

/* ================= api ================= */
async function api(path, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  if (TOKEN) headers['x-token'] = TOKEN;
  const res = await fetch(path, Object.assign({}, options, { headers }));
  if (res.status === 401) {
    showLogin();
    throw new Error('需要登录')
  }
  let data = null;
  try {
    data = await res.json();
  } catch (_) {}
  if (!res.ok) throw new Error((data && data.error) || '请求失败 ' + res.status);
  return data;
}

/* ================= login ================= */
function showLogin() {
  $('#login').hidden = false;
  $('#app').hidden = true;
}
function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  const adminRow = $('#adminRow');
  if (adminRow) adminRow.hidden = !(S.user && S.user.role === 'admin');
}

async function checkAuth() {
  try {
    const r = await fetch('/api/auth', { headers: TOKEN ? { 'x-token': TOKEN } : {} });
    const d = await r.json();
    if (d.authorized) {
      TOKEN = d.token || TOKEN;
      S.user = d.user;
      localStorage.setItem('home_token', TOKEN);
      showApp();
      await start();
      return;
    }
  } catch (_) {}
  showLogin();
}

$('#loginBtn').addEventListener('click', async () => {
  const username = $('#loginUser').value.trim();
  const pwd = $('#loginPwd').value;
  if (!username || !pwd) return;
  try {
    const r = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: pwd }),
    });
    const d = await r.json();
    if (r.ok && d.ok) {
      TOKEN = d.token;
      S.user = d.user;
      localStorage.setItem('home_token', TOKEN);
      $('#loginErr').textContent = '';
      showApp();
      await start();
    } else {
      $('#loginErr').textContent = d.error || '账号或密码不正确';
    }
  } catch (e) {
    $('#loginErr').textContent = '连接服务器失败';
  }
});
$('#loginPwd').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#loginBtn').click();
});

async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  TOKEN = '';
  S.user = null;
  localStorage.removeItem('home_token');
  showLogin();
}

/* ================= boot ================= */
async function start() {
  await refreshAll();
  connectSSE();
  // 连接状态由 SSE 实时推送（mqtt 事件带 brokerId），这里再兜底 30 秒拉一次整体状态
  setInterval(() => {
    refreshAll().catch(() => {});
  }, 30000);
}

function onlineWindow(d) {
  const broker = (S.brokers || []).find((b) => b.id === d.brokerId) || S.config || {};
  return (broker.offlineTimeoutSec || 180) * 1000;
}

async function refreshAll() {
  try {
    const d = await api('/api/bootstrap');
    S.user = d.user || S.user;
    showApp();
    S.brokers = d.brokers || [];
    S.config = S.brokers[0] || {};
    S.devices = d.devices;
    S.automations = d.automations;
    S.mqtt = d.mqtt;
    S.version = d.version;
    S.retainDays = d.retainDays;
    showApp();
    renderAll();
  } catch (e) {
    console.error(e);
  }
}

let refreshTimer = null;
async function refreshDevices() {
  try {
    const d = await api('/api/devices');
    S.devices = d.devices;
    renderDevices();
  } catch (_) {}
}
async function refreshAutomations() {
  try {
    const d = await api('/api/automations');
    S.automations = d.automations;
    renderAutomations();
  } catch (_) {}
}

function connectSSE() {
  const url = '/api/events' + (TOKEN ? '?token=' + encodeURIComponent(TOKEN) : '');
  const es = new EventSource(url);
  es.onmessage = (ev) => {
    let e = null;
    try {
      e = JSON.parse(ev.data);
    } catch (_) {
      return;
    }
    handleEvent(e);
  };
  es.onerror = () => setPill('disconnected');
}

let renderPending = false;
function scheduleRender() {
  if (renderPending) return;
  renderPending = true;
  setTimeout(() => {
    renderPending = false;
    renderDevices();
  }, 400);
}

function handleEvent(e) {
  if (!e || !e.type) return;
  switch (e.type) {
    case 'hello':
      refreshAll();
      break;
    case 'mqtt': {
      S.mqtt = e.status;
      if (e.brokerId && e.broker) {
        const idx = (S.brokers || []).findIndex((b) => b.id === e.brokerId);
        if (idx >= 0) S.brokers[idx] = Object.assign({}, S.brokers[idx], e.broker);
        else S.brokers = (S.brokers || []).concat([e.broker]);
        renderDevices();
      }
      renderPill();
      renderMe();
      break;
    }
    case 'device': {
      const d = S.devices.find((x) => x.id === e.id);
      if (d) {
        d.state = e.state;
        d.lastSeen = Date.now();
        d.online = true;
      }
      scheduleRender();
      if (S.openHistoryId === e.id) reloadHistory(e.id);
      break;
    }
    case 'device-seen': {
      const d = S.devices.find((x) => x.id === e.id);
      if (d) {
        d.lastSeen = Date.now();
        d.online = true;
      }
      scheduleRender();
      break;
    }
    case 'ev-conn': {
      const d = S.devices.find((x) => x.id === e.deviceId);
      if (d) {
        d.evStatus = e.status;
        d.ev = Object.assign({}, d.ev || {}, { status: e.status, error: e.error || '' });
        d.online = e.status === 'connected';
      }
      scheduleRender();
      break;
    }
    case 'ev-state':
    case 'ev-action':
      scheduleRender();
      break;
    case 'devices':
      refreshDevices();
      break;
    case 'automations':
      refreshAutomations();
      break;
    default:
      break;
  }
}
