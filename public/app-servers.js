'use strict';
// 兼容旧的入口：点击「连接设置」/连接状态药丸 → 服务器列表
async function openConfig() {
  return openBrokerList();
}

async function openBrokerList() {
  const view = openSheet('MQTT 服务器', null, { leftLabel: '返回', rightLabel: '添加', rightClass: 'primary' });
  view.el.querySelector('[data-act="right"]').onclick = () => openBrokerForm(null, () => reload());

  async function reload() {
    let r;
    try {
      r = await api('/api/brokers');
    } catch (e) {
      toast(e.message);
      return;
    }
    S.brokers = r.brokers || [];
    S.mqtt = r.mqtt || S.mqtt;
    renderPill();
    renderMe();
    const list = S.brokers;
    view.body.innerHTML =
      `<div class="me-card">` +
      list
        .map((b) => {
          const st = (b.status && b.status.status) || 'idle';
          const dot = st === 'connected' ? '🟢' : st === 'connecting' ? '🔵' : '🔴';
          const err = b.status && b.status.error ? ' · ' + esc(b.status.error) : '';
          return `<div class="me-row" style="cursor:default;align-items:flex-start">
          <span class="me-ico">${dot}</span>
          <span class="me-text"><strong>${esc(b.name)}</strong>
            <em>${esc(b.protocol)}://${esc(b.host)}:${b.port}</em>
            <em>订阅 ${esc(b.subscribeTopic)}</em>
            <em>${b.deviceCount || 0} 台设备 · ${PILL_TEXT[st] || '未连接'}${err}</em></span>
          <button class="head-btn" data-edit="${b.id}">编辑</button>
          <button class="head-btn" data-del="${b.id}" style="color:var(--red)">删除</button>
        </div>`;
        })
        .join('') +
      `</div>
      <p class="note">每台设备可绑定不同的 MQTT 服务器：后端为每台服务器各自保持一条长连接、各自订阅，互不影响。<br/>设备「服务器」字段决定它从哪个 broker 收状态、往哪个 broker 发指令；同一台服务器下的设备共用其订阅范围与自动发现设置。</p>`;

    $$('[data-edit]', view.body).forEach((b) =>
      b.addEventListener('click', () => openBrokerForm(b.getAttribute('data-edit'), () => reload()))
    );
    $$('[data-del]', view.body).forEach((b) =>
      b.addEventListener('click', async () => {
        const id = b.getAttribute('data-del');
        const bk = list.find((x) => x.id === id);
        if (!confirm(`确定删除服务器「${bk ? bk.name : ''}」？`)) return;
        try {
          await api(`/api/brokers/${id}`, { method: 'DELETE' });
          toast('已删除');
          reload();
        } catch (e) {
          toast(e.message);
        }
      })
    );
  }

  await reload();
}

