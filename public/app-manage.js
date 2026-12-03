'use strict';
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
        const owned = d && (S.brokers || []).find((x) => x.id === d.brokerId);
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

async function openDeviceForm(id, onSaved) {
  const dev = id ? S.devices.find((d) => d.id === id) || (await api('/api/devices')).devices.find((d) => d.id === id) : null;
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
  view.body.innerHTML = `
    <div class="form-card">
      <div class="field"><label>设备名称</label><input id="fName" value="${esc(dev ? dev.name : '')}" placeholder="客厅灯"/></div>
      <div class="field"><label>状态主题</label><input id="fState" value="${esc(dev ? dev.stateTopic : '')}" placeholder="home/living/state"/></div>
      <div class="field"><label>指令主题</label><input id="fCmd" value="${esc(dev ? dev.cmdTopic : '')}" placeholder="home/living/set"/></div>
    </div>
    <div class="form-card">
      <div class="form-title">这台设备自己的 MQTT 服务器</div>
      <div class="field col"><label>协议</label>
        <div class="seg protocol" id="fProto">
          ${[
            ['mqtt', 'TCP'],
            ['mqtts', 'TCP + TLS'],
            ['ws', 'WebSocket'],
            ['wss', 'WebSocket + TLS'],
          ]
            .map((p) => `<button type="button" data-v="${p[0]}" class="${server.protocol === p[0] ? 'active' : ''}">${p[1]}</button>`)
            .join('')}
        </div>
      </div>
      <div class="field"><label>地址</label><input id="fHost" value="${esc(server.host)}" placeholder="broker.emqx.io" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>端口</label><input id="fPort" type="number" inputmode="numeric" value="${server.port}"/></div>
      <div class="field"><label>路径</label><input id="fPath" value="${esc(server.path)}" placeholder="/mqtt"/></div>
      <div class="field"><label>用户名</label><input id="fUser" value="${esc(server.username)}" placeholder="可留空" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>密码</label><input id="fPass" type="password" value="${esc(server.password)}" placeholder="可留空"/></div>
      <div class="field"><label>客户端 ID</label><input id="fClientId" value="${esc(server.clientId)}" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>离线判定（秒）</label><input id="fOffline" type="number" inputmode="numeric" value="${server.offlineTimeoutSec || 180}"/></div>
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
    <p class="note">每台设备都连自己的服务器：保存后会新建/更新这条连接，并订阅上面填的状态主题（条件是该主题唯一）。<br/>状态主题收到数据即判定在线；上报值匹配「打开值」显示已打开，匹配「关闭值」显示已关闭。支持 JSON 或纯文本，例如 ON / OFF、{"power":"on"}。</p>
  `;
  let protocol = server.protocol;
  $$('#fProto button', view.body).forEach((b) => {
    b.addEventListener('click', () => {
      protocol = b.getAttribute('data-v');
      $$('#fProto button', view.body).forEach((x) => x.classList.toggle('active', x === b));
      const portEl = $('#fPort');
      if (['ws', 'wss'].includes(protocol) && !['ws', 'wss'].includes(server.protocol)) portEl.value = protocol === 'wss' ? 8084 : 8083;
      if (['mqtt', 'mqtts'].includes(protocol) && ['ws', 'wss'].includes(server.protocol)) portEl.value = protocol === 'mqtts' ? 8883 : 1883;
    });
  });
  view.el.querySelector('[data-act="right"]').onclick = async () => {
    const name = $('#fName').value.trim();
    const stateTopic = $('#fState').value.trim();
    const host = $('#fHost').value.trim();
    if (!name) return toast('请填写设备名称');
    if (!stateTopic) return toast('请填写状态主题');
    if (!host) return toast('请填写 MQTT 服务器地址');
    const brokerPayload = {
      name: name + ' 的服务器',
      protocol,
      host,
      port: Number($('#fPort').value) || 1883,
      path: $('#fPath').value.trim() || '/mqtt',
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
      // 一台设备一条专属连接；旧数据里多台设备共用一台服务器时，改其中一台就给它拆出来
      const owned = brokerId && (S.brokers || []).find((b) => b.id === brokerId);
      if (owned && (owned.deviceCount || 0) <= 1) {
        await api(`/api/brokers/${brokerId}`, { method: 'PUT', body: JSON.stringify(brokerPayload) });
      } else {
        const rb = await api('/api/brokers', { method: 'POST', body: JSON.stringify(brokerPayload) });
        brokerId = rb.broker.id;
        createdId = brokerId;
      }
      const devPayload = {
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
      // 建服务器成功但建设备失败时，回收刚建的连接，避免留下空服务器
      if (createdId) {
        try {
          await api(`/api/brokers/${createdId}`, { method: 'DELETE' });
        } catch (_) {}
      }
      toast(e.message);
    }
  };
}

/* ================= 自动化管理 ================= */
async function openAutomationManage(directDeleteId) {
  await refreshAutomations();
  if (directDeleteId) {
    const a = S.automations.find((x) => x.id === directDeleteId);
    if (a && confirm(`确定删除自动化「${a.name}」？`)) {
      try {
        await api(`/api/automations/${directDeleteId}`, { method: 'DELETE' });
        await refreshAutomations();
        renderAutomations();
        toast('已删除');
      } catch (e) {
        toast(e.message);
      }
    }
    return;
  }
  const view = openSheet('自动化管理', null, { leftLabel: '返回', rightLabel: '添加', rightClass: 'primary' });
  renderAutomationManageList(view);
  view.el.querySelector('[data-act="right"]').onclick = () => openAutomationForm(null, () => renderAutomationManageList(view));
}

function renderAutomationManageList(view) {
  const arr = S.automations;
  $('#autoSub').textContent = arr.filter((a) => a.enabled).length + ' 条启用 / 共 ' + arr.length + ' 条';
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
            <option value="1"${t.seconds && t.seconds % 3600 !== 0 && t.seconds >= 60 ? '' : t.seconds && t.seconds < 60 ? ' selected' : ''}>秒</option>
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
