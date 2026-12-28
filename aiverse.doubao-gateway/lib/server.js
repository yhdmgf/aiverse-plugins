'use strict';

/**
 * 本地 OpenAI 兼容网关（豆包网页版）。
 *
 * 路由：/health、/v1/models、/v1/chat/completions、/v1/images/generations、/v1/user/balance。
 *
 * 会话规则（「切换就新聊天」）：
 *   - 按「凭据 + 模型」各保存一条豆包会话；模型一切换（含切到绘画）就新开；
 *   - 客户端只有一条用户消息（新聊天）时也新开；否则沿用上次的豆包会话，上下文由豆包服务端保存。
 */

const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const upstream = require('./upstream');
const accounts = require('./accounts');

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

// ── 会话表 ────────────────────────────────────────────────────

const sessions = new Map(); // key: accId + '|' + modelId → {conversationId, sectionId, lastIndex, updatedAt}

function sessionKey(acc, model) { return acc.id + '|' + model.id; }

function getSession(acc, model) {
  const s = sessions.get(sessionKey(acc, model));
  if (!s) return null;
  if (Date.now() - s.updatedAt > SESSION_TTL_MS) { sessions.delete(sessionKey(acc, model)); return null; }
  return s;
}

function setSession(acc, model, s) {
  if (!s || !s.conversationId) return;
  sessions.set(sessionKey(acc, model), Object.assign({}, s, { updatedAt: Date.now(), accId: acc.id }));
}

function resetSession(acc, model) { sessions.delete(sessionKey(acc, model)); }

function resetAllSessions(accId) {
  [...sessions.keys()].filter((k) => !accId || k.startsWith(accId + '|')).forEach((k) => sessions.delete(k));
}

// ── 工具 ──────────────────────────────────────────────────────

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function sendError(res, status, type, message) {
  sendJson(res, status, { error: { message: String(message || '').slice(0, 500), type, code: type } });
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : upstream.textOf(c))).join('');
  if (content && typeof content === 'object') return upstream.textOf(content);
  return '';
}

/** 历史只用于判断「新聊天还是续聊」和兜底；真正续聊靠豆包会话 id。 */
function visibleMessages(messages) {
  return (messages || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && messageText(m.content).trim());
}

function credential() {
  const list = accounts.available();
  if (!list.length) {
    throw Object.assign(new Error('没有可用凭据，请先在插件里导入豆包登录 Cookie'), { type: 'no_credential', status: 503 });
  }
  return list.sort((a, b) => (a.lastUsedAt || 0) - (b.lastUsedAt || 0))[0];
}

function classify(acc, up, parsed) {
  const body = String(up.text || '').replace(/\s+/g, ' ');
  if (up.status === 401 || up.status === 403 || /session_expired|without login|not login|未登录|会话过期/i.test(body)) {
    accounts.markError(acc.id, 'Cookie 已失效');
    return { type: 'auth_error', status: 401, message: '凭据无效：豆包登录态已失效，请重新导入 Cookie' };
  }
  if (up.status === 429 || /rate.?limit|too many|710022|频繁/.test(body)) {
    return { type: 'rate_limit_exceeded', status: 429, message: '请求过快：' + ((parsed && parsed.error) || body.slice(0, 160)) };
  }
  if (/额度不足|quota|insufficient|套餐/i.test(body) && parsed && parsed.error) {
    return { type: 'insufficient_quota', status: 429, message: '豆包额度不足：' + parsed.error };
  }
  return { type: 'upstream_error', status: up.status >= 400 ? up.status : 502, message: (parsed && parsed.error) || body.slice(0, 200) || '上游无响应' };
}

function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(Number(ms));
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// ── 对话 ──────────────────────────────────────────────────────

