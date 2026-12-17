'use strict';

const TOKEN_KEY = 'phone_admin_token';
let TOKEN = localStorage.getItem(TOKEN_KEY) || '';
let USERS = [];
let DEVICES = [];
let ME = null;
let editingUserId = null;
let editingDeviceId = null;
let editingRuleId = null;
let mqttSnapshot = { config: {}, rules: [], clients: [], status: {} };

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

async function api(path, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  if (TOKEN) headers['x-token'] = TOKEN;
  const res = await fetch(path, Object.assign({}, options, { headers }));
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (res.status === 401) {
    clearAdminToken();
    showLogin();
    throw new Error('未登录或登录已过期');
  }
  if (!res.ok) throw new Error((data && data.error) || '请求失败 ' + res.status);
  return data;
}

function clearAdminToken() {
  TOKEN = '';
  localStorage.removeItem(TOKEN_KEY);
}

function showLogin() { $('#login').hidden = false; $('#app').hidden = true; }
function showApp() { $('#login').hidden = true; $('#app').hidden = false; }
function closeModals() { $$('.modal').forEach((m) => { m.hidden = true; }); }

async function load() {
  const [users, devices] = await Promise.all([api('/api/admin/users'), api('/api/admin/devices')]);
  USERS = users.users || [];
  DEVICES = devices.devices || [];
  renderUsers();
  renderDevices();
}

function renderUsers() {
  $('#userCount').textContent = `${USERS.length} 个用户`;
  const box = $('#userList');
  if (!USERS.length) { box.innerHTML = '<div class="empty">还没有用户，点右上角添加。</div>'; return; }
  box.innerHTML = USERS.map((u) => {
    const deviceCount = DEVICES.filter((d) => d.ownerId === u.id).length;
    const isAdmin = u.role === 'admin';
    return `
      <div class="row">
        <span class="row-main">
          <strong>${esc(u.username)}</strong>
          <em>${isAdmin ? '管理员（仅后台）' : '普通用户'} · ${deviceCount} 台设备 · ID ${esc(u.id)}</em>
        </span>
        ${isAdmin ? '' : `<button class="btn ghost" type="button" data-edit-user="${esc(u.id)}">编辑</button>`}
        ${isAdmin ? '' : `<button class="btn ghost" type="button" data-reset-user="${esc(u.id)}">重置密码</button>`}
      </div>`;
  }).join('');

  $$('[data-edit-user]', box).forEach((b) => b.addEventListener('click', () => openUserEdit(USERS.find((u) => u.id === b.dataset.editUser))));
  $$('[data-reset-user]', box).forEach((b) => b.addEventListener('click', async () => {
    const pwd = prompt('请输入新密码（至少 4 位）');
    if (!pwd) return;
    try {
      await api(`/api/admin/users/${b.dataset.resetUser}/reset-password`, { method: 'POST', body: JSON.stringify({ password: pwd }) });
      toast('密码已重置');
      await load();
    } catch (e) { toast(e.message); }
  }));
}

function renderDevices() {
  $('#deviceCount').textContent = `${DEVICES.length} 台设备`;
  const box = $('#deviceList');
  if (!DEVICES.length) { box.innerHTML = '<div class="empty">还没有设备，点右上角添加。</div>'; return; }
  const typeLabels = { 'mqtt-tcp': 'MQTT-TCP', 'mqtt-ws': 'MQTT-WebSocket', 'ev': '智能电动车' };
  box.innerHTML = DEVICES.map((d) => {
    const type = d.type || (d.kind === 'ev' ? 'ev' : 'mqtt-tcp');
    const kind = typeLabels[type] || typeLabels['mqtt-tcp'];
    const detail = type === 'ev'
      ? (d.evMachineNo || d.evAccount || '电动车账号')
      : (d.brokerHost || d.stateTopic || '未设置主题');
    return `
      <div class="row">
        <span class="row-main">
          <strong>${esc(d.name)}</strong>
          <em>${esc(d.ownerName || '未知用户')} · ${kind} · ${esc(detail)}</em>
        </span>
        <button class="btn ghost" type="button" data-edit-device="${esc(d.id)}">编辑</button>
      </div>`;
  }).join('');

  $$('[data-edit-device]', box).forEach((b) => b.addEventListener('click', () => openDeviceEdit(DEVICES.find((d) => d.id === b.dataset.editDevice))));
}

