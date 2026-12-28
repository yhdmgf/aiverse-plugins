'use strict';

/**
 * 豆包网页版协议客户端（2026-12 抓包对齐，pc_version 3.48.0）。
 *
 * 两种模式（对应网页输入框上方的「对话 / 工作」开关）：
 *   - chat  （mode_id "1"，agent_mode 2）：模型 快速(0) / 专家(3)
 *   - office（mode_id "3"，agent_mode 1）：模型 自动(9) / 豆包 2.1 Lite / Pro / DeepSeek / GLM / Kimi / Qwen / MiMo …
 *
 * 登录态：Cookie（关键是 sessionid）。额度：POST /alice/commerce/sale/subscription/quota_balance/detail/
 */

const https = require('https');
const crypto = require('crypto');

const BASE = 'www.doubao.com';
const BOT_ID = '7338286299411103781';
const PC_VERSION = '3.48.0';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
const W300 = { memory_profile: '300k_230', total_window_size: '300000' };

// ── 模型表 ────────────────────────────────────────────────────
// id：对外模型名；mode：chat/office；key：豆包 model_item_key；eff：默认推理强度；extra：model_extra_params
// rate：网页上标注的额度消耗倍率（仅展示）
const MODELS = [
  { id: 'doubao-chat', name: '豆包（对话·快速，不开工作模式）', mode: 'chat', key: '0', eff: 3, rate: '免费档' },
  { id: 'doubao-chat-expert', name: '豆包（对话·专家，不开工作模式）', mode: 'chat', key: '3', eff: 4, rate: '' },
  { id: 'doubao-work', name: '豆包工作（自动）', mode: 'office', key: '9', eff: 8, extra: { total_window_size: '256000' }, rate: '小额免费' },
  { id: 'doubao-2.1-lite', name: '豆包 2.1 Lite（工作）', mode: 'office', key: 'seed-lite-7b', eff: 8, extra: { memory_profile: '256k', total_window_size: '256000' }, rate: '0.01x' },
  { id: 'doubao-2.1-pro', name: '豆包 2.1 Pro（工作）', mode: 'office', key: '5', eff: 5, extra: { total_window_size: '256000' }, rate: '0.65x' },
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash（工作）', mode: 'office', key: 'person-deepseek-v4-1-flash-261017', eff: 5, extra: W300, rate: '0.01x' },
  { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro（工作）', mode: 'office', key: 'person-deepseek-v4-pro-ga-260813', eff: 5, extra: W300, rate: '0.46x' },
  { id: 'glm-5.4', name: 'GLM 5.4（工作）', mode: 'office', key: 'person-glm-5-4', eff: 5, extra: W300, rate: '0.80x' },
  { id: 'glm-5.3', name: 'GLM 5.3（工作）', mode: 'office', key: 'person-glm-5-3-261111', eff: 5, extra: W300, rate: '0.80x' },
  { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash（工作）', mode: 'office', key: 'person-glm-5-3-flash-261111', eff: 5, extra: W300, rate: '0.08x' },
  { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro（工作）', mode: 'office', key: 'person-kimi-k3-1-pro-261111', eff: 5, extra: W300, rate: '0.95x' },
  { id: 'kimi-k3.1-pro-fast', name: 'Kimi K3.1 Pro 高速（工作）', mode: 'office', key: 'person-kimi-k3-1-pro-highspeed-261111', eff: 5, extra: W300, rate: '1.44x' },
  { id: 'kimi-k3', name: 'Kimi K3（工作）', mode: 'office', key: 'person-kimi-k3-261111', eff: 5, extra: W300, rate: '1.48x' },
  { id: 'qwen-4-max', name: 'Qwen 4 Max（工作）', mode: 'office', key: 'person-qwen4-max', eff: 5, extra: W300, rate: '0.47x' },
  { id: 'qwen-3.8-max', name: 'Qwen 3.8 Max（工作）', mode: 'office', key: 'person-qwen3-8-max', eff: 5, extra: W300, rate: '0.74x' },
  { id: 'qwen-3.8-flash', name: 'Qwen 3.8 Flash（工作）', mode: 'office', key: 'person-qwen3-8-flash', eff: 5, extra: W300, rate: '0.05x' },
  { id: 'mimo-v2.6-pro', name: 'MiMo V2.6 Pro（工作）', mode: 'office', key: 'person-mimo-v2-6-pro', eff: 5, extra: W300, rate: '0.07x' },
  { id: 'mimo-v2.6-flash', name: 'MiMo V2.6 Flash（工作）', mode: 'office', key: 'person-mimo-v2-6-flash', eff: 5, extra: W300, rate: '0.03x' },
  { id: 'doubao-draw', name: '豆包绘画（Seedream 5.5，工作）', mode: 'office', key: '9', eff: 8, extra: { total_window_size: '256000' }, rate: '按图计费', draw: true },
];

/**
 * 对外模型列表：豆包聊天（非专家，默认）、豆包专家、豆包绘画，以及第三方模型
 * （DeepSeek / GLM / Kimi / Qwen / MiMo）。动态刷新时若豆包返回了新的第三方模型，
 * 会自动合并到列表末尾；拿不到则回退到内置第三方列表。
 */
const PUBLIC_MODEL_IDS = [
  'doubao-chat', 'doubao-chat-expert', 'doubao-draw',
  'deepseek-v4.1-flash', 'deepseek-v4-pro',
  'glm-5.4', 'glm-5.3', 'glm-5.3-flash',
  'kimi-k3.1-pro', 'kimi-k3.1-pro-fast', 'kimi-k3',
  'qwen-4-max', 'qwen-3.8-max', 'qwen-3.8-flash',
  'mimo-v2.6-pro', 'mimo-v2.6-flash',
];
const LEGACY_TO_EXPERT = new Set(['doubao-work', 'doubao-2.1-lite', 'doubao-2.1-pro']);

let dynamicModels = null;
let dynamicAt = 0;

function listModels() {
  const out = [];
  for (const id of PUBLIC_MODEL_IDS) {
    const m = MODELS.find((x) => x.id === id);
    if (m) out.push({ id: m.id, name: m.name.replace('（工作）', '').replace('（Seedream 5.5，工作）', ''), rate: m.rate, supportsReasoning: m.mode === 'office' });
  }
  if (Array.isArray(dynamicModels)) {
    for (const m of dynamicModels) if (!out.some((x) => x.id === m.id)) out.push(m);
  }
  return out;
}

/** 从 launch 返回的 model_config_list 里解析第三方模型（尽力而为，结构不符则忽略）。 */
function parseDynamicModels(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.model_item_key || item.model_name || item.id || '').trim().toLowerCase();
    const name = String(item.name || item.display_name || item.model_name || '').trim();
    if (!id || !/deepseek|glm|kimi|qwen|mimo/.test(id)) continue;
    if (PUBLIC_MODEL_IDS.includes(id) || out.some((x) => x.id === id)) continue;
    out.push({ id, name: name || id, rate: String(item.rate || ''), supportsReasoning: true });
  }
  return out;
}

/** 从豆包动态刷新模型列表（默认 10 分钟缓存）；无可用凭据或接口未返回时保留内置列表。 */
async function refreshModels(acc, { force = false, ttl = 10 * 60 * 1000 } = {}) {
  if (!force && dynamicAt && Date.now() - dynamicAt < ttl) return listModels();
  if (!acc || !acc.cookie) return listModels();
  try {
    const r = await postJson(acc, '/alice/user/launch', {}, 15000);
    const d = (r.json && r.json.data) || {};
    const fc = d.feature_config || {};
    const moa = fc.moa_config || d.moa_config || {};
    const parsed = parseDynamicModels(moa.model_config_list || fc.model_config_list || []);
    if (parsed.length) dynamicModels = parsed;
  } catch { /* 保留已有列表 */ }
  dynamicAt = Date.now();
  return listModels();
}

const MODEL_ALIASES = {
  chat: 'doubao-chat', quick: 'doubao-chat', fast: 'doubao-chat', normal: 'doubao-chat', default: 'doubao-chat',
  expert: 'doubao-chat-expert', thinking: 'doubao-chat-expert', auto: 'doubao-chat-expert',
  work: 'doubao-chat-expert', doubao: 'doubao-chat-expert', 'doubao-work-auto': 'doubao-chat-expert',
  draw: 'doubao-draw', painting: 'doubao-draw', image: 'doubao-draw', 'doubao-image': 'doubao-draw', seedream: 'doubao-draw',
  deepseek: 'deepseek-v4.1-flash', glm: 'glm-5.4', kimi: 'kimi-k3.1-pro', qwen: 'qwen-4-max', mimo: 'mimo-v2.6-pro',
};

/**
 * 解析模型名：默认豆包聊天（非专家）；chat / expert 别名；第三方模型 id 原样使用；
 * 旧的工作模式与基础版豆包 id 转到专家模式；绘画相关转到内部绘画模型。
 */
function resolveModel(name) {
  const find = (id) => MODELS.find((x) => x.id === id);
  const raw = String(name || '').trim().toLowerCase();
  if (!raw) return find('doubao-chat');
  if (MODEL_ALIASES[raw]) return find(MODEL_ALIASES[raw]);
  if (PUBLIC_MODEL_IDS.includes(raw)) return find(raw);
  if (LEGACY_TO_EXPERT.has(raw)) return find('doubao-chat-expert');
  if (/专家|expert/.test(raw)) return find('doubao-chat-expert');
  if (/draw|paint|image|seedream/.test(raw)) return find('doubao-draw');
  const m = MODELS.find((x) => PUBLIC_MODEL_IDS.includes(x.id) && (raw.startsWith(x.id) || x.id.startsWith(raw) || raw.includes(x.id)));
  if (m) return m;
  const vendor = raw.split(/[-_\s]/)[0];
  const byVendor = MODELS.find((x) => PUBLIC_MODEL_IDS.includes(x.id) && x.id.startsWith(vendor) && vendor.length >= 3);
  if (byVendor) return byVendor;
  return find('doubao-chat');
}

// ── Cookie 工具 ───────────────────────────────────────────────

function parseCookieHeader(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx <= 0) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  });
  return out;
}