async function relay(body, res) {
  const clientStream = Boolean(body.stream);
  const acc = credential();
  const model = upstream.resolveModel(body.model);
  const msgs = visibleMessages(body.messages);
  const isNew = msgs.length <= 1 || (msgs.filter((m) => m.role === 'user').length === 1);
  let session = isNew ? null : getSession(acc, model);
  if (isNew) resetSession(acc, model);

  const up = await upstream.completion(acc, messageText(msgs[msgs.length - 1].content), model, session);
  const parsed = upstream.parseDoubaoSse(up.text);
  dumpRaw('HTTP ' + up.status + ' model=' + model.id + (session ? ' cont' : ' new'), up.text);
  if (up.status !== 200 || parsed.error || (!parsed.fullContent && !parsed.fullReasoning && !parsed.images.length)) {
    if (session && /710020702|conversation|会话/.test(String(parsed.error || ''))) resetSession(acc, model);
    throw classify(acc, up, parsed);
  }
  accounts.touch(acc.id);
  accounts.clearError(acc.id);
  if (parsed.session) setSession(acc, model, parsed.session);

  let content = parsed.fullContent;
  if (parsed.images.length) {
    const md = parsed.images.map((u) => '![图片](' + u + ')').join('\n\n');
    content = content ? content.trim() + '\n\n' + md : md;
  }

  if (clientStream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const created = Math.floor(Date.now() / 1000);
    const id = 'chatcmpl-' + Date.now();
    const write = (delta, finish) => res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: model.id, choices: [{ index: 0, delta, finish_reason: finish || null }] }) + '\n\n');
    parsed.chunks.forEach((c) => {
      const delta = {};
      if (c.content) delta.content = c.content;
      if (c.reasoning) delta.reasoning_content = c.reasoning;
      if (Object.keys(delta).length) write(delta);
    });
    if (parsed.images.length) write({ content: (parsed.fullContent ? '\n\n' : '') + parsed.images.map((u) => '![图片](' + u + ')').join('\n\n') });
    write({}, 'stop');
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  const message = { role: 'assistant', content };
  if (parsed.fullReasoning) message.reasoning_content = parsed.fullReasoning;
  sendJson(res, 200, {
    id: parsed.conversationId || 'chatcmpl-' + Date.now(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: model.id,
    choices: [{ index: 0, message, finish_reason: 'stop' }],
  });
}

async function draw(body, res) {
  const acc = credential();
  const model = upstream.MODELS.find((m) => m.draw);
  const prompt = String(body.prompt || '').trim() || '一张精美的插画';
  const up = await upstream.completion(acc, prompt, model, null);
  const parsed = upstream.parseDoubaoSse(up.text);
  dumpRaw('draw HTTP ' + up.status, up.text);
  if (up.status !== 200 || parsed.error || !parsed.images.length) throw classify(acc, up, parsed);
  accounts.touch(acc.id);
  sendJson(res, 200, { created: Math.floor(Date.now() / 1000), data: parsed.images.map((u) => ({ url: u, revised_prompt: prompt })) });
}

async function balance(res) {
  const acc = accounts.available()[0] || accounts.all()[0];
  if (!acc) { sendJson(res, 200, { is_available: false, balance_infos: [] }); return; }
  const q = await upstream.getQuota(acc);
  accounts.clearError(acc.id);
  const pkg = q.groups.find((g) => /套餐/.test(g.title));
  const gift = q.groups.find((g) => /赠送/.test(g.title));
  const info = {
    currency: 'CNY',
    total_balance: String(q.totalRemaining),
    granted_balance: String(gift ? gift.remaining : 0),
    topped_up_balance: String(pkg ? pkg.remaining : q.totalRemaining),
  };
  sendJson(res, 200, { is_available: q.totalRemaining > 0, balance_infos: [info], doubao: { total_remaining: q.totalRemaining, groups: q.groups, detail: q.raw } });
}

// ── 服务 ──────────────────────────────────────────────────────

let server = null;
let currentPort = 0;

function authOk(req) {
  const key = accounts.readConfig().apiKey;
  if (!key) return true;
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return bearer === key || (req.headers['x-api-key'] || '').trim() === key;
}

function dumpRaw(tag, text) {
  try {
    fs.mkdirSync(accounts.DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(accounts.DATA_DIR, 'last-sse.txt'), '--- ' + new Date().toISOString() + ' ' + tag + ' ---\n' + String(text || '').slice(0, 200000));
  } catch { /* 忽略 */ }
}

