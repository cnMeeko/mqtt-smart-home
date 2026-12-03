'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

let TOKEN = localStorage.getItem('home_token') || '';
const S = {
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
  return String(str == null ? '' : str).replace(/[&<>\"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' })[c]);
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
    throw new Error('需要访问口令');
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
async function checkAuth() {
  try {
    const r = await fetch('/api/auth' + (TOKEN ? '?token=' + encodeURIComponent(TOKEN) : ''));
    const d = await r.json();
    if (d.authorized) {
      $('#login').hidden = true;
      $('#app').hidden = false;
      await start();
      return;
    }
  } catch (_) {}
  showLogin();
}
$('#loginBtn').addEventListener('click', async () => {
  const pwd = $('#loginPwd').value.trim();
  if (!pwd) return;
  try {
    const r = await fetch('/api/auth?token=' + encodeURIComponent(pwd));
    const d = await r.json();
    if (d.authorized) {
      TOKEN = pwd;
      localStorage.setItem('home_token', pwd);
      $('#loginErr').textContent = '';
      $('#login').hidden = true;
      $('#app').hidden = false;
      await start();
    } else {
      $('#loginErr').textContent = '口令不正确';
    }
  } catch (e) {
    $('#loginErr').textContent = '连接服务器失败';
  }
});
$('#loginPwd').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#loginBtn').click();
});

/* ================= boot ================= */
async function start() {
  await refreshAll();
  connectSSE();
  setInterval(() => renderDevices(), 20000);
}

async function refreshAll() {
  try {
    const d = await api('/api/bootstrap');
    S.brokers = d.brokers || [];
    S.config = S.brokers[0] || {};
    S.devices = d.devices;
    S.automations = d.automations;
    S.mqtt = d.mqtt;
    S.version = d.version;
    S.retainDays = d.retainDays;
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
    case 'mqtt':
      S.mqtt = e.status;
      renderPill();
      renderMe();
      break;
    case 'device': {
      const d = S.devices.find((x) => x.id === e.id);
      if (d) {
        d.state = e.state;
        d.lastSeen = Date.now();
      }
      scheduleRender();
      if (S.openHistoryId === e.id) reloadHistory(e.id);
      break;
    }
    case 'device-seen': {
      const d = S.devices.find((x) => x.id === e.id);
      if (d) d.lastSeen = Date.now();
      scheduleRender();
      break;
    }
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

/* ================= render shell ================= */
function renderAll() {
  renderDevices();
  renderAutomations();
  renderMe();
  renderPill();
}

function setPill(status) {
  S.mqtt = Object.assign({}, S.mqtt, { status });
  renderPill();
}

function isOnline(d) {
  if (typeof d.online === 'boolean') return d.online;
  const broker = (S.brokers || []).find((b) => b.id === d.brokerId) || S.config || {};
  const timeout = (broker.offlineTimeoutSec || 180) * 1000;
  return d.lastSeen > 0 && Date.now() - d.lastSeen <= timeout;
}

const PILL_TEXT = { idle: '未连接', connecting: '连接中', connected: '已连接', disconnected: '已断开', error: '连接错误' };

function renderPill() {
  const pill = $('#connPill');
  const m = S.mqtt || {};
  const st = m.status || 'idle';
  const total = m.total !== undefined ? m.total : (S.brokers || []).length;
  const ok = m.connectedCount !== undefined ? m.connectedCount : st === 'connected' ? total : 0;
  pill.className = 'pill ' + st;
  pill.textContent = total > 1 && st === 'connected' ? `已连接 ${ok}/${total}` : PILL_TEXT[st] || '未连接';
  const sub = $('#listSub');
  const devs = (S.devices || []).length;
  if (!total) {
    sub.textContent = '尚未添加 MQTT 服务器';
    return;
  }
  if (total > 1) {
    sub.textContent =
      st === 'connected' && ok === total
        ? `${total} 台服务器全部在线 · ${devs} 台设备`
        : `${ok}/${total} 台在线 · ${devs} 台设备`;
    return;
  }
  const cfg = (S.brokers || [])[0] || S.config || {};
  if (st === 'connected') {
    sub.textContent = `已连接 ${cfg.host}:${cfg.port} · 订阅 ${cfg.subscribeTopic}`;
  } else if (st === 'connecting') {
    sub.textContent = `正在连接 ${cfg.host || ''}:${cfg.port || ''}…`;
  } else if (st === 'error' || st === 'disconnected') {
    sub.textContent = m.error || '连接已断开，自动重连中…';
  } else {
    sub.textContent = '尚未连接 MQTT 服务器';
  }
}

/* ================= 列表 ================= */
function renderDevices() {
  const list = $('#deviceList');
  const empty = $('#listEmpty');
  if (!list) return;
  if (!S.devices.length) {
    list.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  list.innerHTML = S.devices
    .map((d) => {
      const online = isOnline(d);
      const st = d.state;
      const stateTxt = st === 'on' ? '已打开' : st === 'off' ? '已关闭' : '未知';
      const stateCls = st === 'on' ? 'on' : st === 'off' ? 'off' : '';
      return `<div class="dev-row" data-id="${d.id}">
        <div class="dev-left">
          <div class="dev-name ${online ? 'online' : 'offline'}" data-name="${d.id}">${esc(d.name)}${d.source === 'auto' ? '<span class="badge auto">自动</span>' : ''}</div>
          <div class="dev-topic">${(S.brokers || []).length > 1 ? `<span class="badge">${esc(d.brokerName || '服务器')}</span> ` : ''}${esc(d.stateTopic || '未设置主题')}</div>
        </div>
        <div class="dev-state ${stateCls}">${stateTxt}</div>
        <div class="dev-actions">
          <button class="sw-btn ${st === 'on' ? 'on-active' : ''}" data-cmd="on">开</button>
          <button class="sw-btn ${st === 'off' ? 'off-active' : ''}" data-cmd="off">关</button>
        </div>
      </div>`;
    })
    .join('');

  $$('.dev-name', list).forEach((el) => {
    const id = el.getAttribute('data-name');
    bindLongPress(el, () => {
      const dev = S.devices.find((x) => x.id === id);
      if (dev) openHistory(dev);
    });
  });

  $$('.dev-actions button', list).forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = btn.closest('.dev-row');
      sendCommand(row.getAttribute('data-id'), btn.getAttribute('data-cmd'), btn);
    });
  });
}

