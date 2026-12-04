'use strict';
/* ================= 设备管理 ================= */
async function openDeviceManage() {
  await refreshDevices();
  const view = openSheet('设备管理', null, { leftLabel: '返回', rightLabel: '添加', rightClass: 'primary' });
  renderDeviceManageList(view);
  view.el.querySelector('[data-act="right"]').onclick = () => openDeviceForm(null, () => renderDeviceManageList(view));
}

function deviceSubline(d) {
  if (d.kind === 'ev') {
    const no = (d.ev && d.ev.machineNo) || d.evMachineNo || '登录后自动识别车辆';
    return '智能电动车 · ' + no;
  }
  return (d.stateTopic || '未设置主题') + (d.cmdTopic ? ' → ' + d.cmdTopic : '');
}

function renderDeviceManageList(view) {
  if (!S.devices.length) {
    view.body.innerHTML = `<div class="empty"><div class="empty-icon">📱</div><p class="empty-title">还没有设备</p><p class="empty-text">点右上角「添加」：可以加一台普通 MQTT 设备（填它自己的服务器），也可以加一台智能电动车（只填账号密码）。</p></div>`;
    return;
  }
  view.body.innerHTML =
    `<div class="me-card">` +
    S.devices
      .map(
        (d, i) => `<div class="me-row" style="cursor:default">
        <span class="me-text"><strong>${esc(d.name)}</strong>
        <em>${esc(deviceSubline(d))}</em></span>
        <button class="ord-btn" data-move="up" data-id="${d.id}" ${i === 0 ? 'disabled' : ''} aria-label="上移">↑</button>
        <button class="ord-btn" data-move="down" data-id="${d.id}" ${i === S.devices.length - 1 ? 'disabled' : ''} aria-label="下移">↓</button>
        <button class="head-btn" data-edit="${d.id}">编辑</button>
        <button class="head-btn" data-del="${d.id}" style="color:var(--red)">删除</button>
      </div>`
      )
      .join('') +
    `</div><p class="note">用 ↑ ↓ 调整设备顺序，列表页会同步变化。删除设备会同时删除它的执行记录和关联自动化。</p>`;

  $$('[data-move]', view.body).forEach((b) =>
    b.addEventListener('click', async () => {
      const id = b.getAttribute('data-id');
      const dir = b.getAttribute('data-move');
      b.disabled = true;
      try {
        await api(`/api/devices/${id}/move`, { method: 'POST', body: JSON.stringify({ dir }) });
        await refreshDevices();
        renderDeviceManageList(view);
      } catch (e) {
        toast(e.message);
        b.disabled = false;
      }
    })
  );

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
        const owned = d && d.kind !== 'ev' && (S.brokers || []).find((x) => x.id === d.brokerId);
        await api(`/api/devices/${id}`, { method: 'DELETE' });
        if (owned && (owned.deviceCount || 0) <= 1 && (S.brokers || []).length > 1) {
          try {
            await api(`/api/brokers/${owned.id}`, { method: 'DELETE' });
          } catch (_) {}
        }
        await refreshAll();
        renderDeviceManageList(view);
        toast('已删除');
      } catch (e) {
        toast(e.message);
      }
    })
  );
}

// 打开/关闭指令统一显示与发送 on / off（小写）；旧数据里的 {"cmd":"on"} 自动按 on 处理
function payloadText(p, fallback) {
  if (p === undefined || p === null || p === '') return fallback;
  const compact = String(p).replace(/\s+/g, '');
  if (compact === '{"cmd":"on"}') return 'on';
  if (compact === '{"cmd":"off"}') return 'off';
  return String(p);
}

