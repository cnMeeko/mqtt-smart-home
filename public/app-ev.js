'use strict';
/* ================= 智能电动车页 ================= */
/* 瓦片地图（高德，GCJ02，和车辆上报坐标同一坐标系），不依赖任何外部 JS 库 */

function tilePixel(lat, lon, z) {
  const n = Math.pow(2, z);
  const x = ((lon + 180) / 360) * n * 256;
  const latRad = (lat * Math.PI) / 180;
  const y =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n * 256;
  return { x, y };
}

function tileUrl(x, y, z) {
  const s = (Math.abs(x + y) % 4) + 1;
  return `https://webrd0${s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=${z}`;
}

function createTileMap(box) {
  const canvas = document.createElement('div');
  canvas.className = 'ev-tiles';
  box.appendChild(canvas);
  const marker = document.createElement('div');
  marker.className = 'ev-marker';
  box.appendChild(marker);
  const zoomBox = document.createElement('div');
  zoomBox.className = 'ev-zoom';
  zoomBox.innerHTML = `<button type="button" data-z="in">＋</button><button type="button" data-z="out">－</button>`;
  box.appendChild(zoomBox);

  const state = { lat: null, lon: null, z: 16, w: 0, h: 0, keys: '' };

  function render() {
    if (state.lat === null || state.lon === null) {
      canvas.innerHTML = `<div class="ev-map-empty">还没有拿到车辆位置</div>`;
      return;
    }
    const w = (state.w = box.clientWidth || 340);
    const h = (state.h = box.clientHeight || 300);
    const { x: px, y: py } = tilePixel(state.lat, state.lon, state.z);
    const tx0 = Math.floor((px - w / 2) / 256);
    const tx1 = Math.floor((px + w / 2) / 256);
    const ty0 = Math.floor((py - h / 2) / 256);
    const ty1 = Math.floor((py + h / 2) / 256);
    const key = `${tx0},${tx1},${ty0},${ty1},${state.z},${Math.round(px)},${Math.round(py)},${w},${h}`;
    if (key === state.keys) return;
    state.keys = key;
    let html = '';
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const left = tx * 256 - px + w / 2;
        const top = ty * 256 - py + h / 2;
        html += `<img src="${tileUrl(tx, ty, state.z)}" style="left:${left}px;top:${top}px" alt="" loading="lazy"/>`;
      }
    }
    canvas.innerHTML = html;
    canvas.style.transform = 'none';
  }

  zoomBox.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      state.z = Math.max(12, Math.min(18, state.z + (b.dataset.z === 'in' ? 1 : -1)));
      state.keys = '';
      render();
    })
  );

  window.addEventListener('resize', () => {
    state.keys = '';
    render();
  });

  return {
    set(lat, lon) {
      if (lat === null || lon === null || lat === undefined || lon === undefined) return;
      const moved = state.lat === null || Math.abs(lat - state.lat) > 0.00004 || Math.abs(lon - state.lon) > 0.00004;
      state.lat = lat;
      state.lon = lon;
      if (moved) {
        state.keys = '';
        render();
      }
    },
    refresh() {
      state.keys = '';
      render();
    },
  };
}

function evStateText(ev) {
  if (!ev) return '读取中…';
  if (ev.status === 'error') return '连接失败' + (ev.error ? '：' + ev.error : '');
  if (ev.status !== 'connected') return '正在连接电动车后台…';
  const parts = [ev.online ? '车辆在线' : '车辆离线'];
  if (ev.lock === true) parts.push('已加锁');
  else if (ev.accPower === true || ev.start === true) parts.push('已启动');
  if (ev.soc !== null && ev.soc !== undefined) parts.push('电量 ' + ev.soc + '%');
  return parts.join(' · ');
}

async function openEv(dev) {
  let alive = true;
  let timer = null;
  const view = openSheet(dev.name, null, {
    leftLabel: '返回',
    onClose: () => {
      alive = false;
      if (timer) clearInterval(timer);
    },
  });
  view.body.innerHTML = `
    <div class="ev-ops">
      <button class="ev-btn" data-act="find"><em>🔊</em><strong>寻车</strong><span>车辆响铃提示</span></button>
      <button class="ev-btn" data-act="saddleLock"><em>🔒</em><strong id="evSaddleLabel">鞍座锁</strong><span id="evSaddleSub">点击锁住鞍座</span></button>
    </div>
    <div class="ev-map" id="evMap"></div>
    <div class="ev-info" id="evInfo">
      <div class="kv"><span>车辆状态</span><b id="evState">读取中…</b></div>
      <div class="kv"><span>当前位置</span><b id="evAddr">-</b></div>
      <div class="kv"><span>车辆编号</span><b id="evNo">-</b></div>
      <div class="kv"><span>定位时间</span><b id="evTime">-</b></div>
    </div>
    <p class="note">车辆状态每 8 秒自动刷新。寻车会让车辆响铃；「鞍座锁」点一下即下发锁鞍座。列表页的「开」对应启动车辆，「关」对应加锁。</p>
  `;

  const map = createTileMap($('#evMap', view.body));
  let ev = null;

  const render = (snap) => {
    if (!snap) return;
    ev = snap;
    if ($('#evState', view.body)) $('#evState', view.body).textContent = evStateText(snap);
    if ($('#evAddr', view.body)) $('#evAddr', view.body).textContent = snap.address || (snap.lat ? `${snap.lat.toFixed(5)}, ${snap.lon.toFixed(5)}` : '-');
    if ($('#evNo', view.body)) $('#evNo', view.body).textContent = snap.machineNo || '-';
    if ($('#evTime', view.body)) $('#evTime', view.body).textContent = snap.posDt || '-';
    const label = $('#evSaddleLabel', view.body);
    const sub = $('#evSaddleSub', view.body);
    if (label && sub) {
      label.textContent = '鞍座锁';
      sub.textContent = snap.saddle === 'locked' ? '当前：已锁住（再点重新上锁）' : '点击锁住鞍座';
    }
    if (snap.lat !== null && snap.lon !== null) map.set(snap.lat, snap.lon);
  };

  const load = async () => {
    try {
      const r = await api(`/api/devices/${dev.id}/ev`);
      if (!alive) return;
      render(r.ev);
    } catch (e) {
      if ($('#evState', view.body)) $('#evState', view.body).textContent = '读取失败：' + e.message;
    }
  };

  await load();
  map.refresh();
  setTimeout(() => map.refresh(), 350);
  timer = setInterval(load, 8000);

  const act = async (action, btn) => {
    const label = btn.textContent.trim();
    btn.disabled = true;
    try {
      const r = await api(`/api/devices/${dev.id}/ev/command`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      if (r.ev) render(r.ev);
      toast(action === 'find' ? '已下发寻车，车辆会响铃' : `已下发${r.action || label}`);
      setTimeout(load, 2500);
    } catch (e) {
      toast(e.message || '下发失败');
    } finally {
      btn.disabled = false;
    }
  };

  $$('.ev-btn', view.body).forEach((btn) => {
    btn.addEventListener('click', () => act(btn.getAttribute('data-act'), btn));
  });
}
