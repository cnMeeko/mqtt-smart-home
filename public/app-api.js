'use strict';
/* ================= API 文档（供后续开发手机 App 使用） ================= */

const API_BASE_NOTE = '所有接口都在同一个服务器地址下，路径以 /api/ 开头；手机 App 直接用 HTTP 请求即可，不需要浏览器环境。';

const API_SECTIONS = [
  {
    title: '鉴权',
    note: '除登录接口外，所有 /api/* 请求都要在请求头带上登录返回的 token；App 里把 token 存本地，每次请求带上即可。',
    rows: [
      ['POST', '/api/auth/login', '普通端登录：{username,password,scope:"app"}；后台登录 scope:"admin"，管理员账号不能登录普通端'],
      ['GET', '/api/auth', '校验当前 token，返回 {authorized, user}'],
      ['POST', '/api/auth/account', '修改账号或密码：{oldPassword, newPassword?, username?}，返回 {user}'],
      ['POST', '/api/auth/logout', '退出当前登录'],
    ],
  },
  {
    title: '总览 / 状态',
    note: 'App 启动时拉一次 bootstrap 就能拿到全部数据，之后靠 SSE 增量更新。',
    rows: [
      ['GET', '/api/bootstrap', '全量数据：{brokers, devices, automations, mqtt, version, retainDays, serverNow}'],
      ['GET', '/api/status', '轻量状态：设备、自动化、版本、运行时长'],
      ['GET', '/api/events', 'SSE 实时事件流（见下方「实时事件」）'],
      ['GET', '/api/system', '运行信息：版本、镜像、Node、内存、设备/服务器数量'],
      ['GET', '/api/logs?limit=200', '运行日志：设备连接、开关、自动化执行'],
    ],
  },
  {
    title: '设备',
    note: '设备对象关键字段：id、name、kind（mqtt / ev）、state（on / off / null）、online（是否已连接）、stateTopic、cmdTopic、brokerId、lastSeen。',
    rows: [
      ['GET', '/api/devices', '设备列表（顺序即列表页顺序）'],
      ['POST', '/api/devices', '新增设备：MQTT 设备填 {kind:"mqtt", name, brokerId, stateTopic, cmdTopic, onPayload, offPayload}；电动车填 {kind:"ev", name, evAccount, evPassword, evMachineNo}'],
      ['PUT', '/api/devices/:id', '编辑设备（字段同上，可只传要改的）'],
      ['DELETE', '/api/devices/:id', '删除设备（连带删除执行记录和关联自动化）'],
      ['POST', '/api/devices/:id/move', '排序：{dir:"up"|"down"}，在设备管理里上移/下移一位'],
      ['POST', '/api/devices/:id/command', '开关：{command:"on"|"off"|"toggle"}，返回 {ok, state, action}'],
      ['GET', '/api/devices/:id/history?days=30', '执行记录：{events:[{t,s,src,note,p}], stats}'],
    ],
  },
  {
    title: '智能电动车',
    note: '电动车不走 MQTT，由后端登录账号后轮询车辆状态；对 App 来说和普通设备一样读 state 即可。',
    rows: [
      ['GET', '/api/devices/:id/ev', '车辆快照：{online, lat, lon, soc, lock, accPower, start, address, posDt}'],
      ['POST', '/api/devices/:id/ev/command', '车辆动作：{action:"find"|"saddleLock"|"saddleUnlock"|"lock"|"unlock"|"start"}'],
    ],
  },
  {
    title: '自动化',
    note: '触发方式：{type:"time", at:"07:30", days:[1,2,3,4,5]}、{type:"countdown", seconds, repeat}、{type:"condition", deviceId, state:"on"|"off", delaySec}；动作 {deviceId, command:"on"|"off"|"toggle"}。',
    rows: [
      ['GET', '/api/automations', '自动化列表'],
      ['POST', '/api/automations', '新增：{name, enabled, trigger, action}'],
      ['PUT', '/api/automations/:id', '编辑'],
      ['POST', '/api/automations/:id/toggle', '启用 / 停用'],
      ['POST', '/api/automations/:id/run', '立即执行一次'],
      ['DELETE', '/api/automations/:id', '删除'],
    ],
  },
  {
    title: 'MQTT 服务器',
    note: '每台 MQTT 设备都有自己的服务器：字段 {name, protocol:"mqtt"|"ws"|"wss", host, port, path, clientId, username, password, subscribeTopic, offlineTimeoutSec}。',
    rows: [
      ['GET', '/api/brokers', '服务器列表（含连接状态、挂载设备数）'],
      ['POST', '/api/brokers', '新增服务器'],
      ['PUT', '/api/brokers/:id', '编辑服务器'],
      ['DELETE', '/api/brokers/:id', '删除（下面还有设备时会拒绝）'],
      ['POST', '/api/brokers/:id/reconnect', '重连'],
    ],
  },
];

function apiRowHtml(method, path, desc) {
  return `<div class="api-row">
    <div class="api-line"><span class="api-m api-${method.toLowerCase()}">${esc(method)}</span><code class="api-path">${esc(path)}</code></div>
    <div class="api-desc">${esc(desc)}</div>
  </div>`;
}

