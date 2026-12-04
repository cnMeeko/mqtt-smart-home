'use strict';

/**
 * 智能电动车（uqbike / znapi.uqbike.com）接入
 * 每台电动车设备一条独立会话：自己登录、自己轮询状态，互不影响。
 *
 * 用到的接口（来自官方 swagger /v2/api-docs）：
 *   登录        GET  user/loginT.do                 -> data.token
 *   绑定车辆    GET  machineBound/findListByUserId.do -> data[].machineNo
 *   车辆状态    GET  machine/getMachineStatusST.do   -> latC/lonC(GCJ02)、onLine、lock、accPower、start
 *   逆地理      GET  map/getAdd.do
 *   终端控制    POST machine/terControl.do           (formData: machineNo, type, token)
 *       01 上锁 02 开锁 03 启动 04 关闭 05 寻车 06 鞍锁上锁 07 鞍锁开锁 10 远程重启
 */

const BASE = 'http://znapi.uqbike.com/';
const POLL_MS = 20000;

const TYPE = {
  lock: 1,
  unlock: 2,
  start: 3,
  stop: 4,
  find: 5,
  saddleLock: 6,
  saddleUnlock: 7,
  reboot: 10,
};

const TYPE_TEXT = {
  1: '加锁',
  2: '解锁',
  3: '启动',
  4: '关闭',
  5: '寻车',
  6: '鞍座锁',
  7: '鞍座解锁',
  10: '远程重启',
};

function apiError(msg) {
  const e = new Error(msg);
  e.ev = true;
  return e;
}

async function getJson(path, params) {
  const url = BASE + path + '?' + new URLSearchParams(params).toString();
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': 'mqtt-smart-home/ev', Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    throw apiError('连接电动车后台失败：' + (e.message || e));
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (_) {
    throw apiError('电动车后台返回异常：' + text.slice(0, 80));
  }
  return data;
}

