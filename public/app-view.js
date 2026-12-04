'use strict';
/* ================= render shell ================= */
function renderAll() {
  renderDevices();
  renderAutomations();
  renderMe();
  renderPill();
}

function setPill(status) {
  S.mqtt = Object.assign({}, S.mqtt, { status });
  renderPill();
}

function isOnline(d) {
  if (typeof d.online === 'boolean') return d.online;
  const broker = (S.brokers || []).find((b) => b.id === d.brokerId) || S.config || {};
  const timeout = (broker.offlineTimeoutSec || 180) * 1000;
  return d.lastSeen > 0 && Date.now() - d.lastSeen <= timeout;
}

const PILL_TEXT = { idle: '未连接', connecting: '连接中', connected: '已连接', disconnected: '已断开', error: '连接错误' };

function renderPill() {
  const pill = $('#connPill');
  const m = S.mqtt || {};
  const st = m.status || 'idle';
  const total = m.total !== undefined ? m.total : (S.brokers || []).length;
  const ok = m.connectedCount !== undefined ? m.connectedCount : st === 'connected' ? total : 0;
  pill.className = 'pill ' + st;
  pill.textContent = total > 1 && st === 'connected' ? `已连接 ${ok}/${total}` : PILL_TEXT[st] || '未连接';
  const sub = $('#listSub');
  const devs = (S.devices || []).length;
  if (!total) {
    sub.textContent = '还没有添加设备';
    return;
  }
  if (total > 1) {
    sub.textContent = `${ok}/${total} 台在线 · ${devs} 台设备`;
    return;
  }
  const cfg = (S.brokers || [])[0] || S.config || {};
  if (st === 'connected') {
    sub.textContent = `已连接 ${cfg.host}:${cfg.port} · 订阅 ${cfg.subscribeTopic}`;
  } else if (st === 'connecting') {
    sub.textContent = `正在连接 ${cfg.host || ''}:${cfg.port || ''}…`;
  } else if (st === 'error' || st === 'disconnected') {
    sub.textContent = m.error || '连接已断开，自动重连中…';
  } else {
    sub.textContent = '尚未连接 MQTT 服务器';
  }
}
/* ================= 列表 ================= */
function renderDevices() {
  const list = $('#deviceList');
  const empty = $('#listEmpty');
  if (!list) return;
  if (!S.devices.length) {
    list.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  list.innerHTML = S.devices
    .map((d) => {
      const online = isOnline(d);
      const st = d.state;
      const stateTxt = st === 'on' ? '已打开' : st === 'off' ? '已关闭' : '未知';
      const stateCls = st === 'on' ? 'on' : st === 'off' ? 'off' : '';
      return `<div class="dev-row" data-id="${d.id}">
        <div class="dev-left">
          <div class="dev-name ${online ? 'online' : 'offline'}" data-name="${d.id}">${esc(d.name)}${d.source === 'auto' ? '<span class="badge auto">自动</span>' : ''}</div>
          <div class="dev-topic">${esc(d.stateTopic || '未设置主题')}</div>
        </div>
        <div class="dev-state ${stateCls}">${stateTxt}</div>
        <div class="dev-actions">
          <button class="sw-btn ${st === 'on' ? 'on-active' : ''}" data-cmd="on">开</button>
          <button class="sw-btn ${st === 'off' ? 'off-active' : ''}" data-cmd="off">关</button>
        </div>
      </div>`;
    })
    .join('');

  $$('.dev-name', list).forEach((el) => {
    const id = el.getAttribute('data-name');
    bindLongPress(el, () => {
      const dev = S.devices.find((x) => x.id === id);
      if (dev) openHistory(dev);
    });
  });

  $$('.dev-actions button', list).forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = btn.closest('.dev-row');
      sendCommand(row.getAttribute('data-id'), btn.getAttribute('data-cmd'), btn);
    });
  });
}

