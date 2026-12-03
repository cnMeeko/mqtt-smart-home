'use strict';

const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function nextTimeRun(at, days, from = Date.now()) {
  const [h, m] = String(at || '07:00')
    .split(':')
    .map((v) => Number(v) || 0);
  const start = new Date(from);
  for (let i = 0; i <= 8; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= from + 500) continue;
    if (Array.isArray(days) && days.length && !days.includes(d.getDay())) continue;
    return d.getTime();
  }
  return from + 86400000;
}

class AutomationEngine {
  constructor(store, mqtt, bus) {
    this.store = store;
    this.mqtt = mqtt;
    this.bus = bus;
    this.pending = [];
    this.timer = null;
  }

  start() {
    for (const a of this.store.automations) {
      if (!a.enabled) continue;
      if (a.trigger.type === 'time') {
        if (!a.nextRun || a.nextRun < Date.now() - 90000) {
          a.nextRun = nextTimeRun(a.trigger.at, a.trigger.days);
        }
      } else if (a.trigger.type === 'countdown') {
        if (!a.nextRun) a.nextRun = Date.now() + a.trigger.seconds * 1000;
      }
    }
    this.store.save();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  reschedule(a) {
    if (!a.enabled) {
      a.nextRun = 0;
      return;
    }
    if (a.trigger.type === 'time') {
      a.nextRun = nextTimeRun(a.trigger.at, a.trigger.days);
    } else if (a.trigger.type === 'countdown') {
      a.nextRun = Date.now() + a.trigger.seconds * 1000;
    } else {
      a.nextRun = 0;
    }
  }

  async run(a, reason = 'schedule') {
    const device = this.store.getDevice(a.action.deviceId);
    if (!device) {
      console.warn(`[automation] ${a.name}: 目标设备不存在，跳过`);
      return;
    }
    try {
      await this.mqtt.command(device, a.action.command, 'automation', a.name);
      a.lastRun = Date.now();
      console.log(`[automation] 执行「${a.name}」→ ${device.name} ${a.action.command} (${reason})`);
    } catch (e) {
      console.error(`[automation] ${a.name} 执行失败: ${e.message}`);
    }
    this.bus.emit('event', { type: 'automation', id: a.id, lastRun: a.lastRun });
  }

  tick() {
    const now = Date.now();
    if (this.pending.length) {
      const due = this.pending.filter((p) => p.fireAt <= now);
      this.pending = this.pending.filter((p) => p.fireAt > now);
      for (const p of due) {
        const a = this.store.getAutomation(p.automationId);
        if (a && a.enabled) this.run(a, 'delay');
      }
    }

    for (const a of this.store.automations) {
      if (!a.enabled) continue;
      if (a.trigger.type === 'time') {
        if (!a.nextRun) a.nextRun = nextTimeRun(a.trigger.at, a.trigger.days);
        if (a.nextRun <= now) {
          if (now - a.nextRun < 90000) this.run(a, 'time');
          a.nextRun = nextTimeRun(a.trigger.at, a.trigger.days);
        }
      } else if (a.trigger.type === 'countdown') {
        if (!a.nextRun) a.nextRun = now + a.trigger.seconds * 1000;
        if (a.nextRun <= now) {
          this.run(a, 'countdown');
          if (a.trigger.repeat) a.nextRun = now + a.trigger.seconds * 1000;
          else {
            a.enabled = false;
            a.nextRun = 0;
          }
        }
      }
    }
  }

  onDeviceState(deviceId, state) {
    for (const a of this.store.automations) {
      if (!a.enabled || a.trigger.type !== 'condition') continue;
      if (a.trigger.deviceId !== deviceId) continue;
      if (a.trigger.state !== state) continue;
      if (a.trigger.delaySec > 0) {
        this.pending = this.pending.filter((p) => p.automationId !== a.id);
        this.pending.push({ automationId: a.id, fireAt: Date.now() + a.trigger.delaySec * 1000 });
        console.log(`[automation]「${a.name}」条件命中，${a.trigger.delaySec}s 后执行`);
      } else {
        this.run(a, 'condition');
      }
    }
  }
}

module.exports = { AutomationEngine, nextTimeRun, DAY_NAMES };
