'use strict';

const { Aedes } = require('aedes');
const { createServer: createMqttServer } = require('aedes-server-factory');

function topicMatch(filter, topic) {
  if (!filter || !topic) return false;
  const f = String(filter).split('/');
  const t = String(topic).split('/');
  if (f[f.length - 1] === '#') {
    return t.length >= f.length - 1;
  }
  if (f.length !== t.length) return false;
  return f.every((seg, i) => seg === '+' || seg === t[i]);
}

function topicAllowed(topics, topic) {
  if (!Array.isArray(topics) || !topics.length) return true;
  return topics.some((filter) => topicMatch(filter, topic));
}

class BuiltinMqttBroker {
  constructor(store, bus) {
    this.store = store;
    this.bus = bus;
    this.broker = null;
    this.tcpServer = null;
    this.wsServer = null;
    this.wssServer = null;
    this.clients = new Map();
    this._restartTimer = null;
  }

  async configure() {
    this.closeServers();
    const cfg = this.store.getMqttBrokerConfig();
    if (!cfg.enabled) return;

    this.broker = new Aedes({ id: 'phone-car-control' });
    this.setupAuthorization();

    this.broker.on('error', (err) => console.error('[builtin-mqtt] broker error', err && err.stack || err));
    this.broker.on('client', (client) => {
      this.trackClient(client);
    });
    this.broker.on('clientError', (client, err) => console.error('[builtin-mqtt] client error', client && client.id, err && err.stack || err));
    this.broker.on('clientDisconnect', (client) => {
      if (client && client.id) this.clients.delete(client.id);
      this.emitState();
    });
    this.broker.on('subscribe', (packet, client) => {
      if (client && client.id) {
        const rec = this.clients.get(client.id);
        if (rec) rec.subscriptions = Object.keys(client.subscriptions || {});
      }
      this.emitState();
    });
    this.broker.on('publish', (packet, client) => {
      this.bus.emit('event', { type: 'mqtt-broker-message', topic: packet && packet.topic, at: Date.now() });
    });

    await this.broker.listen();

    this.tcpServer = createMqttServer(this.broker);
    this.tcpServer.on('error', (err) => console.error('[builtin-mqtt] TCP listener error', err.message));
    this.tcpServer.listen(cfg.tcpPort, '0.0.0.0', () => console.log(`[builtin-mqtt] TCP on ${cfg.tcpPort}`));

    this.wsServer = createMqttServer(this.broker, {
      ws: true,
      http: { host: '0.0.0.0', port: cfg.wsPort, path: cfg.wsPath },
    });
    this.wsServer.on('error', (err) => console.error('[builtin-mqtt] WS listener error', err.message));
    this.wsServer.listen(cfg.wsPort, '0.0.0.0');
    console.log(`[builtin-mqtt] WS on ${cfg.wsPort}${cfg.wsPath}`);

    // WSS 需要证书；未配置证书时只保留端口配置，不启动 TLS 监听。
    this.wssServer = null;
  }

  setupAuthorization() {
    this.broker.authenticate = (client, username, password, cb) => {
      try {
        const blocks = this.blocked({ clientId: client.id, username: username || '', ip: this.remoteAddress(client) });
        if (blocks) return cb(new Error('客户端已被黑名单禁止连接'), false);
        const allowed = this.whitelisted({ clientId: client.id, username: username || '', ip: this.remoteAddress(client) });
        if (!this.isWhitelistMode()) return cb(null, true);
        if (!allowed) return cb(new Error('未在白名单中'), false);
        cb(null, true);
      } catch (e) {
        cb(e, false);
      }
    };

    this.broker.authorizeSubscribe = (client, sub, cb) => {
      if (!this.topicAllowed(client, sub && sub.topic)) return cb(new Error('订阅主题未授权'), false);
      cb(null, sub);
    };

    this.broker.authorizePublish = (client, packet, cb) => {
      if (!this.topicAllowed(client, packet && packet.topic)) return cb(new Error('发布主题未授权'), false);
      cb(null);
    };
  }