async function sendCommand(id, cmd, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await api(`/api/devices/${id}/command`, { method: 'POST', body: JSON.stringify({ command: cmd }) });
    const d = S.devices.find((x) => x.id === id);
    if (d && r.device) Object.assign(d, r.device);
    renderDevices();
    toast(cmd === 'on' ? '已发送打开指令' : '已发送关闭指令');
  } catch (e) {
    toast(e.message || '发送失败');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindLongPress(el, cb) {
  let timer = null;
  let sx = 0, sy = 0;
  const clear = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    el.classList.remove('pressing');
  };
  el.addEventListener('pointerdown', (e) => {
    sx = e.clientX; sy = e.clientY;
    el.classList.add('pressing');
    timer = setTimeout(() => {
      timer = null;
      el.classList.remove('pressing');
      if (navigator.vibrate) navigator.vibrate(12);
      cb();
    }, 550);
  });
  el.addEventListener('pointermove', (e) => {
    if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) clear();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => el.addEventListener(ev, clear));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

/* ================= 执行记录 ================= */
let historyToken = 0;
async function openHistory(dev) {
  S.openHistoryId = dev.id;
  const view = openSheet(dev.name, null, { leftLabel: '关闭', isHistory: true });
  view.body.innerHTML = `<div class="hist-empty">正在读取执行记录…</div>`;
  view.addFooter(
    `<button class="btn primary" data-act="close-footer">关闭</button>`
  );
  view.foot.querySelector('[data-act="close-footer"]').addEventListener('click', () => {
    view.close();
    switchTab('list');
  });
  await reloadHistory(dev.id, view);
}

async function reloadHistory(id, view) {
  const my = ++historyToken;
  const target = view || null;
  try {
    const r = await api(`/api/devices/${id}/history?days=${S.retainDays || 30}`);
    if (my !== historyToken) return;
    const body = target ? target.body : null;
    if (!body) return;
    const stats = r.stats;
    const events = r.events || [];
    const devNow = r.device;
    let html = `<div class="hist-stats">
      <div class="stat"><b>${stats.total}</b><span>近 ${r.retainDays} 天记录</span></div>
      <div class="stat on"><b>${stats.on}</b><span>打开次数</span></div>
      <div class="stat off"><b>${stats.off}</b><span>关闭次数</span></div>
    </div>`;
    html += `<div class="note">当前状态：${devNow.state === 'on' ? '已打开' : devNow.state === 'off' ? '已关闭' : '未知'} · ${isOnline(devNow) ? '设备在线' : '设备离线（最后通信 ' + (devNow.lastSeen ? fmtDateTime(devNow.lastSeen) : '无') + '）'}</div>`;

    if (!events.length) {
      html += `<div class="hist-empty">近 ${r.retainDays} 天还没有执行记录<br/>设备上报状态变化后会记录在这里</div>`;
    } else {
      const rows = events.slice().reverse();
      let lastDay = '';
      html += '<div class="timeline-wrap">';
      rows.forEach((ev, idx) => {
        const label = dayLabel(ev.t);
        if (label !== lastDay) {
          if (lastDay) html += '</div></div>';
          html += `<div class="day-title">${label}</div><div class="timeline">`;
          lastDay = label;
        }
        // 持续时间：到下一次事件（时间轴倒序，所以取前一条）
        const prev = idx === 0 ? null : rows[idx - 1];
        let dur = '';
        if (prev) dur = '持续 ' + durText(prev.t - ev.t);
        else if (devNow.state === ev.s) dur = '持续 ' + durText(Date.now() - ev.t) + '（进行中）';
        const srcTxt = ev.src === 'automation' ? `自动化${ev.note ? ' · ' + ev.note : ''}` : ev.src === 'manual' ? '手机端操作' : '设备上报';
        html += `<div class="tl-row">
          <span class="tl-dot ${ev.s}"></span>
          <div class="tl-main">
            <div class="tl-act ${ev.s}">${ev.s === 'on' ? '已打开' : '已关闭'}</div>
            <div class="tl-sub">${esc(srcTxt)}${ev.p ? ' · ' + esc(ev.p).slice(0, 60) : ''}</div>
          </div>
          <div style="text-align:right">
            <div class="tl-time">${fmtHMS(ev.t)}</div>
            <div class="tl-dur">${dur}</div>
          </div>
        </div>`;
      });
      html += '</div></div>';
    }
    body.innerHTML = html;
  } catch (e) {
    if (target) target.body.innerHTML = `<div class="hist-empty">读取失败：${esc(e.message)}</div>`;
  }
}
