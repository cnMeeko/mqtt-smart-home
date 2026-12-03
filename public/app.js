'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

let TOKEN = localStorage.getItem('home_token') || '';
const S = {
  config: {},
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
    S.config = d.config;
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
  const timeout = ((S.config && S.config.offlineTimeoutSec) || 180) * 1000;
  return d.lastSeen > 0 && Date.now() - d.lastSeen <= timeout;
}

const PILL_TEXT = { idle: '未连接', connecting: '连接中', connected: '已连接', disconnected: '已断开', error: '连接错误' };

function renderPill() {
  const pill = $('#connPill');
  const st = (S.mqtt && S.mqtt.status) || 'idle';
  pill.className = 'pill ' + st;
  pill.textContent = PILL_TEXT[st] || '未连接';
  const sub = $('#listSub');
  const cfg = S.config || {};
  if (st === 'connected') {
    sub.textContent = `已连接 ${cfg.host}:${cfg.port} · 订阅 ${cfg.subscribeTopic}`;
  } else if (st === 'connecting') {
    sub.textContent = `正在连接 ${cfg.host || ''}:${cfg.port || ''}…`;
  } else if (st === 'error' || st === 'disconnected') {
    sub.textContent = (S.mqtt && S.mqtt.error) || '连接已断开，自动重连中…';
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
          <div class="dev-topic">${esc(d.stateTopic || '未设置主题')}</div>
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
  view.addFooter(`<button class="btn primary" data-act="close-footer">关闭</button>`);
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
  const cfg = S.config || {};
  $('#meConn').textContent = cfg.host ? `${cfg.protocol.toUpperCase()} · ${cfg.host}:${cfg.port}` : '未配置';
  $('#meDevCount').textContent = (S.devices || []).length + ' 台设备';
  $('#meVersion').textContent = 'v' + (S.version || '1.0.0');
  $('#meSub').textContent = (S.mqtt && S.mqtt.status === 'connected') ? 'MQTT 已连接' : 'MQTT 未连接';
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

  const ctl = {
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
      const idx = openSheets.indexOf(ctl);
      if (idx >= 0) openSheets.splice(idx, 1);
      wrap.classList.remove('show');
      setTimeout(() => wrap.remove(), 260);
      if (S.openHistoryId && opts.isHistory) S.openHistoryId = null;
      if (opts.onClose) opts.onClose();
    },
  };
  openSheets.push(ctl);
  wrap.querySelector('[data-act="back"]').addEventListener('click', () => ctl.close());
  wrap.querySelector('[data-act="right"]').addEventListener('click', () => opts.onRight && opts.onRight(ctl));
  if (opts.rightLabel) wrap.querySelector('[data-act="right"]').hidden = false;
  return ctl;
}

function closeAllSheets() {
  while (openSheets.length) openSheets[openSheets.length - 1].close();
  S.openHistoryId = null;
}