async function openBrokerForm(id, onSaved) {
  const broker =
    (S.brokers || []).find((b) => b.id === id) ||
    ((await api('/api/brokers')).brokers || []).find((b) => b.id === id) || {
      name: '服务器 ' + ((S.brokers || []).length + 1),
      protocol: 'mqtt',
      host: '',
      port: 1883,
      path: '/mqtt',
      clientId: 'home-' + Math.random().toString(16).slice(2, 8),
      username: '',
      password: '',
      subscribeTopic: '',
      publishTopic: '',
      qos: 0,
      retain: false,
      autoDiscover: true,
      offlineTimeoutSec: 180,
      enabled: true,
    };
  const view = openSheet(id ? '编辑服务器' : '添加服务器', null, { leftLabel: '返回', rightLabel: '保存', rightClass: 'primary' });
  const protocols = [
    ['mqtt', 'TCP'],
    ['mqtts', 'TCP + TLS'],
    ['ws', 'WebSocket'],
    ['wss', 'WebSocket + TLS'],
  ];
  view.body.innerHTML = `
    <div class="form-card">
      <div class="form-title">这台服务器</div>
      <div class="field"><label>名称</label><input id="bName" value="${esc(broker.name || '')}" placeholder="例如：家里 / 仓库"/></div>
      <div class="field col"><label>协议</label>
        <div class="seg protocol" id="cfgProto">
          ${protocols.map((p) => `<button type="button" data-v="${p[0]}" class="${broker.protocol === p[0] ? 'active' : ''}">${p[1]}</button>`).join('')}
        </div>
      </div>
      <div class="field"><label>服务器</label><input id="cfgHost" value="${esc(broker.host)}" placeholder="broker.emqx.io" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>端口</label><input id="cfgPort" type="number" inputmode="numeric" value="${broker.port}"/></div>
      <div class="field"><label>路径</label><input id="cfgPath" value="${esc(broker.path)}" placeholder="/mqtt"/></div>
      <div class="field"><label>客户端 ID</label><input id="cfgClientId" value="${esc(broker.clientId)}" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>用户名</label><input id="cfgUser" value="${esc(broker.username)}" placeholder="可留空" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>密码</label><input id="cfgPass" type="password" value="${esc(broker.password)}" placeholder="可留空"/></div>
    </div>
    <div class="form-card">
      <div class="form-title">主题（仅针对这台服务器）</div>
      <div class="field"><label>接收主题</label><input id="cfgSub" value="${esc(broker.subscribeTopic)}" placeholder="home/#" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>发送前缀</label><input id="cfgPub" value="${esc(broker.publishTopic)}" placeholder="home/cmd" autocapitalize="off" autocorrect="off"/></div>
      <div class="field"><label>QoS</label>
        <select id="cfgQos"><option value="0"${broker.qos === 0 ? ' selected' : ''}>0 最多一次</option><option value="1"${broker.qos === 1 ? ' selected' : ''}>1 至少一次</option><option value="2"${broker.qos === 2 ? ' selected' : ''}>2 恰好一次</option></select>
      </div>
      <div class="field"><label>保持消息</label>
        <select id="cfgRetain"><option value="0"${!broker.retain ? ' selected' : ''}>否</option><option value="1"${broker.retain ? ' selected' : ''}>是（retain）</option></select>
      </div>
      <div class="field"><label>自动发现</label>
        <select id="cfgAuto"><option value="1"${broker.autoDiscover ? ' selected' : ''}>开（新主题自动建设备）</option><option value="0"${!broker.autoDiscover ? ' selected' : ''}>关</option></select>
      </div>
      <div class="field"><label>离线判定</label><input id="cfgOffline" type="number" inputmode="numeric" value="${broker.offlineTimeoutSec}"/></div>
      <div class="field"><label>启用连接</label>
        <select id="cfgEnabled"><option value="1"${broker.enabled ? ' selected' : ''}>是</option><option value="0"${!broker.enabled ? ' selected' : ''}>否</option></select>
      </div>
    </div>
    <p class="note">接收主题支持 MQTT 通配符（+ / #），多个主题用英文逗号分隔。WebSocket 协议使用「路径」，如 /mqtt。<br/>保存后只重连这一台服务器，其它服务器下的设备不受影响。</p>
    <div class="form-card"><div class="field"><label>当前状态</label><span class="dot-txt" id="cfgStatus"></span></div></div>
  `;
  let protocol = broker.protocol;
  $$('#cfgProto button', view.body).forEach((b) => {
    b.addEventListener('click', () => {
      protocol = b.getAttribute('data-v');
      $$('#cfgProto button', view.body).forEach((x) => x.classList.toggle('active', x === b));
      const portEl = $('#cfgPort');
      if (['ws', 'wss'].includes(protocol) && !['ws', 'wss'].includes(broker.protocol)) portEl.value = protocol === 'wss' ? 8084 : 8083;
      if (['mqtt', 'mqtts'].includes(protocol) && ['ws', 'wss'].includes(broker.protocol)) portEl.value = protocol === 'mqtts' ? 8883 : 1883;
    });
  });
  const st = ((S.mqtt || {}).brokers || []).find((x) => x.id === id);
  $('#cfgStatus').textContent = st ? `${PILL_TEXT[st.status] || '未连接'}${st.error ? ' · ' + st.error : ''} · 已收 ${st.msgCount || 0} 条` : '未连接';

  view.el.querySelector('[data-act="right"]').onclick = async () => {
    const payload = {
      name: $('#bName').value.trim(),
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
      const r = id
        ? await api(`/api/brokers/${id}`, { method: 'PUT', body: JSON.stringify(payload) })
        : await api('/api/brokers', { method: 'POST', body: JSON.stringify(payload) });
      S.mqtt = r.mqtt || S.mqtt;
      renderPill();
      renderMe();
      toast(id ? '已保存，正在重连这台服务器' : '已添加，正在连接');
      view.close();
      if (onSaved) onSaved();
    } catch (e) {
      toast(e.message);
    }
  };
}