async function openDeviceForm(id, onSaved) {
  const dev = id
    ? S.devices.find((d) => d.id === id) || (await api('/api/devices')).devices.find((d) => d.id === id)
    : null;
  const view = openSheet(id ? '编辑设备' : '添加设备', null, { leftLabel: '返回', rightLabel: '保存', rightClass: 'primary' });
  const broker = (dev && (S.brokers || []).find((b) => b.id === dev.brokerId)) || {};
  const server = Object.assign(
    {
      protocol: 'mqtt',
      host: '',
      port: 1883,
      path: '/mqtt',
      clientId: 'home-' + Math.random().toString(16).slice(2, 8),
      username: '',
      password: '',
      offlineTimeoutSec: 180,
    },
    broker
  );
  const kind0 = dev && dev.kind === 'ev' ? 'ev' : 'mqtt';

  view.body.innerHTML = `
    <div class="form-card">
      <div class="field col"><label>接入方式</label>
        <select id="fKind">
          <option value="mqtt"${kind0 === 'mqtt' ? ' selected' : ''}>MQTT 设备</option>
          <option value="ev"${kind0 === 'ev' ? ' selected' : ''}>智能电动车</option>
        </select>
      </div>
      <div class="field"><label>设备名称</label><input id="fName" value="${esc(dev ? dev.name : '')}" placeholder="客厅灯 / 我的电动车"/></div>
    </div>

    <div id="mqttBox">
      <div class="form-card">
        <div class="form-title">这台设备的主题</div>
        <div class="field"><label>状态主题</label><input id="fState" value="${esc(dev ? dev.stateTopic : '')}" placeholder="home/living/state"/></div>
        <div class="field"><label>指令主题</label><input id="fCmd" value="${esc(dev ? dev.cmdTopic : '')}" placeholder="home/living/set"/></div>
      </div>
      <div class="form-card">
        <div class="form-title">这台设备自己的 MQTT 服务器</div>
        <div class="field col"><label>协议</label>
          <div class="seg protocol" id="fProto">
            ${[
              ['mqtt', 'TCP'],
              ['ws', 'WebSocket'],
            ]
              .map((p) => `<button type="button" data-v="${p[0]}" class="${(server.protocol === 'ws' || server.protocol === 'wss') === (p[0] === 'ws') ? 'active' : ''}">${p[1]}</button>`)
              .join('')}
          </div>
        </div>
        <div class="field col" id="rowTls"><label>WebSocket 加密</label>
          <div class="seg" id="fTls">
            <button type="button" data-v="ws" class="${server.protocol === 'wss' ? '' : 'active'}">ws://（不加密）</button>
            <button type="button" data-v="wss" class="${server.protocol === 'wss' ? 'active' : ''}">wss://（TLS）</button>
          </div>
        </div>
        <div class="field"><label>地址</label><input id="fHost" value="${esc(server.host)}" placeholder="broker.emqx.io" autocapitalize="off" autocorrect="off"/></div>
        <div class="field"><label>端口</label><input id="fPort" type="number" inputmode="numeric" value="${server.port}"/></div>
        <div class="field" id="rowPath"><label>路径（WebSocket 用）</label><input id="fPath" value="${esc(server.path || '/mqtt')}" placeholder="/mqtt"/></div>
        <div class="field"><label>用户名</label><input id="fUser" value="${esc(server.username)}" placeholder="可留空" autocapitalize="off" autocorrect="off"/></div>
        <div class="field"><label>密码</label><input id="fPass" type="password" value="${esc(server.password)}" placeholder="可留空"/></div>
        <div class="field"><label>客户端 ID</label><input id="fClientId" value="${esc(server.clientId)}" autocapitalize="off" autocorrect="off"/></div>
        <div class="field"><label>离线判定（秒）</label><input id="fOffline" type="number" inputmode="numeric" value="${server.offlineTimeoutSec || 180}"/></div>
      </div>
      <div class="form-card">
        <div class="form-title">指令内容（发送到指令主题的消息）</div>
        <div class="field"><label>打开指令</label><input id="fOn" value="${esc(payloadText(dev ? dev.onPayload : 'on', 'on'))}"/></div>
        <div class="field"><label>关闭指令</label><input id="fOff" value="${esc(payloadText(dev ? dev.offPayload : 'off', 'off'))}"/></div>
      </div>
      <div class="form-card">
        <div class="form-title">状态解析（可选）</div>
        <div class="field"><label>状态字段</label><input id="fField" value="${esc(dev ? dev.stateField : '')}" placeholder="留空自动识别 state/power/status…"/></div>
        <div class="field"><label>打开值</label><input id="fOnVal" value="${esc(dev ? dev.onValue : 'on')}"/></div>
        <div class="field"><label>关闭值</label><input id="fOffVal" value="${esc(dev ? dev.offValue : 'off')}"/></div>
      </div>
      <p class="note">每台设备都连自己的服务器：保存后会新建/更新这条连接，并订阅上面填的状态主题。TCP 只需地址+端口；WebSocket 才需要路径（例如 /mqtt；巴法云是 wss://bemfa.com:9504/wss）。<br/>状态主题收到数据即判定在线；上报值匹配「打开值」显示已打开，匹配「关闭值」显示已关闭。</p>
    </div>

    <div id="evBox" hidden>
      <div class="form-card">
        <div class="form-title">电动车账号</div>
        <div class="field"><label>账号</label><input id="fEvAcc" value="${esc(dev ? dev.evAccount : '')}" placeholder="手机号或邮箱" autocapitalize="off" autocorrect="off"/></div>
        <div class="field"><label>密码</label><input id="fEvPwd" type="password" value="${esc(dev ? dev.evPassword : '')}" placeholder="App 登录密码"/></div>
        <div class="field"><label>车辆编号（可留空）</label><input id="fEvNo" value="${esc(dev ? dev.evMachineNo : '')}" placeholder="留空自动取账号下第一台车" autocapitalize="off" autocorrect="off"/></div>
      </div>
      <p class="note">每台电动车由后端单独登录这个账号、单独轮询车辆状态，不经过 MQTT。列表页绿色表示这台车已连上后台；「开」= 车辆启动，「关」= 加锁。长按设备名进入车辆页，可以寻车、锁鞍座、看位置地图。</p>
    </div>
  `;

  let kind = kind0;
  let protocol = server.protocol === 'ws' || server.protocol === 'wss' ? 'ws' : 'mqtt';
  let tls = server.protocol === 'wss';

  const syncKind = () => {
    const sel = $('#fKind', view.body);
    if (sel) sel.value = kind;
    $('#mqttBox', view.body).hidden = kind !== 'mqtt';
    $('#evBox', view.body).hidden = kind !== 'ev';
    const nameEl = $('#fName');
    if (nameEl) nameEl.placeholder = kind === 'ev' ? '我的电动车' : '客厅灯';
  };
  const syncProto = () => {
    $$('#fProto button', view.body).forEach((x) => x.classList.toggle('active', x.getAttribute('data-v') === protocol));
    const rowPath = $('#rowPath', view.body);
    const rowTls = $('#rowTls', view.body);
    if (rowPath) rowPath.hidden = protocol !== 'ws';
    if (rowTls) rowTls.hidden = protocol !== 'ws';
    $$('#fTls button', view.body).forEach((x) => x.classList.toggle('active', x.getAttribute('data-v') === (tls ? 'wss' : 'ws')));
  };
  syncKind();
  syncProto();

  const kindSel = $('#fKind', view.body);
  if (kindSel) {
    kindSel.addEventListener('change', () => {
      kind = kindSel.value === 'ev' ? 'ev' : 'mqtt';
      syncKind();
    });
  }
  $$('#fProto button', view.body).forEach((b) => {
    b.addEventListener('click', () => {
      const next = b.getAttribute('data-v');
      const portEl = $('#fPort');
      if (next === 'ws' && Number(portEl.value) === 1883) portEl.value = tls ? 8084 : 8083;
      if (next === 'mqtt' && [8083, 8084].includes(Number(portEl.value))) portEl.value = 1883;
      protocol = next;
      syncProto();
    });
  });
  $$('#fTls button', view.body).forEach((b) => {
    b.addEventListener('click', () => {
      const next = b.getAttribute('data-v');
      const portEl = $('#fPort');
      if ([8083, 8084].includes(Number(portEl.value))) portEl.value = next === 'wss' ? 8084 : 8083;
      tls = next === 'wss';
      syncProto();
    });
  });

  view.el.querySelector('[data-act="right"]').onclick = async () => {
    const name = $('#fName').value.trim();
    if (!name) return toast('请填写设备名称');

    // ---------- 智能电动车 ----------
    if (kind === 'ev') {
      const evAccount = $('#fEvAcc').value.trim();
      const evPassword = $('#fEvPwd').value;
      if (!evAccount) return toast('请填写电动车账号');
      if (!evPassword) return toast('请填写电动车密码');
      const payload = {
        kind: 'ev',
        name,
        evAccount,
        evPassword,
        evMachineNo: $('#fEvNo').value.trim(),
      };
      try {
        if (id) await api(`/api/devices/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        else await api('/api/devices', { method: 'POST', body: JSON.stringify(payload) });
        await refreshAll();
        toast(id ? '已保存，正在登录电动车后台' : '已添加，正在登录电动车后台');
        view.close();
        if (onSaved) onSaved();
      } catch (e) {
        toast(e.message);
      }
      return;
    }

    // ---------- MQTT 设备 ----------
    const stateTopic = $('#fState').value.trim();
    const host = $('#fHost').value.trim();
    if (!stateTopic) return toast('请填写状态主题');
    if (!host) return toast('请填写 MQTT 服务器地址');
    const brokerPayload = {
      name: name + ' 的服务器',
      protocol: protocol === 'ws' ? (tls ? 'wss' : 'ws') : 'mqtt',
      host,
      port: Number($('#fPort').value) || 1883,
      path: protocol === 'ws' ? ($('#fPath').value.trim() || '/mqtt') : '',
      clientId: $('#fClientId').value.trim(),
      username: $('#fUser').value.trim(),
      password: $('#fPass').value,
      subscribeTopic: stateTopic,
      publishTopic: '',
      qos: 0,
      retain: false,
      autoDiscover: false,
      offlineTimeoutSec: Number($('#fOffline').value) || 180,
      enabled: true,
    };
    let brokerId = (dev && dev.brokerId) || '';
    let createdId = '';
    try {
      const owned = brokerId && (S.brokers || []).find((b) => b.id === brokerId);
      if (owned && (owned.deviceCount || 0) <= 1) {
        await api(`/api/brokers/${brokerId}`, { method: 'PUT', body: JSON.stringify(brokerPayload) });
      } else {
        const rb = await api('/api/brokers', { method: 'POST', body: JSON.stringify(brokerPayload) });
        brokerId = rb.broker.id;
        createdId = brokerId;
      }
      const devPayload = {
        kind: 'mqtt',
        brokerId,
        name,
        stateTopic,
        cmdTopic: $('#fCmd').value.trim(),
        onPayload: $('#fOn').value,
        offPayload: $('#fOff').value,
        stateField: $('#fField').value.trim(),
        onValue: $('#fOnVal').value.trim() || 'on',
        offValue: $('#fOffVal').value.trim() || 'off',
      };
      if (id) await api(`/api/devices/${id}`, { method: 'PUT', body: JSON.stringify(devPayload) });
      else await api('/api/devices', { method: 'POST', body: JSON.stringify(devPayload) });
      await refreshAll();
      toast(id ? '已保存，正在连接这台服务器' : '已添加，正在连接服务器');
      view.close();
      if (onSaved) onSaved();
    } catch (e) {
      if (createdId) {
        try {
          await api(`/api/brokers/${createdId}`, { method: 'DELETE' });
        } catch (_) {}
      }
      toast(e.message);
    }
  };
}