/* ================= 连接设置 ================= */
async function openConfig() {
  const view = openSheet('连接设置', null, { leftLabel: '返回', rightLabel: '保存', rightClass: 'primary' });
  const cfg = S.config;
  const protocols = [
    ['mqtt', 'TCP'],
    ['mqtts', 'TCP + TLS'],
    ['ws', 'WebSocket'],
    ['wss', 'WebSocket + TLS'],
  ];
  view.body.innerHTML = `
    <div class="form-card">
      <div class="form-title">服务器</div>
      <div class="field col"><label>协议</label>
        <div class="seg protocol" id="cfgProto">
          ${protocols.map((p) => `<button type="button" data-v="${p[0]}" class="${cfg.protocol === p[0] ? 'active' : ''}">${p[1]}</button>`).join('')}
        </div>
      </div>
      <div class="field"><label>服务器</label><input id="cfgHost" value="${esc(cfg.host)}" placeholder="broker.emqx.io" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>端口</label><input id="cfgPort" type="number" inputmode="numeric" value="${cfg.port}"/></div>
      <div class="field"><label>路径</label><input id="cfgPath" value="${esc(cfg.path)}" placeholder="/mqtt"/></div>
      <div class="field"><label>客户端 ID</label><input id="cfgClientId" value="${esc(cfg.clientId)}" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>用户名</label><input id="cfgUser" value="${esc(cfg.username)}" placeholder="可留空" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>密码</label><input id="cfgPass" type="password" value="${esc(cfg.password)}" placeholder="可留空"/></div>
    </div>
    <div class="form-card">
      <div class="form-title">主题</div>
      <div class="field"><label>接收主题</label><input id="cfgSub" value="${esc(cfg.subscribeTopic)}" placeholder="home/#" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>发送主题</label><input id="cfgPub" value="${esc(cfg.publishTopic)}" placeholder="home/cmd" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>QoS</label>
        <select id="cfgQos"><option value="0"${cfg.qos === 0 ? ' selected' : ''}>0 最多一次</option><option value="1"${cfg.qos === 1 ? ' selected' : ''}>1 至少一次</option><option value="2"${cfg.qos === 2 ? ' selected' : ''}>2 恰好一次</option></select>
      </div>
      <div class="field"><label>保持消息</label>
        <select id="cfgRetain"><option value="0"${!cfg.retain ? ' selected' : ''}>否</option><option value="1"${cfg.retain ? ' selected' : ''}>是（retain）</option></select>
      </div>
      <div class="field"><label>自动发现</label>
        <select id="cfgAuto"><option value="1"${cfg.autoDiscover ? ' selected' : ''}>开（新主题自动建设备）</option><option value="0"${!cfg.autoDiscover ? ' selected' : ''}>关</option></select>
      </div>
      <div class="field"><label>离线判定</label><input id="cfgOffline" type="number" inputmode="numeric" value="${cfg.offlineTimeoutSec}"/></div>
      <div class="field"><label>启用连接</label>
        <select id="cfgEnabled"><option value="1"${cfg.enabled ? ' selected' : ''}>是</option><option value="0"${!cfg.enabled ? ' selected' : ''}>否</option></select>
      </div>
    </div>
    <p class="note">接收主题支持 MQTT 通配符（+ / #），多个主题用英文逗号分隔。WebSocket 协议使用「路径」，如 /mqtt。<br/>保存后会自动断开并用新参数重连，连接会一直保持并自动重连。</p>
    <div class="form-card"><div class="field"><label>当前状态</label><span class="dot-txt" id="cfgStatus"></span></div></div>
  `;
  let protocol = cfg.protocol;
  $$('#cfgProto button', view.body).forEach((b) => {
    b.addEventListener('click', () => {
      protocol = b.getAttribute('data-v');
      $$('#cfgProto button', view.body).forEach((x) => x.classList.toggle('active', x === b));
      const portEl = $('#cfgPort');
      if (['ws', 'wss'].includes(protocol) && !['ws', 'wss'].includes(cfg.protocol)) portEl.value = protocol === 'wss' ? 8084 : 8083;
      if (['mqtt', 'mqtts'].includes(protocol) && ['ws', 'wss'].includes(cfg.protocol)) portEl.value = protocol === 'mqtts' ? 8883 : 1883;
    });
  });
  $('#cfgStatus').textContent = PILL_TEXT[S.mqtt.status] || '未连接';

  view.el.querySelector('[data-act="right"]').onclick = async () => {
    const payload = {
      protocol,
      host: $('#cfgHost').value.trim(),
      port: Number($('#cfgPort').value) || 1883,
      path: $('#cfgPath').value.trim() || '/mqtt',
      clientId: $('#cfgClientId').value.trim(),
      username: $('#cfgUser').value.trim(),
      password: $('#cfgPass').value,
      subscribeTopic: $('#cfgSub').value.trim(),
      publishTopic: $('#cfgPub').value.trim(),
      qos: Number($('#cfgQos').value),
      retain: $('#cfgRetain').value === '1',
      autoDiscover: $('#cfgAuto').value === '1',
      offlineTimeoutSec: Number($('#cfgOffline').value) || 180,
      enabled: $('#cfgEnabled').value === '1',
    };
    if (!payload.host) return toast('请填写服务器地址');
    if (!payload.subscribeTopic) return toast('请填写接收主题');
    try {
      const r = await api('/api/config', { method: 'PUT', body: JSON.stringify(payload) });
      S.config = r.config;
      S.mqtt = r.mqtt;
      renderPill();
      renderMe();
      toast('已保存，正在重新连接');
      view.close();
    } catch (e) {
      toast(e.message);
    }
  };
}

