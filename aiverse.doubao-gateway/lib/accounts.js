'use strict';

/**
 * 豆包网页网关：凭据存储。
 *
 * 豆包网页版的登录态就是 Cookie（关键是 sessionid），本模块把它和一组设备标识
 * （device_id / web_id / fp，每个账号独立）持久化到插件数据目录。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const upstream = require('./upstream');

const DATA_DIR = process.env.AICODE_DATA_DIR || path.join(process.env.HOME || '/root', '.aiverse', 'plugin-data', 'aiverse.doubao-gateway');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const DEFAULT_CONFIG = { host: '127.0.0.1', port: 6768, apiKey: '', defaultModel: 'doubao-chat', autoStart: false };

function ensureDir() { fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 }); }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  ensureDir();
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readConfig() {
  const merged = Object.assign({}, DEFAULT_CONFIG, readJson(CONFIG_FILE, {}));
  merged.port = Number(merged.port) || DEFAULT_CONFIG.port;
  return merged;
}

function writeConfig(patch) {
  const next = Object.assign(readConfig(), patch);
  writeJson(CONFIG_FILE, next);
  return next;
}

// ── 设备标识 ──────────────────────────────────────────────────

function randomDigits(n) {
  let s = '';
  while (s.length < n) s += String(crypto.randomInt(0, 10));
  return s;
}

function randomFp() {
  const seg = (n) => crypto.randomBytes(n).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n);
  return 'verify_' + seg(10) + '_' + seg(8) + '_' + seg(4) + '_' + seg(4) + '_' + seg(4) + '_' + seg(8);
}

// ── 凭据 ──────────────────────────────────────────────────────

let cache = null;

function normalize(acc) {
  const cookie = String(acc.cookie || '');
  let deviceId = String(acc.deviceId || '');
  let webId = String(acc.webId || '');
  let fp = String(acc.fp || '');
  if (!deviceId) deviceId = randomDigits(15);
  if (!webId) webId = randomDigits(19);
  if (!fp) fp = randomFp();
  return {
    id: acc.id || crypto.randomUUID(),
    label: acc.label || '豆包网页',
    cookie,
    deviceId,
    webId,
    fp,
    userId: acc.userId || '',
    enabled: acc.enabled !== false,
    lastError: acc.lastError || '',
    lastUsedAt: Number(acc.lastUsedAt || 0),
    useCount: Number(acc.useCount || 0),
  };
}

function load() {
  if (cache) return cache;
  const raw = readJson(ACCOUNTS_FILE, { accounts: [] });
  cache = (Array.isArray(raw.accounts) ? raw.accounts : []).map(normalize);
  return cache;
}

function save(list) {
  cache = list.map(normalize);
  writeJson(ACCOUNTS_FILE, { accounts: cache });
  return cache;
}

function all() { return load().slice(); }
function get(id) { return load().find((a) => a.id === id) || null; }

function add(input) {
  const list = all();
  const acc = normalize({
    id: crypto.randomUUID(),
    label: String(input.label || '').trim() || '豆包网页',
    cookie: String(input.cookie || ''),
    userId: input.userId || '',
  });
  if (!upstream.cookieValue(acc.cookie, 'sessionid')) throw new Error('Cookie 里缺少 sessionid');
  list.push(acc);
  save(list);
  return acc;
}

/** 智能导入：接受整串 Cookie 或单个 sessionid；导入前向豆包校验登录态并记录昵称。 */
async function addSmart(input) {
  const cookie = upstream.normalizeCookie(input && (input.cookie || input.token));
  if (!cookie) throw new Error('缺少 Cookie 或 sessionid');
  if (!upstream.cookieValue(cookie, 'sessionid')) throw new Error('Cookie 里缺少 sessionid');
  const info = await upstream.getUserInfo(cookie);
  return add({ cookie, userId: info.userId, label: (input && input.label) || info.screenName || '豆包网页' });
}

function update(id, patch) {
  const list = all();
  const idx = list.findIndex((a) => a.id === id);
  if (idx < 0) throw new Error('凭据不存在');
  list[idx] = normalize(Object.assign({}, list[idx], patch, { id }));
  save(list);
  return list[idx];
}

function remove(id) { save(all().filter((a) => a.id !== id)); return true; }

function available() { return all().filter((a) => a.enabled && a.cookie); }

async function probe(id) {
  const acc = get(id);
  if (!acc) throw new Error('凭据不存在');
  try {
    const info = await upstream.getUserInfo(acc.cookie);
    const next = update(id, { lastError: '', userId: info.userId });
    return { ok: true, account: next, screenName: info.screenName };
  } catch (e) {
    update(id, { lastError: String((e && e.message) || e) });
    throw e;
  }
}

function markError(id, message) { const a = get(id); return a ? update(id, { lastError: String(message || '') }) : null; }
function clearError(id) { const a = get(id); return a ? update(id, { lastError: '' }) : null; }
function touch(id) { const a = get(id); if (a) update(id, { lastUsedAt: Date.now(), useCount: (a.useCount || 0) + 1 }); }

function previewCookie(cookie) {
  const sid = upstream.cookieValue(cookie, 'sessionid');
  if (!sid) return '';
  return sid.length <= 12 ? '••••' : sid.slice(0, 6) + '…' + sid.slice(-4);
}

function publicView(acc) {
  return {
    id: acc.id,
    label: acc.label,
    enabled: acc.enabled,
    userId: acc.userId,
    lastError: acc.lastError,
    lastUsedAt: acc.lastUsedAt,
    useCount: acc.useCount || 0,
    tokenPreview: previewCookie(acc.cookie),
  };
}

module.exports = {
  DATA_DIR, ACCOUNTS_FILE, CONFIG_FILE, DEFAULT_CONFIG,
  readConfig, writeConfig, all, get, add, addSmart, update, remove, available, probe,
  markError, clearError, touch, publicView, save,
};
