'use strict';

/**
 * 豆包每日签到：直接使用已导入的网页登录 Cookie 调用官方接口，不依赖无障碍或浏览器。
 * 多账号时按导入顺序逐个签到，单个账号失败不影响其余账号。
 *
 * 流程与豆包网关 APK 1.5.4 / 活动页一致：
 *   1. POST /alice/user/launch              取活动组编码（ug_campaign_info.campaign_group_code）
 *   2. POST /alice/ug/campaign/v3/detail/   查今天是否已签到
 *   3. POST /alice/ug/campaign/landing/checkin  请求体 {"scene": 活动组编码}
 */

const https = require('https');
const accounts = require('./accounts');

const BASE = 'https://www.doubao.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';
const DEFAULT_GROUP = 'pc_incentive_task_mvp_v3';

const messages = Object.freeze({
  success: '签到成功，额度已到账。',
  already: '今日已经签过，无需重复签到。',
  partial: '部分账号签到成功，其余失败，请查看下方明细。',
  login: '豆包登录已失效，请重新导入登录 Cookie。',
  noCredential: '请先导入豆包登录 Cookie。',
  failed: '签到失败，请稍后重试。',
  network: '网络连接失败，请稍后重试。',
  storage: '签到记录保存失败，请核对后再试。',
  stopped: '任务已停止，请核对签到状态。',
});

const isDone = code => code === 'already' || code === 'success';
const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

function clock(now) {
  // 签到日按北京时间计算，不依赖宿主时区。
  const local = new Date(now + 8 * 3600000).toISOString();
  return { day: local.slice(0, 10), time: local.slice(11, 16) };
}

function cookieValue(cookie, name) {
  const m = String(cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
  return m ? m[1].trim() : '';
}

function query(acc) {
  const params = [
    ['aid', '1044603'], ['real_aid', '1044603'], ['device_platform', 'web'],
    ['version_code', '20800'], ['samantha_web', '1'], ['web_platform', 'desktop'],
    ['doubao_device_platform', 'desktop'], ['client_platform', 'pc_client'],
    ['pkg_type', 'release_version'], ['runtime', 'web'], ['runtime_version', '3.42.2'],
    ['pc_version', '2.33.5'], ['doubao_pc_version', '2.33.5'], ['use-olympus-account', '1'],
    ['language', 'zh'], ['region', 'CN'], ['sys_region', 'CN'],
    ['device_id', acc.deviceId], ['web_id', acc.webId], ['fp', acc.fp],
  ];
  return params.filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v))).join('&');
}

