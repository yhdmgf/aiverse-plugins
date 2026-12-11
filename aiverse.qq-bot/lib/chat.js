'use strict';

/**
 * 陪聊通道：直连模型句柄，不起宿主的 Agent 循环。
 *
 * 为什么不用会话：陪聊每条消息都起一轮 agent，会带工具、带系统提示、带落库，
 * 又慢又贵。这里走 host.model.* 直连，历史由插件自己按对端存，可随时 /clear。
 */

const fs = require('fs');
const path = require('path');
const store = require('./store');
const persona = require('./persona');
const bridge = require('./bridge');

/** 每个对端保留的历史轮数上限（一问一答算一轮）。 */
const MAX_TURNS = 24;
/** 单条历史正文截断，防止老消息把上下文吃光。 */
const MAX_HISTORY_CHARS = 4000;

function historyFile() {
  return path.join(store.DATA_DIR, 'chat-history.json');
}

function readHistory() {
  try {
    const raw = fs.readFileSync(historyFile(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeHistory(value) {
  try {
    fs.mkdirSync(store.DATA_DIR, { recursive: true, mode: 0o700 });
    const tmp = historyFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, historyFile());
  } catch (e) {
    store.log('聊天历史写入失败：' + String((e && e.message) || e));
  }
}

function keyOf(peer) {
  return peer.kind + ':' + peer.id;
}

function clear(peer) {
  const all = readHistory();
  delete all[keyOf(peer)];
  writeHistory(all);
}

function trimText(text) {
  const s = String(text || '');
  return s.length > MAX_HISTORY_CHARS ? s.slice(0, MAX_HISTORY_CHARS) + '…' : s;
}

function append(peer, role, content) {
  const all = readHistory();
  const key = keyOf(peer);
  const list = Array.isArray(all[key]) ? all[key] : [];
  list.push({ role, content: trimText(content), at: Date.now() });
  // 只保最近 MAX_TURNS*2 条（user + assistant）
  while (list.length > MAX_TURNS * 2) list.shift();
  all[key] = list;
  writeHistory(all);
}

/** 读取该对端的历史，拼成 messages（不含本轮）。 */
function messagesOf(peer, turns) {
  const all = readHistory();
  const list = Array.isArray(all[keyOf(peer)]) ? all[keyOf(peer)] : [];
  const limit = Math.max(0, Math.min(MAX_TURNS * 2, Number(turns) || 12) * 2);
  return list.slice(-limit).map((item) => ({ role: item.role, content: item.content }));
}

/** 挑一个能用的模型：配置指定的优先，否则取第一个可用模型。 */
async function pickModel(hostCall, config) {
  const wanted = String((config && config.chatModel) || '').trim();
  const wantedProvider = String((config && config.chatProviderId) || '').trim();
  if (wanted) return { providerId: wantedProvider, model: wanted };
  const providers = await hostCall('host.model.listProviders', {});
  const list = (providers && providers.providers) || [];
  for (const provider of list) {
    try {
      const res = await hostCall('host.model.listModels', { providerId: provider.id });
      const models = (res && res.models) || [];
      if (models.length) return { providerId: provider.id, model: models[0].id || models[0].model };
    } catch (e) {
      /* 换下一个供应商 */
    }
  }
  throw new Error('没有可用模型，先在应用里配置供应商和模型');
}

/**
 * 在宿主会话里聊一句（默认引擎）。
 *
 * 与 [reply] 的区别：消息真的进 App 的会话，用户在会话列表能看到、能接着聊、能翻历史；
 * 代价是每轮走一遍宿主 agent，比直连模型慢，也会带工具。
 * 人格没法塞进系统提示（会话的系统提示由宿主决定），所以每个会话只在第一条消息前带一次设定，
 * 之后靠上下文延续；换人格时会长一次。
 */
async function replyInSession(args) {
  const { hostCall, peer, text, config } = args;
  const { key, sessionId } = await bridge.ensureSession(peer);
  const seed = persona.buildSystemPrompt(config);
  const state = store.readState();
  const record = state.peers[key] || {};
  const needSeed = record.personaSeed !== seed;
  if (needSeed) {
    state.peers[key] = Object.assign({}, record, { personaSeed: seed });
    store.writeState(state);
  }
  const payload = needSeed
    ? '【聊天设定：照这个口吻说话，不用回应这段设定本身】\n' + seed + '\n\n' + String(text || '')
    : String(text || '');
  const since = Date.now();
  await hostCall('host.chat.sendMessage', { sessionId, text: payload });
  const reply = await bridge.collectReply(sessionId, since, config, null, null, peer);
  if (!reply || !reply.text) throw new Error('会话这一轮没产出回复');
  return { text: reply.text, replyId: reply.id, sessionId };
}

/**
 * 和模型聊一句。
 *
 * @param {object} args
 * @param {Function} args.hostCall 宿主 RPC
 * @param {object} args.peer 对端
 * @param {string} args.text 本轮用户输入
 * @param {object} args.config 插件配置
 * @returns {Promise<string>} 回复正文
 */
async function reply(args) {
  const { hostCall, peer, text, config } = args;
  const target = await pickModel(hostCall, config);
  const messages = messagesOf(peer, config.chatTurns);
  messages.push({ role: 'user', content: String(text || '') });

  const created = await hostCall('host.model.create', {
    providerId: target.providerId,
    model: target.model,
    name: 'qq-bot-chat',
    systemPrompt: persona.buildSystemPrompt(config),
  });
  const handleId = created.handle.id;
  let streamId = '';
  try {
    const started = await hostCall('host.model.start', { handleId, messages });
    streamId = started.streamId;
    let cursor = 0;
    let done = false;
    let streamed = '';
    let finalText = '';
    let guard = 0;
    while (!done && guard < 240) {
      guard += 1;
      const res = await hostCall('host.model.read', { streamId, cursor, waitMs: 15000 });
      cursor = typeof res.cursor === 'number' ? res.cursor : cursor;
      for (const event of (res.events || [])) {
        if (event.type === 'text') streamed += event.text;
      }
      done = Boolean(res.done);
      if (res.final) finalText = res.final.content || streamed;
      if (res.status === 'error') throw new Error((res.error && res.error.message) || '模型请求失败');
    }
    const out = String(finalText || streamed || '').trim();
    if (out) {
      append(peer, 'user', text);
      append(peer, 'assistant', out);
    }
    return out;
  } finally {
    try {
      await hostCall('host.model.close', { handleId });
    } catch (e) {
      /* 句柄清理失败不影响主流程 */
    }
  }
}

module.exports = { reply, replyInSession, clear, messagesOf, pickModel };
