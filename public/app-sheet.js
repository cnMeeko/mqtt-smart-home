'use strict';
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
  const m = S.mqtt || {};
  const ok = m.connectedCount !== undefined ? m.connectedCount : 0;
  const total = m.total !== undefined ? m.total : (S.devices || []).length;
  if ($('#meDevCount')) $('#meDevCount').textContent = (S.devices || []).length + ' 台设备';
  if ($('#meVersion')) $('#meVersion').textContent = 'v' + (S.version || '1.0.0');
  const sub = $('#meSub');
  if (sub) {
    sub.textContent = m.status === 'connected'
      ? `MQTT 已连接 ${ok}/${total}`
      : total
        ? `MQTT ${ok}/${total} 台在线`
        : 'MQTT 未连接';
  }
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

  const api_ = {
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
      const idx = openSheets.indexOf(api_);
      if (idx >= 0) openSheets.splice(idx, 1);
      wrap.classList.remove('show');
      setTimeout(() => wrap.remove(), 260);
      if (S.openHistoryId && opts.isHistory) S.openHistoryId = null;
      if (opts.onClose) opts.onClose();
    },
  };
  openSheets.push(api_);
  wrap.querySelector('[data-act="back"]').addEventListener('click', () => api_.close());
  wrap.querySelector('[data-act="right"]').addEventListener('click', () => opts.onRight && opts.onRight(api_));
  if (opts.rightLabel) wrap.querySelector('[data-act="right"]').hidden = false;
  return api_;
}

function closeAllSheets() {
  while (openSheets.length) openSheets[openSheets.length - 1].close();
  S.openHistoryId = null;
}
