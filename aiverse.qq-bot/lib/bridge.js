'use strict';

/**
 * QQ 对端 ↔ AiVerse 会话的桥。
 *
 * 一个 QQ 私聊用户或一个群对应一个独立会话；会话 id 持久化在 state.json。
 * 同一对端的请求串行执行，避免两条消息同时往一个会话里灌。
 */

const { hostCall } = require('./rpc');
const store = require('./store');

const queues = new Map();

function peerKey(peer) {
  return peer.kind + ':' + peer.id;
}

function titleFor(peer) {
  const suffix = peer.id.slice(-6);
  return peer.kind === 'group' ? 'QQ 群 ' + suffix : 'QQ ' + (peer.name || '用户') + ' ' + suffix;
}

async function sessionAlive(sessionId) {
  if (!sessionId) return false;
  try {
    await hostCall('host.chat.getSession', { sessionId });
    return true;
  } catch (e) {
    return false;
  }
}

async function ensureSession(peer) {
  const key = peerKey(peer);
  const state = store.readState();
  const existing = state.peers[key];
  if (existing && (await sessionAlive(existing.sessionId))) {
    return { key, sessionId: existing.sessionId, created: false };
  }
  const created = await hostCall('host.chat.createSession', { title: titleFor(peer) });
  const sessionId = created && created.session ? created.session.id : '';
  if (!sessionId) throw new Error('宿主未返回会话 id');
  state.peers[key] = {
    sessionId,
    kind: peer.kind,
    peerId: peer.id,
    name: peer.name || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  store.writeState(state);
  store.log('为 ' + key + ' 新建会话 ' + sessionId);
  return { key, sessionId, created: true };
}

function touch(key) {
  const state = store.readState();
  if (state.peers[key]) {
    state.peers[key].updatedAt = Date.now();
    store.writeState(state);
  }
}

function isAllowed(peer, config) {
  if (config.allowAll) return true;
  if (peer.kind === 'group') {
    if (config.allowGroups.length === 0) return false;
    return config.allowGroups.indexOf(peer.id) >= 0;
  }
  if (config.allowUsers.length === 0) return false;
  return config.allowUsers.indexOf(peer.id) >= 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 从消息列表里取本轮最后一条助手正文；没有就返回空串。 */
async function readAssistantReply(sessionId, since) {
  const list = await hostCall('host.chat.listMessages', { sessionId, limit: 60 });
  const messages = (list && list.messages) || [];
  let reply = '';
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    if (!message.content || !String(message.content).trim()) continue;
    // 自动压缩 / 上下文摘要不是本轮回答，跳过，避免把摘要当成回复发到 QQ。
    if (message.isCompactionMarker || message.isContextSummary || message.isCompacted) continue;
    if (typeof message.timestamp === 'number' && message.timestamp < since - 1000) continue;
    reply = message.content;
  }
  return reply;
}

/** 等 agent 跑完后取最后一条助手正文；期间按需自动放行工具审批。 */
async function collectReply(sessionId, since, config, shouldStop) {
  const deadline = Date.now() + config.runTimeoutMs;
  // run 结束但正文还没落库、或 submit 后 run 尚未起来时的空转保护：连续 45 拍仍无正文即放弃。
  let idleMisses = 0;
  while (Date.now() < deadline) {
    if (shouldStop && shouldStop()) return '';
    const waited = await hostCall('host.chat.waitForRun', {
      sessionId,
      timeoutMs: Math.min(15000, Math.max(2000, deadline - Date.now())),
    });
    if (config.autoApproveTools) {
      try {
        const approvals = await hostCall('host.chat.listApprovals', { sessionId });
        if (approvals && approvals.tool) {
          await hostCall('host.chat.resolveToolApproval', {
            sessionId,
            requestId: approvals.tool.id,
            choice: 'once',
          });
          store.log('自动放行工具审批：' + approvals.tool.toolName);
          continue;
        }
      } catch (e) {
        /* 审批查询失败不影响主流程 */
      }
    }
    const reply = await readAssistantReply(sessionId, since);
    if (reply) return reply;
    const running = !!(waited && (waited.timedOut === true || (waited.run && waited.run.running === true)));
    if (running) {
      idleMisses = 0;
      continue;
    }
    // 空闲但没读到正文：可能是 submit 还没把 run 拉起来，也可能是终态消息尚未落库。
    // 原先这里 15 秒后直接返回空，长任务会把“应用里已经出的回复”丢掉。
    idleMisses += 1;
    if (idleMisses > 45) return '';
    await sleep(1000);
  }
  return '';
}

async function handleOne(job) {
  const { peer, text, messageId, config } = job;
  const { key, sessionId } = await ensureSession(peer);
  const since = Date.now();
  await hostCall('host.chat.sendMessage', { sessionId, text });
  const reply = await collectReply(sessionId, since, config, () => job.cancelled);
  touch(key);
  if (!reply) {
    return { ok: false, empty: true, sessionId, messageId };
  }
  return { ok: true, sessionId, messageId, text: reply };
}

/**
 * 入队处理一条 QQ 消息；返回最终回复文本（可能为空，表示超时或没内容）。
 */
function handleMessage(peer, text, messageId, config) {
  const key = peerKey(peer);
  const previous = queues.get(key) || Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(() => handleOne({ peer, text, messageId, config }));
  queues.set(
    key,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

/** 按长度切分，优先在换行处断，避免把代码块截成两半。 */
function splitReply(text, limit) {
  const max = Math.max(200, Number(limit) || 1800);
  const body = String(text || '').trim();
  if (!body) return [];
  if (body.length <= max) return [body];
  const parts = [];
  let rest = body;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}


/** 当前对端绑定的会话 id（没有则空串）。 */
function currentSession(peer) {
  const state = store.readState();
  const record = state.peers[peerKey(peer)];
  return record ? record.sessionId : '';
}

/**
 * 解除对端与会话的绑定：下次消息会新建会话。
 * 旧会话本身不删，仍能在应用的会话列表里翻到。
 */
function resetPeer(peer) {
  const state = store.readState();
  const key = peerKey(peer);
  const old = state.peers[key];
  if (!old) return '';
  delete state.peers[key];
  store.writeState(state);
  store.log('解除 ' + key + ' 与会话 ' + old.sessionId + ' 的绑定');
  return old.sessionId;
}

module.exports = { handleMessage, splitReply, peerKey, ensureSession, isAllowed, currentSession, resetPeer, collectReply, readAssistantReply };