async function handle(req, res) {
  const p = new URL(req.url, 'http://localhost').pathname.replace(/^\/v1(?=\/)/, '');
  if (p === '/' || p === '/health') { sendJson(res, 200, { status: 'ok', service: 'doubao-gateway-plugin' }); return; }
  if (p === '/user/balance') {
    if (!authOk(req)) { sendError(res, 401, 'invalid_api_key', 'Missing or invalid API key.'); return; }
    try { await balance(res); } catch (e) { sendError(res, 502, 'upstream_error', String(e.message || e)); }
    return;
  }
  if (!authOk(req)) { sendError(res, 401, 'invalid_api_key', 'Missing or invalid API key.'); return; }
  if (req.method === 'GET' && p === '/models') {
    try { await upstream.refreshModels(accounts.available()[0] || accounts.all()[0]); } catch { /* 回退内置列表 */ }
    sendJson(res, 200, { object: 'list', data: upstream.listModels() });
    return;
  }
  if (req.method === 'POST' && (p === '/chat/completions' || p === '/completions')) {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { sendError(res, 400, 'invalid_request_error', 'Malformed JSON body: ' + e.message); return; }
    if (!Array.isArray(body.messages) || !body.messages.length) { sendError(res, 400, 'invalid_request_error', "'messages' is required."); return; }
    try { await relay(body, res); } catch (e) { sendError(res, e.status || 502, e.type || 'upstream_error', e.message || 'Upstream failed.'); }
    return;
  }
  if (req.method === 'POST' && p === '/images/generations') {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { sendError(res, 400, 'invalid_request_error', 'Malformed JSON body: ' + e.message); return; }
    try { await draw(body, res); } catch (e) { sendError(res, e.status || 502, e.type || 'upstream_error', e.message || 'Upstream failed.'); }
    return;
  }
  sendError(res, 404, 'not_found', 'Unknown endpoint: ' + req.method + ' ' + p);
}

function localAddresses(bindHost) {
  const out = [];
  if (bindHost === '0.0.0.0' || bindHost === '::') {
    const nets = os.networkInterfaces();
    Object.keys(nets).forEach((name) => (nets[name] || []).forEach((ni) => { if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address); }));
    out.unshift('127.0.0.1');
  } else out.push(bindHost);
  return out;
}

function start() {
  if (server) {
    const host = accounts.readConfig().host || '127.0.0.1';
    return Promise.resolve({ port: currentPort, host, addresses: localAddresses(host), already: true });
  }
  const cfg = accounts.readConfig();
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      handle(req, res).catch((e) => { if (!res.headersSent) sendError(res, 500, 'internal_error', String(e.message || e)); else res.end(); });
    });
    srv.on('error', (e) => {
      const hint = e.code === 'EADDRINUSE' ? '端口 ' + cfg.port + ' 已被占用，请在设置里换一个端口'
        : e.code === 'EACCES' ? '端口 ' + cfg.port + ' 需要更高权限' : String(e.message || e);
      reject(Object.assign(new Error(hint), { code: e.code }));
    });
    const bindHost = cfg.host || '127.0.0.1';
    srv.listen(cfg.port, bindHost, () => { server = srv; currentPort = cfg.port; resolve({ port: cfg.port, host: bindHost, addresses: localAddresses(bindHost) }); });
  });
}

function stop() {
  return new Promise((resolve) => {
    if (!server) return resolve({ stopped: false });
    const srv = server; server = null; currentPort = 0;
    srv.close(() => resolve({ stopped: true }));
  });
}

function status() {
  return {
    running: Boolean(server),
    port: currentPort,
    host: accounts.readConfig().host,
    addresses: server ? localAddresses(accounts.readConfig().host || '127.0.0.1') : [],
    accounts: accounts.all().length,
    available: accounts.available().length,
    sessions: sessions.size,
  };
}

module.exports = { start, stop, status, handle, authOk, relay, balance, resetAllSessions, resetSession };