async function postForm(path, params) {
  const body = new URLSearchParams(params).toString();
  let res;
  try {
    res = await fetch(BASE + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'mqtt-smart-home/ev',
        Accept: 'application/json',
      },
      body,
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    throw apiError('连接电动车后台失败：' + (e.message || e));
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (_) {
    throw apiError('电动车后台返回异常：' + text.slice(0, 80));
  }
}

async function login(account, password) {
  const acc = String(account || '').trim();
  const pwd = String(password || '');
  if (!acc || !pwd) throw apiError('电动车账号或密码为空');
  const isPhone = /^1\d{10}$/.test(acc);
  const params = {
    accountId: 2,
    password: pwd,
    loginType: isPhone ? '11' : '12',
    [isPhone ? 'phone' : 'mail']: acc,
  };
  let r = await getJson('user/loginT.do', params);
  // App 端保存的密码可能带一个结尾的点（登录接口对这点敏感），用户手输时容易漏掉，这里自动补一次
  if (!r || !r.ret) {
    const msg = String((r && r.msg) || '').toLowerCase();
    if (msg.includes('password') && !pwd.endsWith('.')) {
      const r2 = await getJson('user/loginT.do', Object.assign({}, params, { password: pwd + '.' }));
      if (r2 && r2.ret) r = r2;
      else throw apiError((r2 && r2.msg) || '电动车账号或密码错误');
    } else {
      throw apiError((r && r.msg) || '电动车账号或密码错误');
    }
  }
  const token = (r.data || {}).token;
  if (!token) throw apiError('登录成功但没有拿到 token');
  return token;
}

class EvLink {
  constructor(store, bus, device, service) {
    this.store = store;
    this.bus = bus;
    this.device = device;
    this.service = service;
    this.deviceId = device.id;
    this.token = '';
    this.machineNo = String(device.evMachineNo || '').trim();
    this.status = 'idle'; // idle | connecting | connected | error
    this.error = '';
    this.since = Date.now();
    this.saddle = 'unknown'; // locked | unlocked | unknown
    this.data = {
      online: false,
      lat: null,
      lon: null,
      speed: 0,
      soc: null,
      lock: null,
      accPower: null,
      start: null,
      address: '',
      posDt: '',
      updatedAt: 0,
    };
    this.failCount = 0;
    this.timer = null;
    this.stopped = true;
    this.lastAddressAt = 0;
  }

  snapshot() {
    return Object.assign(
      {
        deviceId: this.deviceId,
        name: this.device.name,
        status: this.status,
        error: this.error,
        since: this.since,
        machineNo: this.machineNo,
        saddle: this.saddle,
        account: this.device.evAccount || '',
      },
      this.data
    );
  }

  setStatus(next, error = '') {
    const changed = this.status !== next || (error && error !== this.error);
    this.status = next;
    this.error = next === 'error' ? error : '';
    if (changed) {
      this.since = Date.now();
      this.bus.emit('event', { type: 'ev-conn', deviceId: this.deviceId, status: next, error: this.error });
    }
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.setStatus('connecting');
    this.loop();
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.token = '';
    this.setStatus('idle');
  }

  schedule(ms) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.loop(), ms);
  }

  async loop() {
    if (this.stopped) return;
    let next = POLL_MS;
    try {
      await this.refresh();
      this.failCount = 0;
      this.setStatus('connected');
    } catch (e) {
      this.failCount += 1;
      // 偶发一次失败不立刻判红，连续两次才显示连接失败，避免名字闪红
      if (this.failCount >= 2 || (e.code && e.code === -1002)) this.setStatus('error', e.message || String(e));
      next = this.failCount >= 2 ? 30000 : 8000;
    }
    this.schedule(next);
  }

  async withToken(fn) {
    if (!this.device.evAccount || !this.device.evPassword) throw apiError('未填写电动车账号密码');
    if (!this.token) {
      this.setStatus('connecting');
      this.token = await login(this.device.evAccount, this.device.evPassword);
    }
    let r = await fn(this.token);
    if (r && r.ret === 0 && String(r.code) === '-1002') {
      this.token = await login(this.device.evAccount, this.device.evPassword);
      r = await fn(this.token);
    }
    return r;
  }

  async resolveMachine() {
    if (this.machineNo) return this.machineNo;
    const r = await this.withToken((token) => getJson('machineBound/findListByUserId.do', { token }));
    const rows = (r && r.data) || [];
    if (!r || !r.ret || !rows.length) throw apiError((r && r.msg) || '这个账号还没有绑定电动车');
    this.machineNo = String(rows[0].machineNo || '');
    if (!this.machineNo) throw apiError('没有解析到车辆编号');
    return this.machineNo;
  }

  async refresh() {
    const mno = await this.resolveMachine();
    const r = await this.withToken((token) =>
      getJson('machine/getMachineStatusST.do', { token, machineNo: mno, mapType: 2 })
    );
    if (!r || !r.ret) throw apiError((r && r.msg) || '车辆状态获取失败');
    const d = r.data || {};
    const lat = d.latC !== undefined ? d.latC : d.lat;
    const lon = d.lonC !== undefined ? d.lonC : d.lon;
    const hasPos = lat !== null && lat !== undefined && Number(lat) !== 0 && lon && Number(lon) !== 0;
    this.data = {
      online: !!d.onLine,
      lat: hasPos ? Number(lat) : null,
      lon: hasPos ? Number(lon) : null,
      speed: Number(d.speed || 0) || 0,
      soc: d.socPercent === undefined ? null : Number(d.socPercent),
      lock: d.lock === undefined ? null : !!d.lock,
      accPower: d.accPower === undefined ? null : !!d.accPower,
      start: d.start === undefined ? null : !!d.start,
      address: this.data.address,
      posDt: d.posDt || this.data.posDt,
      updatedAt: Date.now(),
    };
    this.syncState();
    if (hasPos && Date.now() - this.lastAddressAt > 5 * 60 * 1000) {
      this.lastAddressAt = Date.now();
      this.refreshAddress(Number(lat), Number(lon)).catch(() => {});
    }
  }

  async refreshAddress(lat, lon) {
    const r = await this.withToken((token) => getJson('map/getAdd.do', { token, mapType: 2, lon, lat }));
    let addr = '';
    const data = r && r.data;
    if (typeof data === 'string') addr = data;
    else if (data && typeof data === 'object') addr = String(data.address || data.add || data.name || '');
    if (addr) {
      this.data.address = addr;
      this.bus.emit('event', { type: 'ev-state', deviceId: this.deviceId });
    }
  }

  // 车辆状态 → 设备开关状态（有锁 = 已关闭；启动/通电 = 已打开）
  syncState() {
    let state = null;
    if (this.data.lock === true) state = 'off';
    else if (this.data.accPower === true || this.data.start === true) state = 'on';
    else if (this.data.lock === false) state = 'off';
    else if (this.data.accPower === false && this.data.start === false) state = 'off';
    if (!state) return;
    const res = this.store.setDeviceState(this.deviceId, state, 'ev', TYPE_TEXT[3]);
    if (res && res.changed) {
      this.bus.emit('event', { type: 'device', id: this.deviceId, state, at: Date.now(), src: 'mqtt' });
    }
  }

  async command(cmd) {
    const mno = await this.resolveMachine();
    let type = null;
    if (cmd === 'on') type = TYPE.start;
    else if (cmd === 'off') type = TYPE.lock;
    else if (cmd === 'find') type = TYPE.find;
    else if (cmd === 'saddle') type = this.saddle === 'unlocked' ? TYPE.saddleLock : TYPE.saddleUnlock;
    else if (cmd === 'saddleLock') type = TYPE.saddleLock;
    else if (cmd === 'saddleUnlock') type = TYPE.saddleUnlock;
    else if (cmd === 'unlock') type = TYPE.unlock;
    else throw apiError('不支持的电动车指令');
    if (!this.data.online && (type === TYPE.find || type === TYPE.start || type === TYPE.lock)) {
      // 车辆离线时后台一般会排队，只是在界面提示一下
      console.warn(`[ev:${this.device.name}] 车辆显示离线，仍尝试下发${TYPE_TEXT[type]}`);
    }
    const r = await this.withToken((token) => postForm('machine/terControl.do', { token, machineNo: mno, type }));
    if (!r || !r.ret) throw apiError((r && r.msg) || `下发${TYPE_TEXT[type]}失败`);
    if (type === TYPE.saddleLock) this.saddle = 'locked';
    if (type === TYPE.saddleUnlock) this.saddle = 'unlocked';
    if (type === TYPE.start) this.store.setDeviceState(this.deviceId, 'on', 'manual', TYPE_TEXT[type]);
    if (type === TYPE.lock) this.store.setDeviceState(this.deviceId, 'off', 'manual', TYPE_TEXT[type]);
    if (type === TYPE.start || type === TYPE.lock) {
      this.bus.emit('event', {
        type: 'device',
        id: this.deviceId,
        state: type === TYPE.start ? 'on' : 'off',
        at: Date.now(),
        src: 'manual',
      });
    }
    this.bus.emit('event', {
      type: 'ev-action',
      deviceId: this.deviceId,
      action: TYPE_TEXT[type],
      ok: true,
    });
    // 3 秒后拉一次真实状态，等车辆回传
    setTimeout(() => this.refresh().catch(() => {}), 3000);
    return { ok: true, type, action: TYPE_TEXT[type], serial: r.data && typeof r.data === 'string' ? r.data : '' };
  }
}