function fillOwnerSelect(selectedId) {
  const select = $('#deviceOwner');
  const users = USERS.filter((u) => u.role !== 'admin');
  select.innerHTML = users.map((u) => `<option value="${esc(u.id)}">${esc(u.username)}</option>`).join('');
  if (selectedId && users.some((u) => u.id === selectedId)) select.value = selectedId;
  if (!select.value && users.length) select.value = users[0].id;
}

function syncDeviceKind() {
  const kind = $('#deviceKind').value;
  $('#mqttFields').hidden = !(kind === 'mqtt-tcp' || kind === 'mqtt-ws');
  $('#evFields').hidden = kind !== 'ev';
}

function clearDeviceForm() {
  $('#deviceName').value = '';
  $('#mqttHost').value = '';
  $('#mqttPort').value = '1883';
  $('#mqttPath').value = '/mqtt';
  $('#mqttClient').value = '';
  $('#mqttUser').value = '';
  $('#mqttPass').value = '';
  $('#mqttSubscribe').value = '';
  $('#mqttPublish').value = '';
  $('#stateTopic').value = '';
  $('#cmdTopic').value = '';
  $('#onPayload').value = 'on';
  $('#offPayload').value = 'off';
  $('#evAccount').value = '';
  $('#evPassword').value = '';
  $('#evMachineNo').value = '';
}

function openUserAdd() {
  editingUserId = null;
  $('#userModalTitle').textContent = '添加用户';
  $('#userPwdLabel').textContent = '初始密码';
  $('#userName').value = '';
  $('#userPassword').value = '';
  $('#userModal').hidden = false;
}

function openUserEdit(user) {
  if (!user) return;
  editingUserId = user.id;
  $('#userModalTitle').textContent = '编辑用户';
  $('#userPwdLabel').textContent = '新密码（留空不改）';
  $('#userName').value = user.username;
  $('#userPassword').value = '';
  $('#userModal').hidden = false;
}

function openDeviceAdd() {
  editingDeviceId = null;
  $('#deviceModalTitle').textContent = '添加设备';
  clearDeviceForm();
  fillOwnerSelect();
  $('#deviceKind').value = 'mqtt-tcp';
  syncDeviceKind();
  $('#deviceModal').hidden = false;
}

function openDeviceEdit(d) {
  if (!d) return;
  editingDeviceId = d.id;
  $('#deviceModalTitle').textContent = '编辑设备';
  clearDeviceForm();
  fillOwnerSelect(d.ownerId);
  $('#deviceKind').value = d.type || (d.kind === 'ev' ? 'ev' : 'mqtt-tcp');
  const b = d.brokerAdmin || {};
  $('#deviceName').value = d.name || '';
  $('#mqttHost').value = b.host || '';
  $('#mqttPort').value = b.port || 1883;
  $('#mqttPath').value = b.path || '/mqtt';
  $('#mqttClient').value = b.clientId || '';
  $('#mqttUser').value = b.username || '';
  $('#mqttPass').value = b.password || '';
  $('#mqttSubscribe').value = b.subscribeTopic || '';
  $('#mqttPublish').value = b.publishTopic || '';
  $('#stateTopic').value = d.stateTopic || '';
  $('#cmdTopic').value = d.cmdTopic || '';
  $('#onPayload').value = d.onPayload || 'on';
  $('#offPayload').value = d.offPayload || 'off';
  $('#evAccount').value = d.evAccount || '';
  $('#evPassword').value = d.evPassword || '';
  $('#evMachineNo').value = d.evMachineNo || '';
  syncDeviceKind();
  $('#deviceModal').hidden = false;
}

$('#deviceKind').addEventListener('change', syncDeviceKind);

$('#btnAddUser').addEventListener('click', openUserAdd);
$('#btnAddDevice').addEventListener('click', openDeviceAdd);
$('#userCancel').addEventListener('click', closeModals);
$('#deviceCancel').addEventListener('click', closeModals);
$('#pwdCancel').addEventListener('click', closeModals);

