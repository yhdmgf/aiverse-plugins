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
/** peerKey → 尚未完成的 job 集合，/stop 与 /new 时统一标记取消。 */
const pendingJobs = new Map();
/** 单个对端最多排队几条；再多就直接拒绝，避免有人刷屏排到几小时后。 */
const MAX_PENDING_PER_PEER = 3;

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
  const members = config.allowGroupMembers || [];
  if (peer.kind === 'group') {
    if (!config.allowGroups || config.allowGroups.indexOf(peer.id) < 0) return false;
    // 群成员白名单非空时逐人校验；主动推送没有成员身份，只校验群本身。
    if (members.length && peer.memberId && members.indexOf(peer.memberId) < 0) return false;
    return true;
  }
  if (!config.allowUsers || config.allowUsers.length === 0) return false;
  return config.allowUsers.indexOf(peer.id) >= 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 最近一次已经发到 QQ 的消息 id，用于“补发”与正常回复的去重。 */
const lastPushed = new Map();

function markPushed(sessionId, messageId, text) {
  if (!sessionId) return;
  lastPushed.set(sessionId, { id: messageId || '', text: String(text || '') });
}

function lastPushedId(sessionId) {
  const record = lastPushed.get(sessionId);
  return (record && record.id) || '';
}

/** 正文级的去重键：宿主没给消息 id 时用它兜底。 */
function lastPushedText(sessionId) {
  const record = lastPushed.get(sessionId);
  return (record && record.text) || '';
}

/**
 * 从消息列表里取本轮最后一条助手消息（正文 + id）。
 * 带上 id 是为了让兜底补发能判断“这条已经发过了”，不至于重复刷屏。
 */
async function readLastReply(sessionId, since) {
  const list = await hostCall('host.chat.listMessages', { sessionId, limit: 60 });
  const messages = (list && list.messages) || [];
  let found = null;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    if (!message.content || !String(message.content).trim()) continue;
    // 自动压缩 / 上下文摘要不是本轮回答，跳过，避免把摘要当成回复发到 QQ。
    if (message.isCompactionMarker || message.isContextSummary || message.isCompacted) continue;
    if (typeof message.timestamp === 'number' && message.timestamp < since - 1000) continue;
    found = {
      id: String(message.id || message.messageId || ''),
      text: String(message.content),
      timestamp: typeof message.timestamp === 'number' ? message.timestamp : 0,
    };
  }
  return found;
}

/** 只要正文的老接口，内部复用 readLastReply。 */
async function readAssistantReply(sessionId, since) {
  const reply = await readLastReply(sessionId, since);
  return reply ? reply.text : '';
}

/** 等 agent 跑完后取最后一条助手正文；期间按需自动放行工具审批。 */
async function collectReply(sessionId, since, config, shouldStop, notice, peer) {
  let approvalNotified = false;
  // 群聊里不自动放行：群成员无法逐个确认，等于把手机权限交给整个群。
  const canAutoApprove = Boolean(config.autoApproveTools) && !(peer && peer.kind === 'group');
  const deadline = Date.now() + config.runTimeoutMs;
  // run 结束但正文还没落库、或 submit 后 run 尚未起来时的空转保护：连续 45 拍仍无正文即放弃。
  let idleMisses = 0;
  while (Date.now() < deadline) {
    if (shouldStop && shouldStop()) return null;
    const waited = await hostCall('host.chat.waitForRun', {
      sessionId,
      timeoutMs: Math.min(15000, Math.max(2000, deadline - Date.now())),
    });
    try {
      const approvals = await hostCall('host.chat.listApprovals', { sessionId });
      if (approvals && approvals.tool) {
        if (canAutoApprove) {
          await hostCall('host.chat.resolveToolApproval', {
            sessionId,
            requestId: approvals.tool.id,
            choice: 'once',
          });
          store.log('自动放行工具审批：' + approvals.tool.toolName);
          continue;
        }
        // 不自动放行时必须告诉 QQ 那头在等审批，否则只会看到一直“正在处理”。
        if (!approvalNotified && typeof notice === 'function') {
          approvalNotified = true;
          await notice('需要审批：' + (approvals.tool.toolName || '工具') + '\n回复 /approve 放行，/deny 拒绝。');
        }
      }
    } catch (e) {
      /* 审批查询失败不影响主流程 */
    }
    const reply = await readLastReply(sessionId, since);
    if (reply && reply.text) return reply;
    const running = !!(waited && (waited.timedOut === true || (waited.run && waited.run.running === true)));
    if (running) {
      idleMisses = 0;
      continue;
    }
    // 空闲但没读到正文：可能是 submit 还没把 run 拉起来，也可能是终态消息尚未落库。
    // 原先这里 15 秒后直接返回空，长任务会把“应用里已经出的回复”丢掉。
    idleMisses += 1;
    if (idleMisses > 45) return null;
    await sleep(1000);
  }
  return null;
}

