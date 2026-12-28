'use strict';

/**
 * 豆包网页网关插件 runtime 入口。
 */

const { hostBridge } = require('../lib/host');
const { createCheckin } = require('../lib/checkin');
const accounts = require('../lib/accounts');
const server = require('../lib/server');
const upstream = require('../lib/upstream');
const host = hostBridge(reply);
const checkin = createCheckin({ store: accounts, host });

// ── 页面 handler（plugin.invoke） ─────────────────────────────

const uiHandlers = {
  'ui.checkin.status': checkin.status,
  'ui.checkin.save': checkin.save,
  'ui.checkin.start': () => checkin.start(),
  'hooks.wake': checkin.wake,

  'ui.status': async () => ({
    ok: true,
    status: server.status(),
    config: accounts.readConfig(),
    accounts: accounts.all().map((a) => accounts.publicView(a)),
  }),

  'ui.config.save': async (args) => {
    const patch = {};
    if (args.port !== undefined) patch.port = Number(args.port) || 6768;
    if (args.host !== undefined) patch.host = String(args.host || '127.0.0.1');
    if (args.apiKey !== undefined) patch.apiKey = String(args.apiKey || '');
    if (args.defaultModel !== undefined) patch.defaultModel = String(args.defaultModel || 'auto');
    if (args.autoStart !== undefined) patch.autoStart = Boolean(args.autoStart);
    const config = accounts.writeConfig(patch);
    return { ok: true, config };
  },

  'ui.gateway.start': async () => {
    try {
      const r = await server.start();
      return { ok: true, ...r, status: server.status() };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  },

  'ui.gateway.stop': async () => {
    await server.stop();
    return { ok: true, status: server.status() };
  },

  'ui.accounts.add': async (args) => {
    try {
      const acc = await accounts.addSmart(args || {});
      return { ok: true, account: accounts.publicView(acc) };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  },

  'ui.accounts.update': async (args) => {
    try {
      const acc = accounts.update(args.id, args.patch || {});
      return { ok: true, account: accounts.publicView(acc) };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  },

  'ui.accounts.remove': async (args) => {
    try {
      accounts.remove(args.id);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  },

  'ui.models': async () => {
    try { await upstream.refreshModels(accounts.available()[0] || accounts.all()[0]); } catch { /* 回退内置列表 */ }
    return { ok: true, models: upstream.listModels() };
  },

  // 查看豆包额度：总额 + 套餐/赠送分组 + 各套餐到期时间
  'ui.quota': async () => {
    const acc = accounts.available()[0] || accounts.all()[0];
    if (!acc) return { ok: false, error: '请先导入豆包登录 Cookie' };
    try {
      const q = await upstream.getQuota(acc);
      accounts.clearError(acc.id);
      return { ok: true, account: accounts.publicView(acc), totalRemaining: q.totalRemaining, groups: q.groups, raw: q.raw };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  },

  'ui.accounts.probe': async (args) => {
    try {
      const r = await accounts.probe(args.id);
      return { ok: true, account: accounts.publicView(r.account), summary: '登录态有效' + (r.screenName ? '（' + r.screenName + '）' : '') };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  },
};

// ── 工具 handler（AI 调用） ───────────────────────────────────

const toolHandlers = {
  'tools.checkin': () => checkin.start(),
  'tools.checkin_status': checkin.status,

  'tools.status': async () => {
    const st = server.status();
    const cfg = accounts.readConfig();
    return {
      ok: true,
      gateway: st,
      baseUrl: 'http://' + (cfg.host || '127.0.0.1') + ':' + cfg.port + '/v1',
      accounts: accounts.all().map((a) => accounts.publicView(a)),
      summary: st.running
        ? '网关运行中：端口 ' + st.port + '，豆包登录态 ' + st.available + ' 个可用'
        : '网关未启动，可在插件配置页点「启动网关」',
    };
  },

  'tools.models': async () => {
    try { await upstream.refreshModels(accounts.available()[0] || accounts.all()[0]); } catch { /* 回退内置列表 */ }
    const models = upstream.listModels();
    const cfg = accounts.readConfig();
    return { ok: true, total: models.length, defaultModel: cfg.defaultModel, models, summary: '共 ' + models.length + ' 个模型：豆包聊天（默认）、豆包专家、豆包绘画与第三方模型' };
  },

  'tools.quota': async () => {
    const acc = accounts.available()[0] || accounts.all()[0];
    if (!acc) return { ok: false, error: '请先导入豆包登录 Cookie' };
    const q = await upstream.getQuota(acc);
    const parts = q.groups.map((g) => g.title + ' ' + g.remaining);
    return { ok: true, totalRemaining: q.totalRemaining, groups: q.groups, summary: '豆包剩余额度 ' + q.totalRemaining + '（' + parts.join('，') + '）' };
  },

  'tools.start': async () => {
    const r = await server.start();
    return { ok: true, ...r, summary: '网关已启动，端口 ' + r.port };
  },

  'tools.stop': async () => {
    const r = await server.stop();
    return { ok: true, ...r, summary: '网关已停止' };
  },

  'tools.accounts': async () => ({
    ok: true,
    accounts: accounts.all().map((a) => accounts.publicView(a)),
  }),

  'tools.import_account': async (params) => {
    const acc = await accounts.addSmart(params || {});
    return { ok: true, account: accounts.publicView(acc), summary: '已导入豆包登录态 ' + acc.label };
  },
};

const handlers = Object.assign(Object.create(null), uiHandlers, toolHandlers);

// ── JSON-RPC 循环 ────────────────────────────────────────────

const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

function reply(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const ENVELOPE_METHODS = new Set(['ui.invoke', 'tool.invoke', 'plugin.invoke', 'hook.invoke']);

function resolveHandler(msg) {
  const params = msg.params || {};
  if (ENVELOPE_METHODS.has(msg.method)) {
    const name = typeof params.handler === 'string' ? params.handler : '';
    return { handler: handlers[name], name, args: params.args || {} };
  }
  return { handler: handlers[msg.method], name: msg.method, args: params };
}

rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object') return;
  if (!msg.method) { host.receive(msg); return; }
  const { handler, name, args } = resolveHandler(msg);
  if (!handler) {
    if (msg && msg.id != null) {
      reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'handler not found: ' + name } });
    }
    return;
  }
  try {
    const result = await handler(args);
    if (msg.id != null) reply({ jsonrpc: '2.0', id: msg.id, result });
  } catch (e) {
    if (msg.id != null) reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: String((e && e.message) || e) } });
  }
});

