'use strict';

const fs = require('fs');
const path = require('path');

/** 与其它 aiverse 插件一致：优先宿主给的数据目录，回退到用户目录下的 plugin-data。 */
const DATA_DIR =
  process.env.AICODE_DATA_DIR ||
  path.join(process.env.HOME || '/root', '.aiverse', 'plugin-data', 'aiverse.qq-bot');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const DEFAULT_CONFIG = {
  enabled: true,
  appId: '',
  sandbox: false,
  allowAll: false,
  allowUsers: [],
  allowGroups: [],
  /** 群成员白名单（member_openid）：非空时群内只允许这些成员驱动机器人。 */
  allowGroupMembers: [],
  /** 群内回复策略：at = 仅 @ 机器人时才回复；auto = 收到就回。 */
  groupReplyMode: 'at',
  /** 每个 QQ 会话等待 agent 结束的最长时间。 */
  runTimeoutMs: 180000,
  /** 单条 QQ 消息的最大长度，超出按段落切分。 */
  maxReplyChars: 900,
  /** 是否把工具审批自动放行（危险：等于把手机权限交给 QQ 里的人）。 */
  autoApproveTools: false,
  /** 一轮跑完把结果回传 QQ，兜住超时、进程被回收、宿主重启后丢回复的情况。 */
  fallbackPush: true,
  /** 有工具在等审批时提醒 QQ 那头，不用一直守着应用。 */
  approvalNotify: true,
  /** 陪聊模式：私聊直接和模型聊天，不必每条都跑任务。 */
  chatMode: true,
  /** 陪聊引擎：session = 走宿主会话（App 里能看到聊天）；model = 直连模型（更轻快，只在 QQ 里可见）。 */
  chatEngine: 'session',
  /** 陪聊人格预设 id（见 lib/persona.js）。 */
  persona: 'dafeiyu',
  /** 追加到人格后面的自写口吻。 */
  personaCustom: '',
  /** 带进上下文的历史轮数。 */
  chatTurns: 12,
  /** 指定陪聊用的供应商 / 模型，留空取第一个可用模型。 */
  chatProviderId: '',
  chatModel: '',
  /** 陪聊模式下放开所有私聊来源（不放开群）。 */
  allowAllC2C: true,
  /** 每人对端每分钟最多几条，防刷。 */
  chatPerMinute: 8,
};

const DEFAULT_STATE = {
  peers: {},
};

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readConfig() {
  const merged = Object.assign({}, DEFAULT_CONFIG, readJson(CONFIG_FILE, {}));
  merged.appId = String(merged.appId || '').trim();
  if (merged.chatEngine !== 'model') merged.chatEngine = 'session';
  merged.allowUsers = normalizeList(merged.allowUsers);
  merged.allowGroups = normalizeList(merged.allowGroups);
  merged.allowGroupMembers = normalizeList(merged.allowGroupMembers);
  merged.runTimeoutMs = clampNumber(merged.runTimeoutMs, 30000, 240000, DEFAULT_CONFIG.runTimeoutMs);
  merged.maxReplyChars = clampNumber(merged.maxReplyChars, 200, 2000, DEFAULT_CONFIG.maxReplyChars);
  merged.groupReplyMode = merged.groupReplyMode === 'auto' ? 'auto' : 'at';
  merged.fallbackPush = merged.fallbackPush !== false;
  merged.chatMode = merged.chatMode !== false;
  merged.allowAllC2C = merged.allowAllC2C !== false;
  merged.chatTurns = clampNumber(merged.chatTurns, 0, 24, DEFAULT_CONFIG.chatTurns);
  merged.chatPerMinute = clampNumber(merged.chatPerMinute, 1, 60, DEFAULT_CONFIG.chatPerMinute);
  merged.approvalNotify = merged.approvalNotify !== false;
  return merged;
}

function writeConfig(patch) {
  const next = Object.assign(readConfig(), patch || {});
  if (next.allowUsers) next.allowUsers = normalizeList(next.allowUsers);
  if (next.allowGroups) next.allowGroups = normalizeList(next.allowGroups);
  if (next.allowGroupMembers) next.allowGroupMembers = normalizeList(next.allowGroupMembers);
  writeJson(CONFIG_FILE, next);
  return readConfig();
}

function readState() {
  const merged = Object.assign({}, DEFAULT_STATE, readJson(STATE_FILE, {}));
  if (!merged.peers || typeof merged.peers !== 'object') merged.peers = {};
  return merged;
}

function writeState(next) {
  writeJson(STATE_FILE, next);
}

function normalizeList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean);
  }
  return String(value || '')
    .split(/[\s,，;；]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

/** 环形日志，供配置页展示最近一次运行情况。 */
const logs = [];
const LOG_LIMIT = 200;

function log(message) {
  const line = new Date().toISOString().slice(11, 19) + ' ' + String(message);
  logs.push(line);
  if (logs.length > LOG_LIMIT) logs.shift();
  process.stderr.write('[qq-bot] ' + message + '\n');
}

function recentLogs(limit) {
  const n = Math.min(LOG_LIMIT, Math.max(1, Number(limit) || 60));
  return logs.slice(-n);
}

module.exports = {
  DATA_DIR,
  CONFIG_FILE,
  STATE_FILE,
  DEFAULT_CONFIG,
  readConfig,
  writeConfig,
  readState,
  writeState,
  normalizeList,
  log,
  recentLogs,
};