function cookieValue(header, name) {
  return parseCookieHeader(header)[name] || '';
}

function normalizeCookie(input) {
  let text = String(input == null ? '' : input).trim();
  if (!text) return '';
  if (/^cookie\s*:/i.test(text)) text = text.replace(/^cookie\s*:/i, '').trim();
  if (text.includes('=')) return text;
  return 'sessionid=' + text;
}

// ── 通用请求 ──────────────────────────────────────────────────

function baseQuery(acc) {
  return new URLSearchParams({
    version_code: '20800', language: 'zh', device_platform: 'web', doubao_device_platform: 'web',
    aid: '497858', os: '', real_aid: '497858', pkg_type: 'release_version',
    device_id: acc.deviceId, pc_version: PC_VERSION, doubao_pc_version: PC_VERSION,
    web_id: acc.webId, tea_uuid: acc.webId, region: 'CN', sys_region: 'CN', samantha_web: '1',
    web_platform: 'browser', 'use-olympus-account': '1', web_tab_id: crypto.randomUUID(),
    fp: acc.fp,
  }).toString();
}

function headers(acc, extra) {
  const cookies = parseCookieHeader(acc.cookie);
  return Object.assign(
    {
      Cookie: acc.cookie,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
      Origin: 'https://' + BASE,
      Referer: 'https://' + BASE + '/chat/',
      'Agw-Js-Conv': 'str',
      'x-tt-passport-csrf-token': cookies.passport_csrf_token || cookies.passport_csrf_token_default || '',
      'x-flow-trace': '04-' + crypto.randomBytes(16).toString('hex') + '-' + crypto.randomBytes(8).toString('hex') + '-01',
    },
    extra || {},
  );
}