class EvService {
  constructor(store, bus) {
    this.store = store;
    this.bus = bus;
    this.links = new Map();
  }

  syncLinks() {
    const evs = this.store.devices.filter((d) => d.kind === 'ev');
    const ids = new Set(evs.map((d) => d.id));
    for (const [id, link] of this.links) {
      if (!ids.has(id)) {
        link.stop();
        this.links.delete(id);
      }
    }
    for (const d of evs) {
      const existing = this.links.get(d.id);
      if (existing) {
        const changed =
          existing.device.evAccount !== d.evAccount ||
          existing.device.evPassword !== d.evPassword ||
          String(existing.device.evMachineNo || '') !== String(d.evMachineNo || '');
        existing.device = d;
        if (changed) {
          existing.token = '';
          existing.machineNo = String(d.evMachineNo || '').trim();
          existing.stop();
          existing.start();
        }
      } else {
        this.links.set(d.id, new EvLink(this.store, this.bus, d, this));
      }
    }
  }

  start() {
    this.syncLinks();
    for (const link of this.links.values()) link.start();
  }

  stop() {
    for (const link of this.links.values()) link.stop();
    this.links.clear();
  }

  linkOf(deviceId) {
    return this.links.get(deviceId) || null;
  }

  snapshotOf(deviceId) {
    const link = this.links.get(deviceId);
    return link ? link.snapshot() : null;
  }

  isConnected(deviceId) {
    const link = this.links.get(deviceId);
    return !!link && link.status === 'connected';
  }

  async command(device, command, source = 'manual', note = '') {
    let link = this.links.get(device.id);
    if (!link) {
      this.syncLinks();
      link = this.links.get(device.id);
    }
    if (!link) throw apiError('这台电动车还没建立连接');
    let cmd = command;
    if (cmd === 'toggle') cmd = device.state === 'on' ? 'off' : 'on';
    const r = await link.command(cmd);
    return {
      state: cmd === 'on' ? 'on' : cmd === 'off' ? 'off' : device.state,
      changed: true,
      action: r.action,
    };
  }

  async reconfigureDevice(deviceId) {
    this.syncLinks();
    const link = this.links.get(deviceId);
    if (link) {
      link.stop();
      setTimeout(() => link.start(), 150);
    }
  }
}

module.exports = { EvService, EvLink, TYPE, TYPE_TEXT, login };