$('#userSave').addEventListener('click', async () => {
  const username = $('#userName').value.trim();
  const password = $('#userPassword').value;
  if (!username) return toast('请填写账号');
  if (editingUserId) {
    try {
      await api(`/api/admin/users/${editingUserId}`, { method: 'PUT', body: JSON.stringify({ username, newPassword: password }) });
      toast('用户已更新');
      closeModals();
      await load();
    } catch (e) { toast(e.message); }
  } else {
    if (password.length < 4) return toast('密码至少 4 位');
    try {
      await api('/api/admin/users', { method: 'POST', body: JSON.stringify({ username, password, role: 'user' }) });
      toast('用户已添加');
      closeModals();
      await load();
    } catch (e) { toast(e.message); }
  }
});

$('#deviceSave').addEventListener('click', async () => {
  const ownerId = $('#deviceOwner').value;
  const type = $('#deviceKind').value;
  const name = $('#deviceName').value.trim();
  if (!ownerId) return toast('请选择归属用户');
  if (!name) return toast('请填写设备名称');
  const device = {
    type,
    name,
    stateTopic: $('#stateTopic').value.trim(),
    cmdTopic: $('#cmdTopic').value.trim(),
    onPayload: $('#onPayload').value.trim() || 'on',
    offPayload: $('#offPayload').value.trim() || 'off',
    evAccount: $('#evAccount').value.trim(),
    evPassword: $('#evPassword').value,
    evMachineNo: $('#evMachineNo').value.trim(),
  };
  const broker = {
    protocol: type === 'mqtt-ws' ? 'ws' : 'mqtt',
    name: name,
    host: $('#mqttHost').value.trim(),
    port: Number($('#mqttPort').value) || 1883,
    path: $('#mqttPath').value.trim() || '/mqtt',
    clientId: $('#mqttClient').value.trim(),
    username: $('#mqttUser').value,
    password: $('#mqttPass').value,
    subscribeTopic: $('#mqttSubscribe').value.trim(),
    publishTopic: $('#mqttPublish').value.trim(),
    qos: 0,
    retain: false,
    autoDiscover: true,
  };
  if (type !== 'ev' && !device.stateTopic) return toast('请填写状态主题');
  if (type === 'ev' && !device.evAccount) return toast('请填写电动车账号');
  if (type === 'ev' && !device.evPassword) return toast('请填写电动车密码');
  const payload = { ownerId, device, broker };
  try {
    if (editingDeviceId) {
      await api(`/api/admin/devices/${editingDeviceId}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('设备已更新');
    } else {
      await api('/api/admin/devices', { method: 'POST', body: JSON.stringify(payload) });
      toast('设备已添加');
    }
    closeModals();
    await load();
  } catch (e) { toast(e.message); }
});

$('#btnChangePwd').addEventListener('click', () => {
  $('#adminUserName').value = ME ? ME.username : '';
  $('#adminOld').value = '';
  $('#adminNew').value = '';
  $('#adminConfirm').value = '';
  $('#pwdModal').hidden = false;
});

$('#pwdSave').addEventListener('click', async () => {
  const username = $('#adminUserName').value.trim();
  const oldPassword = $('#adminOld').value;
  const newPassword = $('#adminNew').value;
  const confirmPassword = $('#adminConfirm').value;
  if (!oldPassword) return toast('请填写旧密码');
  if (newPassword) {
    if (newPassword.trim().length < 4) return toast('新密码至少 4 位');
    if (newPassword !== confirmPassword) return toast('两次输入的新密码不一致');
  }
  try {
    const r = await api('/api/auth/account', { method: 'POST', body: JSON.stringify({ username, oldPassword, newPassword }) });
    ME = r.user;
    toast('管理员账号密码已修改');
    closeModals();
  } catch (e) { toast(e.message); }
});

$('#btnLogout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  clearAdminToken();
  showLogin();
});

async function loadMqttSnapshot() {
  mqttSnapshot = await api('/api/admin/mqtt-broker');
  renderMqttConfig();
  renderMqttClients();
}

function renderMqttConfig() {
  const cfg = mqttSnapshot.config || {};
  const status = mqttSnapshot.status || {};
  $('#mqttEnabled').checked = cfg.enabled !== false;
  $('#mqttTcpPort').value = cfg.tcpPort || 11883;
  $('#mqttWsPort').value = cfg.wsPort || 18083;
  $('#mqttWssPort').value = cfg.wssPort || 18084;
  $('#mqttWsPath').value = cfg.wsPath || '/mqtt';
  $('#mqttMode').value = cfg.mode === 'whitelist' ? 'whitelist' : 'blacklist';
  $('#mqttAnonymous').value = cfg.anonymous === false ? '0' : '1';
  const versions = cfg.protocolVersions || [];
  $('#proto311').checked = versions.includes('3.1.1');
  $('#proto5').checked = versions.includes('5.0');
  const qos = cfg.qosSupport || [];
  $('#qos0').checked = qos.includes(0);
  $('#qos1').checked = qos.includes(1);
  $('#qos2').checked = qos.includes(2);
  const statusText = [
    `TCP ${status.tcp ? '已监听' : '未监听'}`,
    `WS ${status.ws ? '已监听' : '未监听'}`,
    `WSS 未配置 TLS 证书`,
  ].join(' · ');
  $('#mqttStatus').textContent = statusText;
}

function renderMqttClients() {
  const clients = mqttSnapshot.clients || [];
  const rules = mqttSnapshot.rules || [];
  $('#mqttClientCount').textContent = `${clients.length} 个在线客户端 · ${rules.length} 条规则`;
  const clientHtml = clients.map((c) => `
    <div class="client-card">
      <strong>${esc(c.id || '')}</strong>
      <em>用户：${esc(c.username || '-')} · IP：${esc(c.ip || '-')} · 传输：${esc(c.transport || '-')}</em>
      <em>订阅：${esc((c.subscriptions || []).join(', ') || '无')}</em>
      <div class="card-actions">
        <button class="small-btn" type="button" data-kick-client="${esc(c.id)}">断开连接</button>
        <button class="small-btn" type="button" data-block-client="${esc(c.id)}">加入黑名单</button>
      </div>
    </div>`).join('');
  const ruleLabel = { clientId: 'Client ID', username: '用户名', ip: 'IP 地址' };
  const ruleHtml = rules.map((r) => `
    <div class="rule-card">
      <strong>${esc(ruleLabel[r.matchType] || r.matchType)}：${esc(r.value)}</strong>
      <em>主题：${esc((r.topics || []).join(', ') || '全部')} · ${esc(r.note || '')}</em>
      <div class="card-actions">
        <button class="small-btn" type="button" data-edit-rule="${esc(r.id)}">编辑</button>
        <button class="small-btn" type="button" data-delete-rule="${esc(r.id)}">删除</button>
      </div>
    </div>`).join('');
  $('#mqttClients').innerHTML = `<div class="panel-title" style="padding:10px 6px 4px">在线客户端</div>${clientHtml || '<div class="empty">暂无客户端连接</div>'}
    <div class="panel-title" style="padding:14px 6px 4px">黑白名单规则</div>${ruleHtml || '<div class="empty">暂无规则</div>'}`;

  $$('[data-kick-client]', $('#mqttClients')).forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/mqtt/clients/${encodeURIComponent(b.dataset.kickClient)}/kick`, { method: 'POST' });
    toast('已断开连接');
    await loadMqttSnapshot();
  }));
  $$('[data-block-client]', $('#mqttClients')).forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/mqtt/clients/${encodeURIComponent(b.dataset.blockClient)}/block`, { method: 'POST' });
    toast('已加入黑名单');
    await loadMqttSnapshot();
  }));
  $$('[data-edit-rule]', $('#mqttClients')).forEach((b) => b.addEventListener('click', () => {
    const rule = (mqttSnapshot.rules || []).find((r) => r.id === b.dataset.editRule);
    if (rule) openRuleEdit(rule);
  }));
  $$('[data-delete-rule]', $('#mqttClients')).forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/mqtt/rules/${b.dataset.deleteRule}`, { method: 'DELETE' });
    toast('规则已删除');
    await loadMqttSnapshot();
  }));
}