const schedule = setInterval(checkin.tick, 30000);
checkin.wake();
function shutdown() {
  clearInterval(schedule);
  checkin.close();
  host.close();
  server.stop().finally(() => process.exit(0));
}
rl.on('close', shutdown);

// ── 自动启动网关 ─────────────────────────────────────────────

async function autoStartGateway() {
  const cfg = accounts.readConfig();
  if (!cfg.autoStart) {
    process.stderr.write('[doubao-gateway] 自动启动已关闭\n');
    return;
  }
  const attempts = [0, 400, 1200, 3000];
  for (let i = 0; i < attempts.length; i += 1) {
    if (attempts[i]) await new Promise((r) => setTimeout(r, attempts[i]));
    try {
      const r = await server.start();
      process.stderr.write('[doubao-gateway] 网关已启动 :' + r.port + '（第 ' + (i + 1) + ' 次尝试）\n');
      return;
    } catch (e) {
      const msg = String((e && e.message) || e);
      process.stderr.write('[doubao-gateway] 自启第 ' + (i + 1) + ' 次失败：' + msg + '\n');
      if (/已被占用|EADDRINUSE/.test(msg)) return;
    }
  }
  process.stderr.write('[doubao-gateway] 自启放弃，请在配置页手动启动\n');
}

autoStartGateway();

process.on('SIGTERM', shutdown);

process.on('uncaughtException', (e) => {
  process.stderr.write('[doubao-gateway] uncaughtException: ' + ((e && e.stack) || e) + '\n');
});

process.on('unhandledRejection', (e) => {
  process.stderr.write('[doubao-gateway] unhandledRejection: ' + ((e && e.stack) || e) + '\n');
});
