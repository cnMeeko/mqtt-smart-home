'use strict';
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