/* ================= 设备管理 ================= */
async function openDeviceManage() {
  await refreshDevices();
  const view = openSheet('设备管理', null, { leftLabel: '返回', rightLabel: '添加', rightClass: 'primary' });
  renderDeviceManageList(view);
  view.el.querySelector('[data-act="right"]').onclick = () => openDeviceForm(null);
}

function renderDeviceManageList(view) {
  if (!S.devices.length) {
    view.body.innerHTML = `<div class="empty"><div class="empty-icon">📱</div><p class="empty-title">还没有设备</p><p class="empty-text">点击右上角「添加」手动新增，或在列表页等待主题数据自动发现。</p></div>`;
    return;
  }
  view.body.innerHTML =
    `<div class="me-card">` +
    S.devices
      .map(
        (d) => `<div class="me-row" style="cursor:default">
        <span class="me-ico">${d.state === 'on' ? '🟢' : d.state === 'off' ? '🔴' : '⚪'}</span>
        <span class="me-text"><strong>${esc(d.name)}${d.source === 'auto' ? '<span class="badge auto">自动发现</span>' : ''}</strong>
        <em>${esc(d.stateTopic)}${d.cmdTopic ? ' → ' + esc(d.cmdTopic) : ''}</em></span>
        <button class="head-btn" data-edit="${d.id}">编辑</button>
        <button class="head-btn" data-del="${d.id}" style="color:var(--red)">删除</button>
      </div>`
      )
      .join('') +
    `</div><p class="note">自动发现的设备会以主题最后一段命名。删除设备会同时删除其执行记录和关联自动化。</p>`;

  $$('[data-edit]', view.body).forEach((b) =>
    b.addEventListener('click', async () => {
      await openDeviceForm(b.getAttribute('data-edit'), () => renderDeviceManageList(view));
    })
  );
  $$('[data-del]', view.body).forEach((b) =>
    b.addEventListener('click', async () => {
      const id = b.getAttribute('data-del');
      const d = S.devices.find((x) => x.id === id);
      if (!confirm(`确定删除设备「${d ? d.name : ''}」？其执行记录和关联自动化会一并删除。`)) return;
      try {
        await api(`/api/devices/${id}`, { method: 'DELETE' });
        await refreshDevices();
        renderDeviceManageList(view);
        renderDevices();
        toast('已删除');
      } catch (e) {
        toast(e.message);
      }
    })
  );
}