function openApiDoc() {
  const view = openSheet('API 文档', null, { leftLabel: '返回' });
  let html = `
    <div class="form-card">
      <div class="kv"><span>接口风格</span><b>HTTP + JSON</b></div>
      <div class="kv"><span>鉴权方式</span><b>请求头 x-token 或 ?token=</b></div>
      <div class="kv"><span>时间单位</span><b>毫秒时间戳</b></div>
    </div>
    <p class="note">${esc(API_BASE_NOTE)}</p>
  `;
  for (const sec of API_SECTIONS) {
    html += `<div class="form-card api-sec"><div class="form-title">${esc(sec.title)}</div>`;
    if (sec.note) html += `<div class="api-note">${esc(sec.note)}</div>`;
    html += sec.rows.map((r) => apiRowHtml(r[0], r[1], r[2])).join('');
    html += `</div>`;
  }
  html += `
    <div class="form-card api-sec">
      <div class="form-title">实时事件（SSE）</div>
      <div class="api-note">连上 /api/events 后，服务器会持续推 JSON 行；断线浏览器会自动重连，App 侧建议自己实现重连（3 秒一次）。</div>
      <pre class="api-code">GET /api/events?token=登录令牌

data: {"type":"hello","at":1796364252000}
data: {"type":"device","id":"xxx","state":"on","src":"mqtt","at":1796364252000}
data: {"type":"mqtt","brokerId":"yyy","status":"connected","broker":{...}}
data: {"type":"ev-conn","deviceId":"zzz","status":"connected","error":""}
data: {"type":"ev-action","deviceId":"zzz","action":"寻车","ok":true}
data: {"type":"log","entry":{"id":"...","t":1796364252000,"type":"state","text":"..."}}</pre>
      <div class="api-note">事件 type 一览：hello / mqtt / device / device-seen / devices / automations / ev-conn / ev-state / ev-action / log。</div>
    </div>
    <div class="form-card api-sec">
      <div class="form-title">示例：打开一台设备</div>
      <pre class="api-code">curl -X POST "http://你的服务器/api/devices/&lt;设备id&gt;/command" \\
  -H "x-token: 你的登录令牌" \\
  -H "Content-Type: application/json" \\
  -d '{"command":"on"}'

返回 {"ok":true,"state":"on","action":"","device":{...}}</pre>
      <div class="form-title" style="margin-top:12px">示例：读全部设备</div>
      <pre class="api-code">curl "http://你的服务器/api/devices" -H "x-token: 你的登录令牌"</pre>
    </div>
    <p class="note">这份文档只列了 App 会用到的接口；开发时先用 POST /api/auth/login 完成账号密码登录并取得 token，再拉 /api/bootstrap，之后用 SSE 做实时刷新。</p>
  `;
  view.body.innerHTML = html;
}

/* ================= 修改账号密码 ================= */
function openChangePassword() {
  const view = openSheet('修改账号密码', null, { leftLabel: '返回', rightLabel: '保存', rightClass: 'primary' });
  const currentName = (S.user && S.user.username) || '';
  view.body.innerHTML = `
    <div class="form-card">
      <div class="field"><label>账号（可留空保持不变）</label><input id="pUser" type="text" value="${esc(currentName)}" placeholder="要修改的新账号" autocomplete="username"/></div>
      <div class="field"><label>旧密码</label><input id="pOld" type="password" placeholder="验证当前密码" autocomplete="current-password"/></div>
      <div class="field"><label>新密码（可留空保持不变）</label><input id="pNew" type="password" placeholder="至少 4 位" autocomplete="new-password"/></div>
      <div class="field"><label>确认新密码</label><input id="pConfirm" type="password" placeholder="再输一次新密码" autocomplete="new-password"/></div>
    </div>
    <p class="note">必须验证旧密码；账号或密码修改后，其他设备需要重新登录。</p>
  `;
  $$('input', view.body).forEach((el) =>
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') view.el.querySelector('[data-act="right"]').click();
    })
  );
  view.el.querySelector('[data-act="right"]').onclick = async () => {
    const username = $('#pUser', view.body).value.trim();
    const oldPassword = $('#pOld', view.body).value;
    const newPassword = $('#pNew', view.body).value;
    const confirmPassword = $('#pConfirm', view.body).value;
    if (!oldPassword) return toast('请填写旧密码');
    if (newPassword && newPassword.trim().length < 4) return toast('新密码至少 4 位');
    if (newPassword && newPassword !== confirmPassword) return toast('两次输入的新密码不一致');
    const btn = view.el.querySelector('[data-act="right"]');
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const r = await api('/api/auth/account', {
        method: 'POST',
        body: JSON.stringify({ username, oldPassword, newPassword }),
      });
      S.user = r.user;
      toast('账号密码已修改');
      view.close();
      setTimeout(() => location.reload(), 600);
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
      btn.textContent = '保存';
    }
  };
}