function post(path, body, acc) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body || {}), 'utf8');
    const url = new URL(BASE + path + '?' + query(acc));
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Agw-Js-Conv': 'str',
      'Content-Type': 'application/json',
      Cookie: acc.cookie,
      Origin: BASE,
      Referer: BASE + '/chat/',
      'User-Agent': UA,
      'Content-Length': payload.length,
    };
    const csrf = cookieValue(acc.cookie, 'passport_csrf_token') || cookieValue(acc.cookie, 'passport_csrf_token_default');
    if (csrf) headers['x-tt-passport-csrf-token'] = csrf;
    const req = https.request({
      hostname: url.hostname, path: url.pathname + url.search, method: 'POST',
      headers, timeout: 15000,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
        resolve({ status: res.statusCode || 0, json, text });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

function bizCode(res) {
  if (!res.json) return undefined;
  const code = res.json.code ?? res.json.status_code;
  return code === undefined || code === null ? undefined : Number(code);
}

function okCode(code) { return code === 0 || code === 200; }

function authError(res) {
  if (res.status === 401 || res.status === 403) return true;
  if (bizCode(res) === 710012001) return true;
  return /登录|session_expired|without login|not login/i.test(res.text || '');
}

function errMessage(res) {
  if (!res.json) return '';
  const msg = res.json.msg || res.json.message || '';
  return String(msg).slice(0, 160);
}

function dailyTask(data) {
  if (!data || typeof data !== 'object') return null;
  const list = Array.isArray(data.tasks) ? data.tasks
    : Array.isArray(data.campaigns) ? data.campaigns : [];
  for (const task of list) {
    if (!task || typeof task !== 'object') continue;
    const code = String(task.campaign_code || task.campaign_item_code || '').trim();
    if (code === 'daily_signin' || task.daily_checkin) return task;
  }
  if (data.daily_checkin) return { daily_checkin: data.daily_checkin };
  return null;
}

function checkedToday(data) {
  const task = dailyTask(data);
  if (!task) return false;
  if (task.daily_checkin && task.daily_checkin.checked_in_today === true) return true;
  return Number(task.task_status) === 3;
}

/** 单个账号签到。返回 {code, message?, rewardStatus?, continuousDays?, idempotent?, confirmed?} */
async function runOne(acc, { request, progress = () => {}, active = () => true } = {}) {
  if (!acc || !acc.cookie) return { code: 'noCredential' };
  const send = request || post;
  progress('正在获取签到活动…');
  let res = await send('/alice/user/launch', {}, acc);
  if (authError(res)) return { code: 'login' };
  if (res.status < 200 || res.status >= 300 || !res.json) return { code: 'failed', message: errMessage(res) };
  if (!okCode(bizCode(res))) return { code: 'failed', message: errMessage(res) };
  const info = res.json.data && res.json.data.ug_campaign_info;
  const group = String((info && info.campaign_group_code) || '').trim() || DEFAULT_GROUP;

  progress('正在查询今日签到状态…');
  res = await send('/alice/ug/campaign/v3/detail/', { campaign_group_code: group }, acc);
  if (authError(res)) return { code: 'login' };
  if (res.status < 200 || res.status >= 300 || !res.json) return { code: 'failed', message: errMessage(res) };
  if (!okCode(bizCode(res))) return { code: 'failed', message: errMessage(res) };
  if (checkedToday(res.json.data || {})) return { code: 'already' };

  if (!active()) return { code: 'stopped' };
  progress('正在签到…');
  res = await send('/alice/ug/campaign/landing/checkin', { scene: group }, acc);
  if (authError(res)) return { code: 'login' };
  if (res.status < 200 || res.status >= 300 || !res.json) return { code: 'failed', message: errMessage(res) };
  if (!okCode(bizCode(res))) return { code: 'failed', message: errMessage(res) };
  const result = res.json.data || {};
  if (result.checked_in !== true) return { code: 'failed', message: errMessage(res) };

  const out = { code: 'success', rewardStatus: result.reward_status, continuousDays: result.continuous_days, idempotent: result.idempotent === true };
  // 复查一次确认状态，失败不影响已拿到的签到结果。
  try {
    const confirm = await send('/alice/ug/campaign/v3/detail/', { campaign_group_code: group }, acc);
    if (confirm && confirm.json && okCode(bizCode(confirm)) && checkedToday(confirm.json.data || {})) out.confirmed = true;
  } catch { /* 忽略复查错误 */ }
  return out;
}

function summarize(results) {
  if (!results.length) return 'noCredential';
  const done = results.filter(r => isDone(r.code)).length;
  if (done === results.length) return results.every(r => r.code === 'already') ? 'already' : 'success';
  if (done > 0) return 'partial';
  return results[0].code;
}

/** 多账号依次签到，单个失败不影响其余账号。 */
async function runAll(list, opts = {}) {
  const results = [];
  if (!Array.isArray(list) || !list.length) return { code: 'noCredential', results };
  for (let i = 0; i < list.length; i++) {
    const acc = list[i];
    const label = acc.label || '豆包网页';
    opts.progress?.(list.length > 1 ? '正在签到 ' + (i + 1) + '/' + list.length + '：' + label : '正在签到：' + label);
    let r;
    try {
      r = await runOne(acc, opts);
    } catch { r = { code: 'network' }; }
    if (!r || !Object.hasOwn(messages, r.code)) r = { code: 'failed' };
    const item = { id: acc.id, label, code: r.code };
    for (const key of ['message', 'rewardStatus', 'continuousDays', 'idempotent', 'confirmed']) {
      if (r[key] !== undefined) item[key] = r[key];
    }
    results.push(item);
  }
  return { code: summarize(results), results };
}

function createCheckin({ store, host, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), request = post, pickAccounts }) {
  const raw = store.readConfig().checkin || {};
  let settings = {
    time: validTime(raw.time) ? raw.time : '09:00',
    enabled: raw.enabled === true && validTime(raw.time),
  };
  let last = raw.last || null;
  let progress = '', closed = false, checking = false, timer;
  const pick = pickAccounts || (() => accounts.available());
  function persist(config, result) {
    store.writeConfig({ checkin: { ...config, last: result } });
    settings = config;
    last = result;
  }
  function lastResults() {
    if (!last) return [];
    if (Array.isArray(last.results)) return last.results;
    // 兼容 1.2.2 及更早的单账号记录格式。
    if (last.code) return [{ id: last.accountId || '', label: last.label || '豆包网页', code: last.code, message: last.message,
      rewardStatus: last.rewardStatus, continuousDays: last.continuousDays, idempotent: last.idempotent, confirmed: last.confirmed }];
    return [];
  }
  function status() {
    const { day, time } = clock(now());
    const today = last?.day === day;
    const results = today ? lastResults() : [];
    const done = today && results.length > 0 && results.every(r => isDone(r.code));
    const summary = progress || (today ? messages[last.code] : '今天还没有签到记录。');
    const list = pick() || [];
    return { ok: true, ...settings, day, timeNow: time, running: !!progress, done, summary,
      availableAccounts: list.map(acc => ({ id: acc.id, label: acc.label, tokenPreview: accounts.publicView(acc).tokenPreview })),
      accounts: results.map(r => ({ ...r, message: messages[r.code] })),
      last: last && !progress ? { ...last, message: messages[last.code] } : null };
  }
  function save(args) {
    if (progress) return { ok: false, error: '任务执行中，请稍后再改签到设置。' };
    if (!validTime(args.time) || typeof args.enabled !== 'boolean') {
      return { ok: false, error: '时间应为 00:00–23:59。' };
    }
    persist({ time: args.time, enabled: args.enabled }, last);
    wake();
    return status();
  }
  async function execute(record) {
    let result;
    try {
      result = await runAll(pick(), { request, progress: text => { progress = text; },
        active: () => !closed && clock(now()).day === record.day });
    } catch { result = { code: 'network', results: [] }; }
    if (!closed) {
      const finished = { ...record, code: result.code, at: now(), results: result.results || [] };
      try { persist(settings, finished); } catch { last = { ...finished, code: 'storage' }; }
    }
    progress = '';
    if (!closed && record.auto) {
      try { await host.call('host.tip', { title: '豆包每日签到', text: messages[last.code] }); } catch { /* 结果仍可在配置页查看 */ }
    }
  }
  function start(auto = false) {
    const state = status();
    if (closed || progress || state.done || (auto && !due(state))) return state;
    // 先写占位：重载 / 异常退出后当天不再自动触发，允许用户核实后手动重试。
    const record = { day: state.day, at: now(), code: 'interrupted', auto, results: [] };
    persist(settings, record);
    progress = '正在启动签到';
    void execute(record);
    return status();
  }
  function due(state) {
    return state.enabled && !state.running && state.timeNow >= state.time && state.last?.day !== state.day;
  }
  async function tick() {
    if (closed || checking || !due(status())) return;
    checking = true;
    try {
      if (await host.call('host.app.isForeground') === true) start(true);
    } catch { /* 宿主未就绪时下轮再试 */ }
    finally { checking = false; }
  }
  function wake() {
    clearTimeout(timer);
    if (!closed && settings.enabled) timer = setTimeout(tick, 1500);
    return { ok: true };
  }
  function close() { closed = true; clearTimeout(timer); }
  return { status, start, save, tick, wake, close };
}

module.exports = { createCheckin, clock, runOne, runAll, summarize, checkedToday, query, cookieValue, messages };