async function sendCommand(id, cmd, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await api(`/api/devices/${id}/command`, { method: 'POST', body: JSON.stringify({ command: cmd }) });
    const d = S.devices.find((x) => x.id === id);
    if (d && r.device) Object.assign(d, r.device);
    renderDevices();
    toast(cmd === 'on' ? '已发送打开指令' : '已发送关闭指令');
  } catch (e) {
    toast(e.message || '发送失败');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindLongPress(el, cb) {
  let timer = null;
  let sx = 0, sy = 0;
  const clear = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    el.classList.remove('pressing');
  };
  el.addEventListener('pointerdown', (e) => {
    sx = e.clientX; sy = e.clientY;
    el.classList.add('pressing');
    timer = setTimeout(() => {
      timer = null;
      el.classList.remove('pressing');
      if (navigator.vibrate) navigator.vibrate(12);
      cb();
    }, 550);
  });
  el.addEventListener('pointermove', (e) => {
    if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) clear();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => el.addEventListener(ev, clear));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

/* ================= 执行记录 ================= */
let historyToken = 0;
async function openHistory(dev) {
  S.openHistoryId = dev.id;
  const view = openSheet(dev.name, null, { leftLabel: '关闭', isHistory: true });
  view.body.innerHTML = `<div class="hist-empty">正在读取执行记录…</div>`;
  view.addFooter(
    `<button class="btn primary" data-act="close-footer">关闭</button>`
  );
  view.foot.querySelector('[data-act="close-footer"]').addEventListener('click', () => {
    view.close();
    switchTab('list');
  });
  await reloadHistory(dev.id, view);
}

async function reloadHistory(id, view) {
  const my = ++historyToken;
  const target = view || null;
  try {
    const r = await api(`/api/devices/${id}/history?days=${S.retainDays || 30}`);
    if (my !== historyToken) return;
    const body = target ? target.body : null;
    if (!body) return;
    const stats = r.stats;
    const events = r.events || [];
    const devNow = r.device;
    let html = `<div class="hist-stats">
      <div class="stat"><b>${stats.total}</b><span>近 ${r.retainDays} 天记录</span></div>
      <div class="stat on"><b>${stats.on}</b><span>打开次数</span></div>
      <div class="stat off"><b>${stats.off}</b><span>关闭次数</span></div>
    </div>`;
    html += `<div class="note">当前状态：${devNow.state === 'on' ? '已打开' : devNow.state === 'off' ? '已关闭' : '未知'} · ${isOnline(devNow) ? '设备在线' : '设备离线（最后通信 ' + (devNow.lastSeen ? fmtDateTime(devNow.lastSeen) : '无') + '）'}</div>`;

    if (!events.length) {
      html += `<div class="hist-empty">近 ${r.retainDays} 天还没有执行记录<br/>设备上报状态变化后会记录在这里</div>`;
    } else {
      const rows = events.slice().reverse();
      let lastDay = '';
      html += '<div class="timeline-wrap">';
      rows.forEach((ev, idx) => {
        const label = dayLabel(ev.t);
        if (label !== lastDay) {
          if (lastDay) html += '</div></div>';
          html += `<div class="day-title">${label}</div><div class="timeline">`;
          lastDay = label;
        }
        // 持续时间：到下一次事件（时间轴倒序，所以取前一条）
        const prev = idx === 0 ? null : rows[idx - 1];
        let dur = '';
        if (prev) dur = '持续 ' + durText(prev.t - ev.t);
        else if (devNow.state === ev.s) dur = '持续 ' + durText(Date.now() - ev.t) + '（进行中）';
        const srcTxt = ev.src === 'automation' ? `自动化${ev.note ? ' · ' + ev.note : ''}` : ev.src === 'manual' ? '手机端操作' : '设备上报';
        html += `<div class="tl-row">
          <span class="tl-dot ${ev.s}"></span>
          <div class="tl-main">
            <div class="tl-act ${ev.s}">${ev.s === 'on' ? '已打开' : '已关闭'}</div>
            <div class="tl-sub">${esc(srcTxt)}${ev.p ? ' · ' + esc(ev.p).slice(0, 60) : ''}</div>
          </div>
          <div style="text-align:right">
            <div class="tl-time">${fmtHMS(ev.t)}</div>
            <div class="tl-dur">${dur}</div>
          </div>
        </div>`;
      });
      html += '</div></div>';
    }
    body.innerHTML = html;
  } catch (e) {
    if (target) target.body.innerHTML = `<div class="hist-empty">读取失败：${esc(e.message)}</div>`;
  }
}

/* ================= 自动化列表 ================= */
function renderAutomations() {
  const list = $('#autoList');
  if (!list) return;
  const arr = S.automations || [];
  $('#autoSub').textContent = arr.filter((a) => a.enabled).length + ' 条启用 / 共 ' + arr.length + ' 条';
  $('#meAutoCount').textContent = arr.length + ' 条自动化';
  $('#autoEmpty').hidden = arr.length > 0;
  if (!arr.length) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = arr
    .map((a) => {
      const dev = S.devices.find((d) => d.id === a.action.deviceId);
      const trigDev = a.trigger.type === 'condition' ? S.devices.find((d) => d.id === a.trigger.deviceId) : null;
      let trigText = a.triggerText || '';
      let actText = `打开「${dev ? dev.name : '未知设备'}」`;
      if (a.trigger.type === 'time') {
        const days = a.trigger.days && a.trigger.days.length ? a.trigger.days.map((d) => '周' + '日一二三四五六'[d]).join(' ') : '每天';
        trigText = `定时 ${a.trigger.at} · ${days}`;
      } else if (a.trigger.type === 'countdown') {
        const s = a.trigger.seconds;
        const h = s >= 3600 ? `${(s / 3600).toFixed(s % 3600 ? 1 : 0)} 小时` : s >= 60 ? `${Math.round(s / 60)} 分钟` : `${s} 秒`;
        trigText = `倒计时 ${h}${a.trigger.repeat ? ' · 循环' : ' · 一次'}`;
      } else {
        trigText = `当「${trigDev ? trigDev.name : '未知设备'}」${a.trigger.state === 'on' ? '已打开' : '已关闭'}${a.trigger.delaySec ? ` · 延迟 ${a.trigger.delaySec}s` : ''}`;
      }
      const cmdMap = { on: '打开', off: '关闭', toggle: '切换' };
      actText = `${cmdMap[a.action.command] || '打开'}「${dev ? dev.name : '未知设备'}」`;

      let nextTxt = '';
      if (a.enabled) {
        if (a.nextRun && a.nextRun > Date.now()) {
          if (a.trigger.type === 'time') {
            nextTxt = sameDay(a.nextRun, Date.now()) ? `下次执行 今天 ${fmtHM(a.nextRun)}` : `下次执行 ${fmtDateTime(a.nextRun)}`;
          } else {
            nextTxt = `下次执行 约 ${durText(a.nextRun - Date.now())} 后`;
          }
        } else if (a.trigger.type === 'condition') {
          nextTxt = '等待条件触发';
        } else {
          nextTxt = '等待调度';
        }
      } else {
        nextTxt = '已停用';
      }
      return `<div class="auto-card ${a.enabled ? '' : 'off'}" data-id="${a.id}">
        <div class="auto-head">
          <div class="auto-name">${esc(a.name)}</div>
          <label class="switch"><input type="checkbox" data-toggle="${a.id}" ${a.enabled ? 'checked' : ''}/><span></span></label>
        </div>
        <div class="auto-flow">
          <span class="tag">${esc(trigText)}</span>
          <span class="arrow">→</span>
          <span class="tag">${esc(actText)}</span>
        </div>
        <div class="auto-next">${esc(nextTxt)}</div>
        <div class="auto-ops">
          <button data-act="run" data-id="${a.id}">立即执行</button>
          <button data-act="edit" data-id="${a.id}">编辑</button>
          <button data-act="del" data-id="${a.id}">删除</button>
        </div>
      </div>`;
    })
    .join('');

  $$('[data-toggle]', list).forEach((el) => {
    el.addEventListener('change', async () => {
      try {
        await api(`/api/automations/${el.getAttribute('data-toggle')}/toggle`, { method: 'POST' });
        await refreshAutomations();
      } catch (e) {
        toast(e.message);
        el.checked = !el.checked;
      }
    });
  });
  $$('[data-act="run"]', list).forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/automations/${btn.getAttribute('data-id')}/run`, { method: 'POST' });
        toast('已执行');
        refreshAutomations();
      } catch (e) {
        toast(e.message);
      }
    });
  });
  $$('[data-act="edit"]', list).forEach((btn) => {
    btn.addEventListener('click', () => openAutomationForm(btn.getAttribute('data-id')));
  });
  $$('[data-act="del"]', list).forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      const a = S.automations.find((x) => x.id === id);
      if (!confirm(`确定删除自动化「${a ? a.name : ''}」？`)) return;
      try {
        await api(`/api/automations/${id}`, { method: 'DELETE' });
        await refreshAutomations();
        renderAutomations();
        toast('已删除');
      } catch (e) {
        toast(e.message);
      }
    });
  });
}

/* ================= 我的 ================= */
function renderMe() {
  const brokers = S.brokers || [];
  const m = S.mqtt || {};
  const ok = m.connectedCount !== undefined ? m.connectedCount : 0;
  $('#meConn').textContent = brokers.length
    ? `${brokers.length} 台服务器 · ${ok} 台在线`
    : '未配置';
  $('#meDevCount').textContent = (S.devices || []).length + ' 台设备';
  $('#meVersion').textContent = 'v' + (S.version || '1.0.0');
  $('#meSub').textContent =
    m.status === 'connected'
      ? (m.total > 1 ? `MQTT 已连接 ${ok}/${m.total}` : 'MQTT 已连接')
      : (m.total > 1 ? `MQTT ${ok}/${m.total} 台在线` : 'MQTT 未连接');
}

/* ================= sheet 容器 ================= */
const openSheets = [];

function openSheet(title, node, opts = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet';
  wrap.innerHTML = `<header class="sub-head">
      <button class="head-btn" data-act="back">${esc(opts.leftLabel || '关闭')}</button>
      <h2></h2>
      <button class="head-btn ${opts.rightClass || ''}" data-act="right" ${opts.rightLabel ? '' : 'hidden'}>${esc(opts.rightLabel || '')}</button>
    </header>
    <div class="sheet-body"></div>
    <footer class="sheet-foot" hidden></footer>`;
  wrap.querySelector('h2').textContent = title;
  if (node) wrap.querySelector('.sheet-body').append(node);
  $('#stack').append(wrap);
  requestAnimationFrame(() => wrap.classList.add('show'));

  const body = wrap.querySelector('.sheet-body');
  const foot = wrap.querySelector('.sheet-foot');

  const api_ = {
    el: wrap,
    body,
    foot,
    addFooter(html) {
      foot.innerHTML = html;
      foot.hidden = false;
      return foot;
    },
    setTitle(t) {
      wrap.querySelector('h2').textContent = t;
    },
    close() {
      const idx = openSheets.indexOf(api_);
      if (idx >= 0) openSheets.splice(idx, 1);
      wrap.classList.remove('show');
      setTimeout(() => wrap.remove(), 260);
      if (S.openHistoryId && opts.isHistory) S.openHistoryId = null;
      if (opts.onClose) opts.onClose();
    },
  };
  openSheets.push(api_);
  wrap.querySelector('[data-act="back"]').addEventListener('click', () => api_.close());
  wrap.querySelector('[data-act="right"]').addEventListener('click', () => opts.onRight && opts.onRight(api_));
  if (opts.rightLabel) wrap.querySelector('[data-act="right"]').hidden = false;
  return api_;
}

function closeAllSheets() {
  while (openSheets.length) openSheets[openSheets.length - 1].close();
  S.openHistoryId = null;
}