function request(opts) {
  return new Promise((resolve, reject) => {
    const body = opts.body != null ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : null;
    const hdrs = Object.assign({}, opts.headers);
    if (body != null) hdrs['Content-Length'] = Buffer.byteLength(body);
    const req = https.request(
      { hostname: BASE, port: 443, path: opts.path, method: opts.method || 'GET', headers: hdrs, timeout: opts.timeoutMs || 60000 },
      (res) => {
        const chunks = [];
        res.on('data', (c) => {
          chunks.push(c);
          if (chunks.reduce((n, b) => n + b.length, 0) > 64 * 1024 * 1024) req.destroy(new Error('响应过大'));
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('上游超时')));
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

async function postJson(acc, path, body, timeoutMs) {
  const res = await request({ method: 'POST', path: path + '?' + baseQuery(acc), headers: headers(acc), body: body == null ? {} : body, timeoutMs: timeoutMs || 30000 });
  let json = null;
  try { json = JSON.parse(res.text); } catch { json = null; }
  return { status: res.status, text: res.text, json };
}

// ── 登录态 / 额度 ─────────────────────────────────────────────

async function getUserInfo(cookieHeader) {
  const res = await request({ path: '/passport/account/info/', headers: { Cookie: cookieHeader, 'User-Agent': USER_AGENT }, timeoutMs: 20000 });
  let json = null;
  try { json = JSON.parse(res.text); } catch { json = null; }
  const data = (json && json.data) || null;
  const uid = data && (data.user_id_str || data.user_id);
  if (!uid) {
    const brief = 'HTTP ' + res.status + ' ' + String(res.text || '').replace(/\s+/g, ' ').slice(0, 160);
    throw new Error('Cookie 无效或未登录（' + brief + '）');
  }
  return { userId: String(uid), screenName: String(data.screen_name || '') };
}

const num = (s) => Number(String(s == null ? '' : s).replace(/,/g, '')) || 0;

/** 额度明细：剩余总额、套餐/赠送分组（每项含已用/总量/到期时间）。 */
async function getQuota(acc) {
  const r = await postJson(acc, '/alice/commerce/sale/subscription/quota_balance/detail/', { product_line: 'membership' });
  const d = r.json && r.json.data;
  if (!d || !Array.isArray(d.groups)) {
    throw new Error('额度查询失败（HTTP ' + r.status + ' ' + String(r.text || '').slice(0, 120) + '）');
  }
  const groups = d.groups.map((g) => ({
    title: String(g.title || ''),
    remaining: num((d.summaries || []).find((s) => s.category === g.category)?.remaining_amount),
    items: (g.items || []).map((it) => ({
      name: String(it.display_name || ''),
      total: String(it.total_amount || ''),
      used: String(it.used_amount || ''),
      percent: Number(it.used_percent || 0),
      endTime: Number(it.end_time || 0),
    })),
  }));
  return { totalRemaining: num(d.total_remaining_amount), groups, raw: d };
}

// ── 对话请求体 ────────────────────────────────────────────────

const TASK_INPUT = '{"agents_md":{"files":[],"state":2},"schema_version":1,"localConnectors":[],"project_context":{}}';
const AGENT_TASK_PARAM = '{"runtime_type":1,"folder_name":"","device_name":"","workspace":"","local_app_id":"","local_device_id":""}';

/** 构造请求体。session 为续聊信息 {conversationId, sectionId, lastIndex}；为空表示新开对话。 */
function buildPayload(text, model, acc, session) {
  const now = Date.now();
  const mid = crypto.randomUUID();
  const cont = Boolean(session && session.conversationId);
  const isChat = model.mode === 'chat';
  const key = model.key;
  const eff = model.eff;
  const extra = model.extra || {};
  const agentTaskParam = { runtime_type: 1, folder_name: '', device_name: '', workspace: '', local_app_id: '', local_device_id: '' };

  const textBlock = { text: String(text || ''), icon_url: '', icon_url_dark: '', summary: '' };
  const initOption = cont ? undefined : (isChat ? { need_ack_conversation: true } : { project_id: '', need_ack_conversation: true });
  const initExt = cont ? undefined : (isChat
    ? { model_item_key: key, reasoning_effort: String(eff), mode_id: '1' }
    : { agent_task_param: AGENT_TASK_PARAM, model_item_key: key, reasoning_effort: String(eff), mode_id: '3' });
  const gtp = isChat ? { server_do_compare: true } : {
    action: 0, thread_local_message_id: [mid], project_id: '', runtime_type: 1,
    agent_task_param: agentTaskParam, server_do_compare: true, task_input_json: TASK_INPUT,
  };

  const p = {
    client_meta: {
      local_conversation_id: 'local_' + crypto.randomBytes(8).toString('hex'),
      conversation_id: cont ? session.conversationId : '',
      bot_id: BOT_ID,
      last_section_id: cont ? session.sectionId || '' : '',
      last_message_index: cont ? Number(session.lastIndex || 0) : null,
      local_permissions: [
        { permission_name: 'ACCESS_COARSE_LOCATION', status: 2 },
        { permission_name: 'ACCESS_FINE_LOCATION', status: 2 },
        { permission_name: 'ACCESS_BACKGROUND_LOCATION', status: 2 },
      ],
    },
    messages: [{
      local_message_id: mid,
      content_block: [{ block_type: 10000, content: { text_block: textBlock }, pc_event_block: '', block_id: crypto.randomUUID(), parent_id: '', meta_info: [], extra_info: {}, append_fields: [] }],
      message_status: 0,
    }],
    option: {
      send_message_scene: '', create_time_ms: now, collect_id: '', is_audio: false, answer_with_suggest: false,
      agent_mode: isChat ? 2 : 1, tts_switch: false, need_deep_think: isChat ? 0 : 10001, click_clear_context: false,
      from_suggest: false, is_regen: false, is_replace: false, is_from_click_option: false, is_from_click_softlink: false,
      disable_sse_cache: false, select_text_action: '', is_select_text: false, resend_for_regen: false, scene_type: 0,
      unique_key: crypto.randomUUID(), start_seq: 0,
      need_create_conversation: !cont,
      conversation_init_option: initOption,
      conversation_init_ext: initExt,
      regen_query_id: [], edit_query_id: [], regen_instruction: '', no_replace_for_regen: false, message_from: 0,
      shared_app_name: '', shared_app_id: '', sse_recv_event_options: { support_chunk_delta: true }, support_lazy_fetch_stream: true,
      is_ai_playground: false, is_old_user: true,
      queue_client_state: { queue_enabled: true, queue_is_empty: true, queue_submit_mode: 2 },
      recovery_option: { is_recovery: false, req_create_time_sec: Math.floor(now / 1000), append_sse_event_scene: 0 },
      message_storage_type: 0, related_deleted_message_ids: {}, connector_info_list: [],
      model_config: { model_item_key: key, model_extra_params: extra, reasoning_effort: eff },
      aggregate_params: {
        mention_skill_list: '[]', mention_plugin_list: '[]', mention_ext: '[{}]',
        conversation_mode: cont ? '' : (isChat ? '1' : '2'), mode_id: isChat ? '1' : '3', model_item_key: key,
        agent_mode: isChat ? '2' : '1', reasoning_effort: String(eff), provider_id: '',
      },
      general_task_param: gtp,
      conversation_mode: cont ? undefined : (isChat ? 1 : 2),
    },
    user_context: [],
    ext: {
      agent_mode: isChat ? '2' : '1', use_deep_think: isChat ? '0' : '10001', sub_conv_firstmet_type: cont ? undefined : '1',
      general_task_param: JSON.stringify(gtp),
      conversation_init_option: cont ? undefined : JSON.stringify(initOption),
      collection_id: '', is_finish: '1', commerce_credit_config_enable: '0',
    },
  };
  return JSON.parse(JSON.stringify(p));
}

const DRAW_PREFIX = '请调用图片生成能力（Seedream 5.5）根据下面的描述生成一张图片，不要用文字描述画面，生成后简要说明即可。图片描述：';

async function completion(acc, text, model, session) {
  const finalText = model.draw ? DRAW_PREFIX + String(text || '') : String(text || '');
  const body = buildPayload(finalText, model, acc, session);
  return request({
    method: 'POST',
    path: '/chat/completion?' + baseQuery(acc),
    headers: headers(acc, { Accept: 'text/event-stream' }),
    body,
    timeoutMs: model.draw ? 300000 : 240000,
  });
}

// ── SSE 解析 ──────────────────────────────────────────────────

function safeJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

/** 把任意结构里的文本安全取成字符串；取不到返回空串，绝不产生 "[object Object]"。 */
function textOf(v, depth) {
  const d = depth || 0;
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map((x) => textOf(x, d + 1)).join('');
  if (typeof v === 'object') {
    if (d > 6) return '';
    if (typeof v.text === 'string') return v.text;
    if (v.text_block && typeof v.text_block === 'object') return textOf(v.text_block.text, d + 1);
    if (v.text && typeof v.text === 'object') return textOf(v.text, d + 1);
    const keys = Object.keys(v);
    if (keys.length === 1 && typeof v[keys[0]] === 'string') return v[keys[0]];
    return '';
  }
  return '';
}

const IMG_URL_RE = /https?:\\?\/\\?\/[^\s"'\\]+?~tplv-[^\s"'\\]+/g;

function unescapeUrl(u) {
  return String(u).replace(/\\u002F/g, '/').replace(/\\\//g, '/');
}

/**
 * 解析豆包命名事件 SSE。
 * 返回 { chunks, fullContent, fullReasoning, images:[url], session:{conversationId,sectionId,lastIndex}, error }。
 */
function parseDoubaoSse(text) {
  const chunks = [];
  let fullContent = '';
  let fullReasoning = '';
  let textFallback = '';
  const images = [];
  let conversationId = '';
  let sectionId = '';
  let lastIndex = 0;
  let error = null;
  let inThinking = false;

  const push = (c, r) => {
    if (!c && !r) return;
    chunks.push({ content: c || '', reasoning: r || '' });
    fullContent += c || '';
    fullReasoning += r || '';
  };
  const emitText = (t) => {
    if (!t) return;
    if (inThinking) push('', t); else push(t, '');
  };
  const scanImages = (s) => {
    if (typeof s !== 'string' || s.length < 20) return;
    const m = s.match(IMG_URL_RE);
    if (m) m.forEach((u) => { const v = unescapeUrl(u); if (!images.includes(v)) images.push(v); });
  };
  const walkMeta = (x) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(walkMeta); return; }
    if (x.index_in_conv && Number(x.index_in_conv) > lastIndex) lastIndex = Number(x.index_in_conv);
    Object.keys(x).forEach((k) => { if (x[k] && typeof x[k] === 'object') walkMeta(x[k]); });
  };

  const handleObj = (eventName, obj) => {
    if (!obj || typeof obj !== 'object') return;
    walkMeta(obj);
    scanImages(JSON.stringify(obj));
    if (eventName === 'gateway-error') { error = '网关拒绝：code=' + (obj.code || '') + ' ' + (obj.message || ''); return; }
    if (eventName === 'SSE_ACK') {
      const ack = obj.ack_client_meta || {};
      const cid = String(ack.conversation_id || '').trim();
      if (cid && cid !== '0') conversationId = cid;
      if (ack.section_id) sectionId = String(ack.section_id);
      if (ack.conversation_info && ack.conversation_info.latest_index) lastIndex = Math.max(lastIndex, Number(ack.conversation_info.latest_index));
      return;
    }
    if (eventName === 'STREAM_ERROR' || obj.error_code) {
      const code = Number(obj.error_code || 0);
      if (code) error = '上游错误 ' + code + '：' + (obj.error_msg || obj.message || '');
      return;
    }
    if (obj.text != null && !obj.error_code && typeof obj.text !== 'object') { emitText(textOf(obj.text)); return; }
    if (obj.text && typeof obj.text === 'object') { emitText(textOf(obj.text)); return; }
    const blocks = [];
    (obj.patch_op || []).forEach((p) => {
      const pv = p.patch_value || {};
      (pv.content_block || []).forEach((b) => blocks.push(b));
      if (typeof pv.content === 'string') {
        const inner = safeJson(pv.content);
        if (inner && typeof inner === 'object') blocks.push({ block_type: 10000, content: { text_block: { text: textOf(inner) } } });
        else if (inner == null) emitText(pv.content);
      }
    });
    if (obj.content && Array.isArray(obj.content.content_block)) obj.content.content_block.forEach((b) => blocks.push(b));
    blocks.forEach((b) => {
      if (!b || typeof b !== 'object') return;
      const bt = Number(b.block_type || 0);
      const content = b.content || {};
      const flat = textOf(b).trim();
      if (flat && flat.length > 1) textFallback += flat;
      if (bt === 10040) {
        const t = textOf(content.thinking_block && content.thinking_block.text);
        if (t) { push('', t); inThinking = true; }
      } else if (bt === 10000) {
        const t = textOf(content.text_block && content.text_block.text);
        if (t) emitText(t);
      } else if (bt !== 0) {
        inThinking = false;
      }
    });
  };

  let eventName = '';
  let dataLines = [];
  const flush = () => {
    if (!dataLines.length) { eventName = ''; return; }
    const parsed = safeJson(dataLines.join('\n'));
    handleObj(eventName || 'message', parsed);
    if (parsed && typeof parsed === 'object' && parsed.obj && typeof parsed.obj === 'object' && !Array.isArray(parsed.obj)) handleObj(eventName || 'message', parsed.obj);
    eventName = '';
    dataLines = [];
  };
  String(text).split(/\r?\n/).forEach((line) => {
    if (!line) { flush(); return; }
    if (line.startsWith('event:')) { eventName = line.slice(6).trim(); return; }
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
  });
  flush();
  if (!fullContent && !fullReasoning && !error && textFallback) fullContent = textFallback;
  const session = conversationId ? { conversationId, sectionId, lastIndex } : null;
  return { chunks, fullContent, fullReasoning, images: pickImages(images), session, conversationId, error };
}

/** 从候选地址里挑成品图：同一张图优先 image_raw（无水印原图），其次是 cgen/downsize，丢掉技能图标。 */
function pickImages(urls) {
  const byKey = new Map();
  urls.forEach((u) => {
    if (!/rc_gen_image|image_raw|cgen|dwm3|downsize|image_ori/.test(u)) return;
    const m = u.match(/\/([0-9a-f]{20,})\.[a-z]+~/i);
    if (!m) return;
    const rank = /image_raw/.test(u) ? 0 : /image_ori(?!_raw)/.test(u) ? 1 : /cgen|downsize|cthumb|dwm3/.test(u) ? 2 : 3;
    const cur = byKey.get(m[1]);
    if (!cur || rank < cur.rank) byKey.set(m[1], { url: u, rank });
  });
  return [...byKey.values()].sort((x, y) => x.rank - y.rank).map((x) => x.url);
}

module.exports = {
  BASE, BOT_ID, MODELS, PC_VERSION,
  listModels, refreshModels, resolveModel,
  parseCookieHeader, cookieValue, normalizeCookie,
  request, postJson, baseQuery, headers,
  getUserInfo, getQuota,
  buildPayload, completion, parseDoubaoSse, pickImages, textOf,
};
