'use strict';

let TOKEN = localStorage.getItem('home_token') || '';
let USERS = [];
let DEVICES = [];
let ME = null;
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
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.hidden = true, 220); }, 2200);
}

async function api(path, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  if (TOKEN) headers['x-token'] = TOKEN;
  const res = await fetch(path, Object.assign({}, options, { headers }));
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (res.status === 401) { location.href = '/'; throw new Error('未登录'); }
  if (!res.ok) throw new Error((data && data.error) || '请求失败 ' + res.status);
  return data;
}

async function load() {
  const [u, d, me] = await Promise.all([api('/api/admin/users'), api('/api/admin/devices'), api('/api/auth')]);
  USERS = u.users || [];
  DEVICES = d.devices || [];
  ME = me.user || null;
  if (ME) $('#adminUser').value = ME.username;
  renderUsers();
  renderDevices();
  renderOwnerSelect();
}

function renderUsers() {
  const box = $('#userList');
  if (!USERS.length) { box.innerHTML = '<div class="empty-text">还没有用户</div>'; return; }
  box.innerHTML = USERS.map((u) => `
    <div class="me-row">
      <span class="me-ico">${u.role === 'admin' ? '👑' : '👤'}</span>
      <span class="me-text"><strong>${esc(u.username)}</strong><em>${u.role === 'admin' ? '管理员' : '普通用户'} · ID ${esc(u.id)}</em></span>
      <button class="head-btn" data-reset="${esc(u.id)}">重置密码</button>
    </div>`).join('');
  $$('[data-reset]', box).forEach((b) => b.addEventListener('click', async () => {
    const id = b.getAttribute('data-reset');
    const pwd = prompt('请输入新密码（至少 4 位）');
    if (!pwd) return;
    try {
      await api(`/api/admin/users/${id}/reset-password`, { method: 'POST', body: JSON.stringify({ password: pwd }) });
      toast('密码已重置');
      load();
    } catch (e) { toast(e.message); }
  }));
}

function renderDevices() {
  const box = $('#deviceList');
  if (!DEVICES.length) { box.innerHTML = '<div class="empty-text">还没有设备</div>'; return; }
  box.innerHTML = DEVICES.map((d) => `
    <div class="me-row">
      <span class="me-ico">${d.kind === 'ev' ? '🛵' : '📡'}</span>
      <span class="me-text"><strong>${esc(d.name)}</strong><em>${d.kind === 'ev' ? '电动车' : 'MQTT'} · 归属 ${esc(d.ownerName || '-')} · ${d.online ? '在线' : '离线'}</em></span>
    </div>`).join('');
}

function renderOwnerSelect() {
  const sel = $('#deviceOwner');
  const old = sel.value;
  sel.innerHTML = USERS.map((u) => `<option value="${esc(u.id)}">${esc(u.username)}（${u.role === 'admin' ? '管理员' : '用户'}）</option>`).join('');
  if (USERS.some((u) => u.id === old)) sel.value = old;
}

$('#btnAddUser').addEventListener('click', async () => {
  const username = $('#newUserName').value.trim();
  const password = $('#newUserPass').value;
  const role = $('#newUserRole').value;
  if (!username || password.length < 4) return toast('请填写账号，密码至少 4 位');
  try {
    await api('/api/admin/users', { method: 'POST', body: JSON.stringify({ username, password, role }) });
    $('#newUserName').value = ''; $('#newUserPass').value = '';
    toast('用户已添加');
    load();
  } catch (e) { toast(e.message); }
});

$('#btnAdminAccount').addEventListener('click', async () => {
  const username = $('#adminUser').value.trim();
  const oldPassword = $('#adminOld').value;
  const newPassword = $('#adminNew').value;
  const confirmPassword = $('#adminConfirm').value;
  if (!oldPassword) return toast('请填写旧密码');
  if (newPassword) {
    if (newPassword.trim().length < 4) return toast('新密码至少 4 位');
    if (newPassword !== confirmPassword) return toast('两次输入的新密码不一致');
  }
  if (!username && !newPassword) return toast('请填写要修改的管理员账号或新密码');
  try {
    const r = await api('/api/auth/account', {
      method: 'POST',
      body: JSON.stringify({ username, oldPassword, newPassword }),
    });
    ME = r.user;
    $('#adminUser').value = r.user.username;
    $('#adminOld').value = ''; $('#adminNew').value = ''; $('#adminConfirm').value = '';
    toast('管理员账号密码已修改');
  } catch (e) { toast(e.message); }
});

$('#btnAddDevice').addEventListener('click', async () => {
  const ownerId = $('#deviceOwner').value;
  const name = $('#deviceName').value.trim();
  const evAccount = $('#evAccount').value.trim();
  const evPassword = $('#evPassword').value;
  const evMachineNo = $('#evMachineNo').value.trim();
  if (!ownerId) return toast('请先添加用户');
  if (!name || !evAccount || !evPassword) return toast('请填写设备名称、电动车账号和密码');
  try {
    await api('/api/devices', {
      method: 'POST',
      body: JSON.stringify({ ownerId, kind: 'ev', name, evAccount, evPassword, evMachineNo }),
    });
    $('#deviceName').value = ''; $('#evAccount').value = ''; $('#evPassword').value = ''; $('#evMachineNo').value = '';
    toast('设备已添加');
    load();
  } catch (e) { toast(e.message); }
});

$('#btnBack').addEventListener('click', () => { location.href = '/'; });
$('#btnLogout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  localStorage.removeItem('home_token');
  location.href = '/';
});

load().catch((e) => toast(e.message || '加载失败'));
