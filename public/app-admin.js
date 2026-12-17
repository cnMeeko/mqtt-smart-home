'use strict';

const TOKEN_KEY = 'phone_admin_token';
let TOKEN = localStorage.getItem(TOKEN_KEY) || '';
let USERS = [];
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

function showLogin() {
  $('#login').hidden = false;
  $('#app').hidden = true;
}

function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
}

async function load() {
  const [me, users] = await Promise.all([api('/api/auth'), api('/api/admin/users')]);
  ME = me.user || null;
  if (!ME || ME.role !== 'admin') throw new Error('当前账号不是管理员');
  USERS = users.users || [];
  $('#adminUser').value = ME.username;
  renderUsers();
}

function renderUsers() {
  const box = $('#userList');
  if (!USERS.length) {
    box.innerHTML = '<div class="note">还没有普通用户。添加后，用户即可使用自己的账号登录手机 App 或网页面板。</div>';
    return;
  }
  box.innerHTML = USERS.map((u) => `
    <div class="user-row">
      <span class="user-ico">${u.role === 'admin' ? '👑' : '👤'}</span>
      <span class="user-text">
        <strong>${esc(u.username)}</strong>
        <em>${u.role === 'admin' ? '管理员（本页面）' : '普通用户'} · ID ${esc(u.id)}</em>
      </span>
      ${u.role === 'admin' ? '' : `<button class="btn ghost" type="button" data-reset="${esc(u.id)}">重置密码</button>`}
    </div>`).join('');

  $$('[data-reset]', box).forEach((b) => b.addEventListener('click', async () => {
    const id = b.getAttribute('data-reset');
    const pwd = prompt('请输入新密码（至少 4 位）');
    if (!pwd) return;
    try {
      await api(`/api/admin/users/${id}/reset-password`, { method: 'POST', body: JSON.stringify({ password: pwd }) });
      toast('密码已重置');
      await load();
    } catch (e) { toast(e.message); }
  }));
}

$('#btnAddUser').addEventListener('click', async () => {
  const username = $('#newUserName').value.trim();
  const password = $('#newUserPass').value;
  if (!username) return toast('请填写账号');
  if (password.length < 4) return toast('密码至少 4 位');
  try {
    await api('/api/admin/users', { method: 'POST', body: JSON.stringify({ username, password, role: 'user' }) });
    $('#newUserName').value = '';
    $('#newUserPass').value = '';
    toast('用户已添加');
    await load();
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
    $('#adminOld').value = '';
    $('#adminNew').value = '';
    $('#adminConfirm').value = '';
    toast('管理员账号密码已修改');
  } catch (e) { toast(e.message); }
});

$('#btnLogout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  clearAdminToken();
  showLogin();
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
  load().catch((e) => {
    clearAdminToken();
    showLogin();
    $('#loginErr').textContent = e.message || '加载失败';
  });
} else {
  showLogin();
}
