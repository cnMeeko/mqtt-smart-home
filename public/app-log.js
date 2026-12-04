'use strict';
/* ================= 运行日志 ================= */
let logTimer = null;

const LOG_TYPE_TEXT = {
  'conn-ok': '连接',
  conn: '连接',
  'conn-err': '连接',
  state: '开关',
  auto: '自动化',
};

function openLogs() {
  const view = openSheet('日志', null, { leftLabel: '返回' });
  view.body.innerHTML = `<div class="hist-empty">正在读取日志…</div>`;
  view.addFooter(`<button class="btn ghost" data-act="hint">日志在服务器保留 7 天，最多 1500 条</button>`);
  const footBtn = view.foot.querySelector('[data-act="hint"]');
  if (footBtn) footBtn.addEventListener('click', () => toast('日志在服务器保留 7 天，最多 1500 条'));
  renderLogs(view);

  clearInterval(logTimer);
  logTimer = setInterval(() => {
    if (!view.el || !view.el.isConnected) {
      clearInterval(logTimer);
      logTimer = null;
      return;
    }
    renderLogs(view);
  }, 4000);
}

function logDotClass(type) {
  if (type === 'conn-ok') return 'log-dot ok';
  if (type === 'conn-err') return 'log-dot err';
  if (type === 'conn') return 'log-dot warn';
  if (type === 'auto') return 'log-dot auto';
  return 'log-dot state';
}

async function renderLogs(view) {
  try {
    const r = await api('/api/logs?limit=200');
    const logs = r.logs || [];
    if (!logs.length) {
      view.body.innerHTML = `<div class="hist-empty">还没有日志<br/>设备连接、开关动作、自动化执行都会记录在这里</div>`;
      return;
    }
    let lastDay = '';
    let html = '<div class="timeline-wrap log-wrap">';
    logs.forEach((x) => {
      const day = dayLabel(x.t);
      if (day !== lastDay) {
        if (lastDay) html += '</div>';
        html += `<div class="day-title">${day}</div><div class="log-list">`;
        lastDay = day;
      }
      html += `<div class="log-row">
        <span class="${logDotClass(x.type)}"></span>
        <div class="log-main">
          <div class="log-text">${esc(x.text)}</div>
          <div class="log-sub">${esc(LOG_TYPE_TEXT[x.type] || '记录')}</div>
        </div>
        <div class="log-time">${fmtHMS(x.t)}</div>
      </div>`;
    });
    html += '</div></div>';
    view.body.innerHTML = html;
  } catch (e) {
    view.body.innerHTML = `<div class="hist-empty">读取失败：${esc(e.message)}</div>`;
  }
}