async function openDeviceForm(id, onSaved) {
  const dev = id ? S.devices.find((d) => d.id === id) || null : null;
  const view = openSheet(id ? '编辑设备' : '添加设备', null, { leftLabel: '返回', rightLabel: '保存', rightClass: 'primary' });
  view.body.innerHTML = `
    <div class="form-card">
      <div class="field"><label>设备名称</label><input id="fName" value="${esc(dev ? dev.name : '')}" placeholder="客厅灯"/></div>
      <div class="field"><label>状态主题</label><input id="fState" value="${esc(dev ? dev.stateTopic : '')}" placeholder="home/living/state"/></div>
      <div class="field"><label>指令主题</label><input id="fCmd" value="${esc(dev ? dev.cmdTopic : '')}" placeholder="home/living/set"/></div>
    </div>
    <div class="form-card">
      <div class="form-title">指令内容（发送到指令主题的消息）</div>
      <div class="field"><label>打开指令</label><input id="fOn" value="${esc(dev ? dev.onPayload : '{"cmd":"on"}')}"/></div>
      <div class="field"><label>关闭指令</label><input id="fOff" value="${esc(dev ? dev.offPayload : '{"cmd":"off"}')}"/></div>
    </div>
    <div class="form-card">
      <div class="form-title">状态解析（可选）</div>
      <div class="field"><label>状态字段</label><input id="fField" value="${esc(dev ? dev.stateField : '')}" placeholder="留空自动识别 state/power/status…"/></div>
      <div class="field"><label>打开值</label><input id="fOnVal" value="${esc(dev ? dev.onValue : 'on')}"/></div>
      <div class="field"><label>关闭值</label><input id="fOffVal" value="${esc(dev ? dev.offValue : 'off')}"/></div>
    </div>
    <p class="note">状态主题收到数据即判定在线；上报值匹配「打开值」则显示已打开，匹配「关闭值」则显示已关闭。支持 JSON 或纯文本，例如 ON / OFF、{"power":"on"}。</p>
  `;
  view.el.querySelector('[data-act="right"]').onclick = async () => {
    const payload = {
      name: $('#fName').value.trim(),
      stateTopic: $('#fState').value.trim(),
      cmdTopic: $('#fCmd').value.trim(),
      onPayload: $('#fOn').value,
      offPayload: $('#fOff').value,
      stateField: $('#fField').value.trim(),
      onValue: $('#fOnVal').value.trim() || 'on',
      offValue: $('#fOffVal').value.trim() || 'off',
    };
    if (!payload.name) return toast('请填写设备名称');
    if (!payload.stateTopic) return toast('请填写状态主题');
    try {
      if (id) await api(`/api/devices/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      else await api('/api/devices', { method: 'POST', body: JSON.stringify(payload) });
      await refreshDevices();
      renderDevices();
      toast('已保存');
      view.close();
      if (onSaved) onSaved();
    } catch (e) {
      toast(e.message);
    }
  };
}

/* ================= 自动化管理 ================= */
async function openAutomationManage() {
  await refreshAutomations();
  const view = openSheet('自动化管理', null, { leftLabel: '返回', rightLabel: '添加', rightClass: 'primary' });
  renderAutomationManageList(view);
  view.el.querySelector('[data-act="right"]').onclick = () => openAutomationForm(null, () => renderAutomationManageList(view));
}

function renderAutomationManageList(view) {
  const arr = S.automations;
  if (!arr.length) {
    view.body.innerHTML = `<div class="empty"><div class="empty-icon">⚡</div><p class="empty-title">还没有自动化</p><p class="empty-text">点击右上角「添加」新建定时、倒计时或条件触发的规则。</p></div>`;
    return;
  }
  view.body.innerHTML =
    `<div class="me-card">` +
    arr
      .map(
        (a) => `<div class="me-row" style="cursor:default">
        <span class="me-ico">${a.enabled ? '⚡' : '⏸'}</span>
        <span class="me-text"><strong>${esc(a.name)}</strong><em>${esc(a.triggerText)} → ${esc(a.actionText)}</em></span>
        <button class="head-btn" data-edit="${a.id}">编辑</button>
        <button class="head-btn" data-del="${a.id}" style="color:var(--red)">删除</button>
      </div>`
      )
      .join('') +
    `</div>`;
  $$('[data-edit]', view.body).forEach((b) =>
    b.addEventListener('click', () => openAutomationForm(b.getAttribute('data-edit'), () => renderAutomationManageList(view)))
  );
  $$('[data-del]', view.body).forEach((b) =>
    b.addEventListener('click', async () => {
      const id = b.getAttribute('data-del');
      const a = S.automations.find((x) => x.id === id);
      if (!confirm(`确定删除自动化「${a ? a.name : ''}」？`)) return;
      try {
        await api(`/api/automations/${id}`, { method: 'DELETE' });
        await refreshAutomations();
        renderAutomationManageList(view);
        renderAutomations();
        toast('已删除');
      } catch (e) {
        toast(e.message);
      }
    })
  );
}

function openAutomationForm(id, onSaved) {
  const a = id ? S.automations.find((x) => x.id === id) : null;
  const view = openSheet(id ? '编辑自动化' : '添加自动化', null, { leftLabel: '返回', rightLabel: '保存', rightClass: 'primary' });
  const devices = S.devices;
  if (!devices.length) {
    view.body.innerHTML = `<div class="empty"><div class="empty-icon">📱</div><p class="empty-title">还没有设备</p><p class="empty-text">请先在「我的 → 设备管理」添加设备，或等待 MQTT 数据自动发现设备。</p></div>`;
    return;
  }
  const t = a ? a.trigger : { type: 'time' };
  const act = a ? a.action : { deviceId: devices[0].id, command: 'on' };
  const devOptions = (sel) =>
    devices.map((d) => `<option value="${d.id}"${d.id === sel ? ' selected' : ''}>${esc(d.name)}</option>`).join('');

  view.body.innerHTML = `
    <div class="form-card">
      <div class="field"><label>名称</label><input id="aName" value="${esc(a ? a.name : '')}" placeholder="例如：回家开灯"/></div>
    </div>
    <div class="form-card">
      <div class="form-title">触发条件</div>
      <div class="field col"><label>触发方式</label>
        <div class="seg" id="aTrig">
          <button type="button" data-v="time" class="${t.type === 'time' ? 'active' : ''}">定时</button>
          <button type="button" data-v="countdown" class="${t.type === 'countdown' ? 'active' : ''}">倒计时</button>
          <button type="button" data-v="condition" class="${t.type === 'condition' ? 'active' : ''}">设备状态</button>
        </div>
      </div>
      <div id="box-time" class="trig-box">
        <div class="field"><label>时间</label><input id="tAt" type="time" value="${esc(t.at || '07:00')}"/></div>
        <div class="field col"><label>重复（不选=每天）</label>
          <div class="days" id="tDays">
            ${['日', '一', '二', '三', '四', '五', '六']
              .map((n, i) => `<button type="button" data-d="${i}" class="${(t.days || []).includes(i) ? 'active' : ''}">${n}</button>`)
              .join('')}
          </div>
        </div>
      </div>
      <div id="box-countdown" class="trig-box">
        <div class="field"><label>时长</label><input id="cNum" type="number" inputmode="numeric" value="${
          t.seconds ? (t.seconds >= 3600 ? t.seconds / 3600 : t.seconds >= 60 ? Math.round(t.seconds / 60) : t.seconds) : 10
        }"/></div>
        <div class="field"><label>单位</label>
          <select id="cUnit">
            <option value="1"${t.seconds && t.seconds < 60 ? ' selected' : ''}>秒</option>
            <option value="60"${t.seconds && t.seconds >= 60 && t.seconds < 3600 ? ' selected' : ''}>分钟</option>
            <option value="3600"${t.seconds && t.seconds >= 3600 ? ' selected' : ''}>小时</option>
          </select>
        </div>
        <div class="field"><label>循环</label>
          <select id="cRepeat"><option value="0"${t.type === 'countdown' && !t.repeat ? ' selected' : ''}>执行一次</option><option value="1"${t.type === 'countdown' && t.repeat ? ' selected' : ''}>循环执行</option></select>
        </div>
      </div>
      <div id="box-condition" class="trig-box">
        <div class="field"><label>监测设备</label><select id="qDev">${devOptions(t.deviceId || devices[0].id)}</select></div>
        <div class="field"><label>当它变成</label>
          <select id="qState"><option value="on"${t.state !== 'off' ? ' selected' : ''}>已打开</option><option value="off"${t.state === 'off' ? ' selected' : ''}>已关闭</option></select>
        </div>
        <div class="field"><label>延迟（秒）</label><input id="qDelay" type="number" inputmode="numeric" value="${t.delaySec || 0}"/></div>
      </div>
    </div>
    <div class="form-card">
      <div class="form-title">执行动作</div>
      <div class="field"><label>操作设备</label><select id="aDev">${devOptions(act.deviceId)}</select></div>
      <div class="field"><label>动作</label>
        <select id="aCmd">
          <option value="on"${act.command === 'on' ? ' selected' : ''}>打开</option>
          <option value="off"${act.command === 'off' ? ' selected' : ''}>关闭</option>
          <option value="toggle"${act.command === 'toggle' ? ' selected' : ''}>切换</option>
        </select>
      </div>
      <div class="field"><label>启用</label>
        <select id="aEnabled"><option value="1"${a ? (a.enabled ? ' selected' : '') : ' selected'}>是</option><option value="0"${a && !a.enabled ? ' selected' : ''}>否</option></select>
      </div>
    </div>
    <p class="note">「设备状态」触发：当监测设备上报为指定状态时执行动作，可加延迟；「倒计时」从保存时开始计时，循环模式会按间隔重复。</p>
  `;

  let trigType = t.type || 'time';
  const boxes = { time: $('#box-time', view.body), countdown: $('#box-countdown', view.body), condition: $('#box-condition', view.body) };
  const syncBoxes = () => {
    Object.keys(boxes).forEach((k) => (boxes[k].hidden = k !== trigType));
  };
  syncBoxes();
  $$('#aTrig button', view.body).forEach((b) =>
    b.addEventListener('click', () => {
      trigType = b.getAttribute('data-v');
      $$('#aTrig button', view.body).forEach((x) => x.classList.toggle('active', x === b));
      syncBoxes();
    })
  );
  const daysSel = new Set(t.days || []);
  $$('#tDays button', view.body).forEach((b) =>
    b.addEventListener('click', () => {
      const d = Number(b.getAttribute('data-d'));
      if (daysSel.has(d)) daysSel.delete(d);
      else daysSel.add(d);
      b.classList.toggle('active', daysSel.has(d));
    })
  );

  view.el.querySelector('[data-act="right"]').onclick = async () => {
    const name = $('#aName').value.trim();
    if (!name) return toast('请填写自动化名称');
    const trigger = { type: trigType };
    if (trigType === 'time') {
      trigger.at = $('#tAt').value || '07:00';
      trigger.days = Array.from(daysSel);
    } else if (trigType === 'countdown') {
      const num = Number($('#cNum').value) || 1;
      trigger.seconds = num * Number($('#cUnit').value);
      trigger.repeat = $('#cRepeat').value === '1';
    } else {
      trigger.deviceId = $('#qDev').value;
      trigger.state = $('#qState').value;
      trigger.delaySec = Number($('#qDelay').value) || 0;
    }
    const payload = {
      name,
      enabled: $('#aEnabled').value === '1',
      trigger,
      action: { deviceId: $('#aDev').value, command: $('#aCmd').value },
    };
    try {
      if (id) await api(`/api/automations/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      else await api('/api/automations', { method: 'POST', body: JSON.stringify(payload) });
      await refreshAutomations();
      renderAutomations();
      toast('已保存');
      view.close();
      if (onSaved) onSaved();
    } catch (e) {
      toast(e.message);
    }
  };
}