  isWhitelistMode() {
    return this.store.getMqttBrokerConfig().mode === 'whitelist';
  }

  blocked(info) {
    return this.store.getMqttRules().some((r) => r.matchType === 'ip' && r.value && r.value === info.ip) ||
      this.store.getMqttRules().some((r) => r.matchType === 'clientId' && r.value && r.value === info.clientId) ||
      this.store.getMqttRules().some((r) => r.matchType === 'username' && r.value && r.value === info.username);
  }

  whitelisted(info) {
    return this.store.getMqttRules().some((r) => r.matchType === 'ip' && r.value && r.value === info.ip) ||
      this.store.getMqttRules().some((r) => r.matchType === 'clientId' && r.value && r.value === info.clientId) ||
      this.store.getMqttRules().some((r) => r.matchType === 'username' && r.value && r.value === info.username);
  }

  topicAllowed(client, topic) {
    const rule = this.matchingRule(client);
    if (!rule) return true;
    return topicAllowed(rule.topics, topic);
  }

  matchingRule(client) {
    const info = { clientId: client && client.id, username: client && client.username, ip: this.remoteAddress(client) };
    return this.store.getMqttRules().find((r) =>
      (r.matchType === 'clientId' && r.value === info.clientId) ||
      (r.matchType === 'username' && r.value === info.username) ||
      (r.matchType === 'ip' && r.value === info.ip)
    ) || null;
  }

  remoteAddress(client) {
    try { return (client && client.conn && client.conn.remoteAddress) || (client && client._remoteAddress) || ''; } catch (_) { return ''; }
  }

  trackClient(client) {
    this.clients.set(client.id, {
      id: client.id,
      username: client.username || '',
      ip: this.remoteAddress(client),
      transport: client.transport || '',
      connectedAt: Date.now(),
      subscriptions: Object.keys(client.subscriptions || {}),
    });
    this.emitState();
  }

  listClients() {
    return Array.from(this.clients.values()).sort((a, b) => b.connectedAt - a.connectedAt);
  }

  kickClient(clientId) {
    const client = this.broker && this.broker.clients && this.broker.clients[clientId];
    if (client) {
      try { client.end(true); } catch (_) {}
    }
    this.clients.delete(clientId);
    this.emitState();
  }

  blockClient(clientId) {
    const rec = this.clients.get(clientId);
    const rule = { matchType: 'clientId', value: clientId, topics: [], allowPublish: true, note: '从在线客户端加入黑名单' };
    if (rec && rec.username) this.store.addMqttRule({ matchType: 'username', value: rec.username, topics: [], allowPublish: true, note: `禁止 ${clientId}` });
    return this.store.addMqttRule(rule);
  }

  snapshot() {
    return {
      config: this.store.getMqttBrokerConfig(),
      rules: this.store.getMqttRules(),
      clients: this.listClients(),
      status: {
        tcp: !!this.tcpServer,
        ws: !!this.wsServer,
        wss: false,
        clientCount: this.clients.size,
      },
    };
  }

  restart() {
    if (this._restartTimer) clearTimeout(this._restartTimer);
    this._restartTimer = setTimeout(() => {
      this.configure().catch((err) => console.error('[builtin-mqtt] restart failed', err && err.stack || err));
    }, 200);
  }

  closeServers() {
    try { if (this.broker) this.broker.close(); } catch (_) {}
    try { if (this.tcpServer) this.tcpServer.close(); } catch (_) {}
    try { if (this.wsServer) this.wsServer.close(); } catch (_) {}
    try { if (this.wssServer) this.wssServer.close(); } catch (_) {}
    this.tcpServer = null;
    this.wsServer = null;
    this.wssServer = null;
    this.broker = null;
    this.clients.clear();
  }

  emitState() {
    this.bus.emit('event', { type: 'mqtt-broker', state: this.snapshot() });
  }
}

module.exports = { BuiltinMqttBroker, topicMatch, topicAllowed };