function openRuleEdit(rule) {
  editingRuleId = rule ? rule.id : null;
  $('#ruleModalTitle').textContent = rule ? '编辑 MQTT 规则' : '添加 MQTT 规则';
  $('#ruleMatchType').value = rule ? rule.matchType : 'clientId';
  $('#ruleValue').value = rule ? rule.value : '';
  $('#ruleTopics').value = rule ? (rule.topics || []).join(', ') : '';
  $('#ruleNote').value = rule ? rule.note : '';
  $('#ruleModal').hidden = false;
}

$('#btnMqttBroker').addEventListener('click', async () => {
  $('#mqttPage').hidden = false;
  try { await loadMqttSnapshot(); } catch (e) { toast(e.message); }
});
$('#btnBackAdmin').addEventListener('click', () => { $('#mqttPage').hidden = true; });
$('#btnAddRule').addEventListener('click', () => openRuleEdit(null));
$('#ruleCancel').addEventListener('click', closeModals);
$('#ruleSave').addEventListener('click', async () => {
  const body = {
    matchType: $('#ruleMatchType').value,
    value: $('#ruleValue').value.trim(),
    topics: $('#ruleTopics').value.split(',').map((s) => s.trim()).filter(Boolean),
    note: $('#ruleNote').value.trim(),
    allowPublish: true,
  };
  if (!body.value) return toast('请填写匹配值');
  try {
    if (editingRuleId) {
      await api(`/api/admin/mqtt/rules/${editingRuleId}`, { method: 'PUT', body: JSON.stringify(body) });
    } else {
      await api('/api/admin/mqtt/rules', { method: 'POST', body: JSON.stringify(body) });
    }
    toast('规则已保存');
    closeModals();
    await loadMqttSnapshot();
  } catch (e) { toast(e.message); }
});
$('#mqttSaveConfig').addEventListener('click', async () => {
  const config = {
    enabled: $('#mqttEnabled').checked,
    tcpPort: Number($('#mqttTcpPort').value) || 11883,
    wsPort: Number($('#mqttWsPort').value) || 18083,
    wssPort: Number($('#mqttWssPort').value) || 18084,
    wsPath: $('#mqttWsPath').value.trim() || '/mqtt',
    mode: $('#mqttMode').value,
    anonymous: $('#mqttAnonymous').value === '1',
    protocolVersions: [
      $('#proto311').checked ? '3.1.1' : null,
      $('#proto5').checked ? '5.0' : null,
    ].filter(Boolean),
    qosSupport: [
      $('#qos0').checked ? 0 : null,
      $('#qos1').checked ? 1 : null,
      $('#qos2').checked ? 2 : null,
    ].filter((q) => q !== null),
  };
  try {
    mqttSnapshot = await api('/api/admin/mqtt-broker', { method: 'PUT', body: JSON.stringify(config) });
    renderMqttConfig();
    toast('MQTT 配置已保存');
  } catch (e) { toast(e.message); }
});

async function doLogin() {
  const username = $('#loginUser').value.trim();
  const password = $('#loginPwd').value;
  $('#loginErr').textContent = '';
  if (!username || !password) return $('#loginErr').textContent = '请填写管理员账号和密码';
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, scope: 'admin' }),
    });
    const d = await res.json();
    if (!res.ok || !d.ok) throw new Error(d.error || '登录失败');
    TOKEN = d.token;
    ME = d.user || null;
    localStorage.setItem(TOKEN_KEY, TOKEN);
    showApp();
    await load();
  } catch (e) {
    $('#loginErr').textContent = e.message || '连接服务器失败';
  }
}

$('#loginBtn').addEventListener('click', doLogin);
$('#loginPwd').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });

if (TOKEN) {
  (async () => {
    try {
      const auth = await api('/api/auth');
      ME = auth.user || null;
      await load();
    } catch (e) {
      clearAdminToken();
      showLogin();
      $('#loginErr').textContent = e.message || '加载失败';
    }
  })();
} else {
  showLogin();
}