async function handleOne(job) {
  const { peer, text, messageId, config } = job;
  const { key, sessionId } = await ensureSession(peer);
  const since = Date.now();
  job.sessionId = sessionId;
  await hostCall('host.chat.sendMessage', { sessionId, text });
  const reply = await collectReply(sessionId, since, config, () => job.cancelled, job.notice, peer);
  touch(key);
  if (!reply || !reply.text) {
    return { ok: false, empty: true, sessionId, messageId };
  }
  return { ok: true, sessionId, messageId, text: reply.text, replyId: reply.id };
}

/**
 * 入队处理一条 QQ 消息；返回最终回复文本（可能为空，表示超时或没内容）。
 */
function handleMessage(peer, text, messageId, config, hooks) {
  const key = peerKey(peer);
  const set = pendingJobs.get(key) || new Set();
  if (set.size >= MAX_PENDING_PER_PEER) {
    store.log('队列已满（' + set.size + ' 条），丢弃来自 ' + key + ' 的新消息');
    return Promise.resolve({ ok: false, queueFull: true, pending: set.size, sessionId: '', messageId });
  }
  const job = { peer, text, messageId, config, cancelled: false, notice: hooks && hooks.notice };
  set.add(job);
  pendingJobs.set(key, set);
  const cleanup = () => {
    set.delete(job);
    if (set.size === 0) pendingJobs.delete(key);
  };
  const previous = queues.get(key) || Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(() => handleOne(job));
  run.then(cleanup, cleanup);
  queues.set(
    key,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

/** 把这个对端排队中和正在跑的 job 全部标记取消，返回标记数量。 */
function cancelPeer(peer) {
  const set = pendingJobs.get(peerKey(peer));
  let count = 0;
  if (set) {
    for (const job of set) {
      if (!job.cancelled) {
        job.cancelled = true;
        count += 1;
      }
    }
  }
  queues.delete(peerKey(peer));
  return count;
}

/** 把模型输出的 Markdown 压成 QQ 能正常显示的纯文本。 */
function toPlain(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/^\s*```[^\n]*$/gm, '');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    // 单星号/单下划线只在两侧是空白或标点时当强调处理，
    // 否则会把 2*3*4、a*b 这类式子里的符号一起吃掉。
    .replace(/(^|[\s(（[【「“])[*_]([^\s*_][^*_\n]{0,80}?)[*_](?=$|[\s)）\]】」”,，。.!?！？;；:：])/gm, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1');
  s = s.replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1（$2）');
  s = s.replace(/^\s*>\s?/gm, '');
  s = s.replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '');
  s = s.replace(/^\s*\|(.*)\|\s*$/gm, function (m, row) {
    return row.split('|').map(function (cell) { return cell.trim(); })
      .filter(function (cell) { return cell; }).join('　');
  });
  s = s.replace(/^\s*[-*+]\s+/gm, '· ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

/** 按长度切分，优先在换行处断，避免把代码块截成两半。 */
function splitReply(text, limit) {
  // QQ 单条文本上限约 1000 字，超了直接 400，因此这里再压一道硬上限。
  const max = Math.min(1000, Math.max(200, Number(limit) || 900));
  const body = toPlain(text);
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


/** 按会话 id 反查对端；补发与审批提示要用。 */
function peerForSession(sessionId) {
  if (!sessionId) return null;
  const state = store.readState();
  for (const key of Object.keys(state.peers)) {
    const record = state.peers[key];
    if (record && record.sessionId === sessionId) {
      return { kind: record.kind === 'group' ? 'group' : 'c2c', id: record.peerId, name: record.name || '' };
    }
  }
  return null;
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

module.exports = {
  handleMessage,
  cancelPeer,
  splitReply,
  toPlain,
  peerKey,
  ensureSession,
  isAllowed,
  currentSession,
  resetPeer,
  collectReply,
  readAssistantReply,
  readLastReply,
  markPushed,
  lastPushedId,
  lastPushedText,
  peerForSession,
};