/* ================= 关于 ================= */
async function openAbout() {
  const view = openSheet('关于', null, { leftLabel: '返回' });
  let sys = null;
  try {
    sys = await api('/api/system');
  } catch (_) {}
  const cfg = S.config;
  view.body.innerHTML = `
    <div class="form-card" style="text-align:center;padding:22px 16px">
      <div style="font-size:42px">🏠</div>
      <div style="font-size:18px;font-weight:700;margin-top:6px">MQTT 智能家居</div>
      <div class="sub" style="margin-top:4px">版本 v${esc(S.version)}</div>
    </div>
    <div class="form-card">
      <div class="kv"><span>运行版本</span><b>v${esc(S.version)}</b></div>
      <div class="kv"><span>镜像</span><b>${esc((sys && sys.image) || '-')}</b></div>
      <div class="kv"><span>Node</span><b>${esc((sys && sys.node) || '-')}</b></div>
      <div class="kv"><span>运行时长</span><b>${sys ? durText(sys.uptime * 1000) : '-'}</b></div>
      <div class="kv"><span>服务器</span><b>${esc((sys && sys.host) || '-')}</b></div>
      <div class="kv"><span>MQTT</span><b>${esc((cfg.host || '-') + ':' + (cfg.port || ''))}</b></div>
      <div class="kv"><span>连接状态</span><b style="color:${S.mqtt.status === 'connected' ? 'var(--green)' : 'var(--red)'}">${PILL_TEXT[S.mqtt.status] || '未连接'}</b></div>
      <div class="kv"><span>记录保留</span><b>${S.retainDays} 天</b></div>
    </div>
    <div class="form-card" id="updBox">
      <div class="kv"><span>更新仓库</span><b>${esc((sys && sys.updateRepo) || '-')}</b></div>
    </div>
    <div class="sheet-foot" style="background:transparent;border:none;padding:0 0 8px">
      <button class="btn block ghost" id="btnCheck">检查更新</button>
    </div>
    <p class="note">本程序由 GitHub Actions 构建 Docker 镜像，服务器上通过 Watchtower 监控 latest 标签；发布新版本后约 5 分钟内自动拉取镜像并重启完成 OTA 升级，无需手动操作。</p>
  `;
  $('#btnCheck', view.body).addEventListener('click', async () => {
    const btn = $('#btnCheck', view.body);
    btn.disabled = true;
    btn.textContent = '检查中…';
    try {
      const r = await api('/api/update/check');
      const box = $('#updBox', view.body);
      if (!r.ok) {
        box.innerHTML += `<div class="kv"><span>检查结果</span><b style="color:var(--red)">${esc(r.error || '失败')}</b></div>`;
      } else if (r.hasUpdate) {
        box.innerHTML += `<div class="kv"><span>最新版本</span><b style="color:var(--green)">v${esc(r.latest)} <span class="badge new">可更新</span></b></div>
        <div class="kv"><span>发布时间</span><b>${esc(fmtDateTime(new Date(r.publishedAt).getTime()))}</b></div>`;
        view.body.querySelector('.note').insertAdjacentHTML('beforebegin', `<div class="form-card" style="padding:14px"><div style="font-size:13.5px;line-height:1.7;white-space:pre-wrap">${esc((r.body || '').slice(0, 500))}</div></div>`);
        toast('发现新版本，Watchtower 将自动升级');
      } else {
        box.innerHTML += `<div class="kv"><span>检查结果</span><b style="color:var(--green)">已是最新版本</b></div>`;
        toast('已是最新版本');
      }
    } catch (e) {
      toast('检查更新失败：' + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '检查更新';
    }
  });
}

/* ================= tab & routing ================= */
function switchTab(tab) {
  S.currentTab = tab;
  closeAllSheets();
  $$('.page').forEach((p) => p.classList.toggle('active', p.id === 'page-' + tab));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.getAttribute('data-tab') === tab));
}
$$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.getAttribute('data-tab'))));

$$('.me-row[data-go]').forEach((r) =>
  r.addEventListener('click', () => {
    const go = r.getAttribute('data-go');
    if (go === 'config') openConfig();
    else if (go === 'devices') openDeviceManage();
    else if (go === 'automations') openAutomationManage();
    else if (go === 'about') openAbout();
  })
);
$('#btnAddAuto').addEventListener('click', () => openAutomationForm(null));
$('#btnGoConfig').addEventListener('click', () => openConfig());
$('#connPill').addEventListener('click', () => openConfig());

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshAll();
});

checkAuth();
