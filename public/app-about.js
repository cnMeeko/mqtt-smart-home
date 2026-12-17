'use strict';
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
      <div style="font-size:18px;font-weight:700;margin-top:6px">手机控车</div>
      <div class="sub" style="margin-top:4px">版本 v${esc(S.version)}</div>
    </div>
    <div class="form-card">
      <div class="kv"><span>运行版本</span><b>v${esc(S.version)}</b></div>
      <div class="kv"><span>镜像</span><b>${esc((sys && sys.image) || '-')}</b></div>
      <div class="kv"><span>Node</span><b>${esc((sys && sys.node) || '-')}</b></div>
      <div class="kv"><span>运行时长</span><b>${sys ? durText(sys.uptime * 1000) : '-'}</b></div>
      <div class="kv"><span>服务器</span><b>${esc((sys && sys.host) || '-')}</b></div>
      <div class="kv"><span>MQTT 连接</span><b>${(S.brokers || []).length} 条 · ${PILL_TEXT[S.mqtt.status] || '未连接'}</b></div>
      <div class="kv"><span>连接状态</span><b style="color:${S.mqtt.status === 'connected' ? 'var(--green)' : 'var(--red)'}">${PILL_TEXT[S.mqtt.status] || '未连接'}</b></div>
      <div class="kv"><span>记录保留</span><b>${S.retainDays} 天</b></div>
    </div>
    <div class="form-card" id="updBox">
      <div class="kv"><span>更新仓库</span><b>${esc((sys && sys.updateRepo) || '-')}</b></div>
    </div>
    <div class="sheet-foot" style="background:transparent;border:none;padding:0 0 8px">
      <button class="btn block ghost" id="btnCheck">检查更新</button>
    </div>
    <p class="note">后端 Docker 镜像由 GitHub Actions 构建；手机 APK 发布到 GitHub Releases，App 内检查更新后可覆盖安装，无需卸载重装。</p>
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
        toast('发现新版本，可在 App 内检查更新并覆盖安装')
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

function confirmLogout() {
  return new Promise((resolve) => {
    const view = openSheet('退出登录', null, {
      leftLabel: '取消',
      rightLabel: '退出',
      rightClass: 'danger',
      onClose: () => resolve(false),
      onRight: () => { view.close(); resolve(true); },
    });
    view.body.innerHTML = '<div class="form-card"><p style="line-height:1.7">确定要退出当前账号吗？退出后需要重新输入账号和密码。</p></div>';
  });
}

$$('.me-row[data-go]').forEach((r) =>
  r.addEventListener('click', () => {
    const go = r.getAttribute('data-go');
    if (go === 'devices') openDeviceManage();
    else if (go === 'automations') openAutomationManage();
    else if (go === 'logs') openLogs();
    else if (go === 'api') openApiDoc();
    else if (go === 'pwd') openChangePassword();
    else if (go === 'logout') confirmLogout().then((ok) => { if (ok) logout(); });
    else if (go === 'admin') location.href = '/admin';
    else if (go === 'about') openAbout();
  })
);
$('#btnGoDevice').addEventListener('click', () => openDeviceManage());
const pillConn = $('#connPill');
if (pillConn) pillConn.addEventListener('click', () => openDeviceManage());

/* 隐藏时暂停轮询（省电） */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshAll();
});

checkAuth();
