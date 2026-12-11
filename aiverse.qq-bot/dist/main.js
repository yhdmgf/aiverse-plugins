'use strict';

/**
 * QQ 机器人插件 runtime 入口。
 *
 * 把腾讯官方 QQ Bot 的私聊 / 群 @ 消息接进 AiVerse 会话：每个 QQ 对端一个独立会话，
 * 收到消息转给 agent，跑完把正文按长度切分回发。密钥存宿主 secrets，不落配置文件。
 */

const rpc = require('../lib/rpc');
const store = require('../lib/store');
const bridge = require('../lib/bridge');
const { QQBotClient } = require('../lib/qq');
const vision = require('../lib/vision');
const chat = require('../lib/chat');
const persona = require('../lib/persona');
const bind = require('../lib/bind');

const SECRET_KEY = 'qq-bot.appSecret';

let client = null;
let connecting = null;
let currentSecretHint = false;
/** 进行中的扫码绑定任务（本地密钥不离开插件进程）。 */
let bindSession = null;

async function readSecret() {
  try {
    const res = await rpc.hostCall('host.secrets.get', { key: SECRET_KEY });
    return (res && res.value) || '';
  } catch (e) {
    return '';
  }
}

async function buildClient() {
  const config = store.readConfig();
  const appSecret = await readSecret();
  const instance = new QQBotClient(Object.assign({}, config, { appSecret }));
  instance.onMessage = (event) => {
    // 每条消息都重新读配置：白名单等改动立即生效，不必重连也能拦住。
    const fresh = store.readConfig();
    onIncoming(event, instance, fresh).catch((error) => {
      store.log('消息处理异常：' + String((error && error.message) || error));
      try {
        instance.reply(event.peer, event.messageId, '处理这条消息时出错：' + String((error && error.message) || error));
      } catch (e) {
        /* 兜底回复失败不再抛 */
      }
    });
  };
  return { instance, config };
}


let overlayId = '';
let overlaySupported = true;
let lastOverlayText = '';

function overlayStatusText() {
  if (!client) return '未连接';
  const snap = client.snapshot();
  if (snap.status === 'online') return '在线 ' + (snap.bot ? snap.bot.username : '');
  if (snap.status === 'connecting') return '连接中';
  if (snap.status === 'reconnecting') return '重连中';
  return '未连接';
}

/** 悬浮窗只做状态显示与保活，创建失败（没授权）不影响主链路。 */
async function ensureOverlay() {
  if (!overlaySupported) return;
  if (overlayId) return;
  try {
    const created = await rpc.hostCall('host.overlay.create', { surface: 'status' });
    overlayId = (created && created.overlayId) || '';
    store.log('悬浮窗已创建：' + overlayId);
    void pushOverlay();
  } catch (e) {
    overlaySupported = false;
    store.log('悬浮窗创建失败（需要悬浮窗权限）：' + String((e && e.message) || e));
  }
}

async function pushOverlay() {
  if (!overlayId) return;
  const text = overlayStatusText();
  if (text === lastOverlayText) return;
  lastOverlayText = text;
  try {
    await rpc.hostCall('host.overlay.postMessage', {
      overlayId,
      payload: { text, online: text.indexOf('在线') === 0 },
    });
  } catch (e) {
    /* 悬浮窗关掉后不再重试，等下次连接再建 */
    overlayId = '';
  }
}

async function closeOverlay() {
  if (!overlayId) return;
  try {
    await rpc.hostCall('host.overlay.close', { overlayId });
  } catch (e) {
    /* 忽略 */
  }
  overlayId = '';
}

/** /model 的待选列表：peer → { items, expiresAt }。 */
const modelChoices = new Map();
const MODEL_CHOICE_TTL_MS = 5 * 60 * 1000;

async function collectModels() {
  const res = await rpc.hostCall('host.model.listProviders', {});
  const providers = (res && res.providers) || [];
  const items = [];
  for (const provider of providers) {
    if (provider.enabled === false) continue;
    let models = [];
    try {
      const listed = await rpc.hostCall('host.model.listModels', { providerId: provider.id });
      models = (listed && listed.models) || [];
    } catch (e) {
      models = [];
    }
    for (const model of models) {
      items.push({
        providerId: provider.id,
        providerName: provider.name || provider.id,
        model: model.id,
      });
    }
    if (models.length === 0) {
      const fallback = provider.selectedModel || provider.defaultModel;
      if (fallback) {
        items.push({ providerId: provider.id, providerName: provider.name || provider.id, model: fallback });
      }
    }
  }
  return items;
}

function rememberModelChoice(peer, items) {
  modelChoices.set(bridge.peerKey(peer), { items, expiresAt: Date.now() + MODEL_CHOICE_TTL_MS });
}

function takeModelChoice(peer) {
  const key = bridge.peerKey(peer);
  const record = modelChoices.get(key);
  if (!record) return null;
  if (record.expiresAt < Date.now()) {
    modelChoices.delete(key);
    return null;
  }
  return record;
}

async function currentModelLabel(peer) {
  const sessionId = bridge.currentSession(peer);
  if (!sessionId) return '';
  try {
    const res = await rpc.hostCall('host.chat.getSession', { sessionId });
    const model = res && res.session && res.session.model;
    const providerId = res && res.session && res.session.providerId;
    if (!model) return '';
    return providerId ? providerId + ' / ' + model : model;
  } catch (e) {
    return '';
  }
}

/** 识图用模型：优先当前会话绑定的模型，否则取第一个可用模型。 */
async function pickVisionModel(peer) {
  const sessionId = bridge.currentSession(peer);
  if (sessionId) {
    try {
      const res = await rpc.hostCall('host.chat.getSession', { sessionId });
      const s = res && res.session;
      if (s && s.providerId && s.model) return { providerId: s.providerId, model: s.model };
    } catch (e) {
      /* 落到默认模型 */
    }
  }
  const items = await collectModels();
  if (items.length) return { providerId: items[0].providerId, model: items[0].model };
  throw new Error('没有可用的视觉模型，先在应用里配置供应商和模型');
}

/** 每个对端最近一分钟的发消息时间，用来挡刷屏。 */
const chatRate = new Map();

function chatRateLimited(peer, config) {
  const key = bridge.peerKey(peer);
  const now = Date.now();
  const recent = (chatRate.get(key) || []).filter((t) => now - t < 60000);
  if (recent.length >= config.chatPerMinute) {
    chatRate.set(key, recent);
    return true;
  }
  recent.push(now);
  chatRate.set(key, recent);
  return false;
}

/** 陪聊路由：直连模型，不进会话、不带工具。 */
async function handleChat(peer, text, messageId, instance, config) {
  if (chatRateLimited(peer, config)) {
    try {
      await instance.reply(peer, messageId, '你发得太快了，歇口气再聊。');
    } catch (e) {
      /* 忽略 */
    }
    return;
  }
  let out = '';
  let sessionId = '';
  let replyId = '';
  try {
    if (config.chatEngine === 'model') {
      out = await chat.reply({ hostCall: rpc.hostCall, peer, text, config });
    } else {
      const res = await chat.replyInSession({ hostCall: rpc.hostCall, peer, text, config });
      out = res.text;
      sessionId = res.sessionId;
      replyId = res.replyId;
    }
  } catch (e) {
    const detail = String((e && e.message) || e);
    store.log('陪聊失败：' + detail);
    try {
      await instance.reply(peer, messageId, '这条没回上来：' + detail);
    } catch (err) {
      /* 忽略 */
    }
    return;
  }
  if (!out) {
    try {
      await instance.reply(peer, messageId, '（没憋出话来，再说一次？）');
    } catch (e) {
      /* 忽略 */
    }
    return;
  }
  const chunks = bridge.splitReply(out, config.maxReplyChars);
  if (sessionId) bridge.markPushed(sessionId, replyId, out);
  for (let i = 0; i < chunks.length; i += 1) {
    try {
      if (i === 0) await instance.reply(peer, messageId, chunks[i]);
      else await instance.push(peer, chunks[i]);
    } catch (e) {
      try {
        await instance.push(peer, chunks[i]);
      } catch (err) {
        store.log('陪聊回复下发失败：' + String((err && err.message) || err));
      }
    }
  }
}

/** QQ 内的控制命令，返回 true 表示已处理、不再进 agent。 */
async function handleCommand(text, peer, messageId, instance) {
  const name = text.slice(1).split(/\s+/)[0].toLowerCase();
  const say = async (body) => {
    try {
      await instance.reply(peer, messageId, body);
    } catch (e) {
      store.log('命令回复失败：' + String((e && e.message) || e));
    }
  };

  if (['help', '?', '帮助', '命令'].indexOf(name) >= 0) {
    await say([
      '可用命令：',
      '/persona 换人格，/persona custom 自定义口吻',
      '/chat on|off 开关陪聊',
      '/clear 清掉这边的聊天记忆',
      '/agent 任务内容（例：/agent 看下今天改了哪些文件）',
      '/new 开新对话（旧会话留在应用里）',
      '/stop 中断当前这轮并清空排队',
      '/status 看会话、状态与当前模型',
      '/model 列出模型，回数字切换',
      '/approve 放行待审批的工具，/deny 拒绝',
      '/help 看这份列表',
      '直接发文字就是聊天；发图片会先识图。',
    ].join('\n'));
    return true;
  }
  if (['persona', '人格', '口吻'].indexOf(name) >= 0) {
    const rest = text.slice(1).split(/\s+/).slice(1).join(' ').trim();
    const list = persona.listPersonas();
    const current = store.readConfig().persona;
    if (!rest) {
      const lines = ['换人格：/persona 编号', ''];
      list.forEach((item, index) => {
        lines.push((index + 1) + '. ' + item.label + (item.id === current ? '（当前）' : '') + ' — ' + item.desc);
      });
      lines.push('', '自定义：/persona custom 你想让我怎么说话');
      await say(lines.join('\n'));
      return true;
    }
    if (/^\d{1,2}$/.test(rest)) {
      const item = list[Number(rest) - 1];
      if (!item) {
        await say('没有第 ' + rest + ' 个，发 /persona 看列表。');
        return true;
      }
      store.writeConfig({ persona: item.id });
      await say('好，换成「' + item.label + '」了。');
      return true;
    }
    if (/^custom\b/i.test(rest)) {
      const custom = rest.replace(/^custom\s*/i, '').trim();
      if (!custom) {
        await say('用法：/persona custom 说话风格描述');
        return true;
      }
      store.writeConfig({ persona: 'custom', personaCustom: custom });
      await say('记下了，后面按这个口吻说。');
      return true;
    }
    store.writeConfig({ persona: 'custom', personaCustom: rest });
    await say('记下了，后面按这个口吻说。');
    return true;
  }
  if (['chat', '陪聊'].indexOf(name) >= 0) {
    const rest = text.slice(1).split(/\s+/)[1] || '';
    const next = /^(on|开|1)$/i.test(rest) ? true : (/^(off|关|0)$/i.test(rest) ? false : !store.readConfig().chatMode);
    store.writeConfig({ chatMode: next });
    await say(next
      ? '陪聊已开：直接发消息就是聊天，跑任务用 /agent。'
      : '陪聊已关：消息会进 Agent 会话执行任务。');
    return true;
  }
  if (['clear', '清空', '忘记'].indexOf(name) >= 0) {
    chat.clear(peer);
    // 会话引擎下记忆在宿主会话里，清掉绑定让下一条开新会话，旧会话仍留在应用里可查。
    const old = store.readConfig().chatEngine === 'model' ? '' : bridge.resetPeer(peer);
    await say(old
      ? '记忆清掉了，下一条开新会话；旧会话还留在应用里。'
      : '这边的聊天记忆清掉了，从头开始。');
    return true;
  }
  if (['new', 'reset', '新对话', '重开'].indexOf(name) >= 0) {
    bridge.cancelPeer(peer);
    const old = bridge.resetPeer(peer);
    await say(old
      ? '已开新对话，旧会话 ' + old.slice(0, 8) + ' 还留在应用里。'
      : '当前还没有绑定会话，下一条消息会新建一个。');
    return true;
  }
  if (['stop', 'cancel', '中断', '停止'].indexOf(name) >= 0) {
    const dropped = bridge.cancelPeer(peer);
    const sessionId = bridge.currentSession(peer);
    if (!sessionId) {
      await say('还没有会话。');
      return true;
    }
    try {
      await rpc.hostCall('host.chat.stop', { sessionId });
      await say('已中断当前回复。' + (dropped > 1 ? '排队中的另外 ' + (dropped - 1) + ' 条也取消了。' : ''));
    } catch (e) {
      await say('中断失败：' + String((e && e.message) || e));
    }
    return true;
  }
  if (['approve', 'allow', '同意', '放行', 'deny', 'reject', '拒绝'].indexOf(name) >= 0) {
    const allow = ['approve', 'allow', '同意', '放行'].indexOf(name) >= 0;
    const sessionId = bridge.currentSession(peer);
    if (!sessionId) {
      await say('还没有会话。');
      return true;
    }
    let approvals;
    try {
      approvals = await rpc.hostCall('host.chat.listApprovals', { sessionId });
    } catch (e) {
      await say('读取审批失败：' + String((e && e.message) || e));
      return true;
    }
    const tool = approvals && approvals.tool;
    if (!tool) {
      await say('当前没有待审批的工具调用。');
      return true;
    }
    try {
      await rpc.hostCall('host.chat.resolveToolApproval', {
        sessionId,
        requestId: tool.id,
        choice: allow ? 'once' : 'reject',
      });
      await say((allow ? '已放行：' : '已拒绝：') + (tool.toolName || '工具'));
    } catch (e) {
      await say('审批失败：' + String((e && e.message) || e));
    }
    return true;
  }
  if (['status', '状态'].indexOf(name) >= 0) {
    const sessionId = bridge.currentSession(peer);
    if (!sessionId) {
      await say('未绑定会话，发一条消息就会新建。');
      return true;
    }
    let detail = '会话 ' + sessionId.slice(0, 8);
    try {
      const info = await rpc.hostCall('host.chat.getRunState', { sessionId });
      detail += '，状态 ' + ((info && info.run && info.run.status) || '未知');
    } catch (e) {
      detail += '（读取状态失败）';
    }
    const modelLabel = await currentModelLabel(peer);
    if (modelLabel) detail += '，模型 ' + modelLabel;
    await say(detail);
    return true;
  }
  if (['model', 'models', '模型'].indexOf(name) >= 0) {
    const items = await collectModels();
    if (!items.length) {
      await say('没有可用的模型，先在应用里配置供应商和模型。');
      return true;
    }
    const current = await currentModelLabel(peer);
    rememberModelChoice(peer, items);
    const lines = items.slice(0, 30).map((item, index) =>
      (index + 1) + '. ' + item.providerName + ' / ' + item.model);
    await say((current ? '当前：' + current + '\n' : '') +
      '回复数字切换模型（5 分钟内有效）：\n' + lines.join('\n'));
    return true;
  }
  if (['help', '帮助', '?'].indexOf(name) >= 0) {
    await say('/new 新对话　/model 切换模型　/stop 中断　/approve 放行　/deny 拒绝　/status 状态　/help 帮助');
    return true;
  }
  return false;
}

/** 路线 A：收到图片走模型句柄识图，结果直接回 QQ，不进会话上下文。 */
async function handleVision(event, instance, config) {
  const { peer, text, messageId, images } = event;
  store.log('收到图片 ' + images.length + ' 张：' + bridge.peerKey(peer));
  let model;
  try {
    model = await pickVisionModel(peer);
  } catch (e) {
    await instance.reply(peer, messageId, String((e && e.message) || e));
    return;
  }
  let localImages;
  try {
    localImages = await vision.downloadImages(images, messageId);
  } catch (e) {
    await instance.reply(peer, messageId, '图片下载失败：' + String((e && e.message) || e));
    return;
  }
  let result;
  try {
    result = await vision.describeImages({
      hostCall: rpc.hostCall,
      providerId: model.providerId,
      model: model.model,
      text,
      localImages,
    });
  } catch (e) {
    await instance.reply(peer, messageId, '识图失败：' + String((e && e.message) || e));
    return;
  }
  if (result.text) {
    for (const chunk of bridge.splitReply(result.text, config.maxReplyChars)) {
      try {
        await instance.reply(peer, messageId, chunk);
      } catch (e) {
        store.log('识图回复下发失败：' + String((e && e.message) || e));
      }
    }
  }
  for (const img of (result.images || [])) {
    if (!img || !img.base64) continue;
    try {
      const fileInfo = await instance.uploadMedia(peer, { fileType: 1, fileData: img.base64 });
      await instance.replyImage(peer, messageId, fileInfo);
    } catch (e) {
      store.log('识图产出图片回发失败：' + String((e && e.message) || e));
    }
  }
}

async function onIncoming(event, instance, config) {
  const { peer, text, messageId, images } = event;
  if (!config.enabled) {
    store.log('插件已停用，忽略来自 ' + bridge.peerKey(peer) + ' 的消息');
    return;
  }
  const whitelisted = bridge.isAllowed(peer, config);
  // 陪聊模式默认放开私聊：不动用工具，聊错了最多浪费一点 token，门槛低才有人用。
  const chatOpen = config.chatMode && config.allowAllC2C && peer.kind !== 'group';
  if (!whitelisted && !chatOpen) {
    store.log('非白名单来源，忽略：' + bridge.peerKey(peer) + (peer.memberId ? '（成员 ' + peer.memberId + '）' : ''));
    try {
      await instance.reply(peer, messageId, peer.kind === 'group'
        ? '这个群或这个群成员不在白名单里，先让主人在插件设置里加上。'
        : '这个 QQ 号不在白名单里，先让主人在插件设置里加上。');
    } catch (e) {
      /* 提示失败不影响后续 */
    }
    return;
  }
  // 群内回复策略：at 模式只响应 @ 机器人的事件；auto 模式普通群消息也处理。
  if (peer.kind === 'group' && config.groupReplyMode !== 'auto' && event.eventType !== 'GROUP_AT_MESSAGE_CREATE') {
    store.log('群模式为仅 @，忽略普通群消息：' + bridge.peerKey(peer));
    return;
  }
  const command = text.trim();
  if (command.startsWith('/')) {
    const handled = await handleCommand(command, peer, messageId, instance);
    if (handled) return;
  }
  if (images && images.length) {
    if (!whitelisted) {
      try {
        await instance.reply(peer, messageId, '发图要先进白名单：让主人在插件设置里加上你的 openid。');
      } catch (e) {
        /* 忽略 */
      }
      return;
    }
    await handleVision(event, instance, config);
    return;
  }
  // 陪聊模式：默认聊天，需要跑任务时用 /agent 或 /task 前缀。
  const body = text.trim();
  if (whitelisted && /^\/(agent|task|干活|任务)\b/i.test(body)) {
    const task = body.replace(/^\/[^\s]+\s*/, '').trim();
    if (!task) {
      try {
        await instance.reply(peer, messageId, '用法：/agent 要干什么，例如 /agent 看下今天改了哪些文件');
      } catch (e) {
        /* 忽略 */
      }
      return;
    }
    const taskResult = await bridge.handleMessage(peer, task, messageId, config, {
      notice: async (body) => {
        try {
          await instance.reply(peer, messageId, body);
        } catch (e) {
          /* 忽略 */
        }
      },
    });
    if (taskResult && taskResult.ok) {
      for (const chunk of bridge.splitReply(taskResult.text, config.maxReplyChars)) {
        try {
          await instance.reply(peer, messageId, chunk);
        } catch (e) {
          store.log('任务回复下发失败：' + String((e && e.message) || e));
        }
      }
      bridge.markPushed(taskResult.sessionId, taskResult.replyId, taskResult.text);
    } else if (taskResult && taskResult.empty) {
      try {
        await instance.reply(peer, messageId, '这一轮没产出内容，可以再试一次。');
      } catch (e) {
        /* 忽略 */
      }
    }
    return;
  }
  if (config.chatMode && !whitelisted) {
    // 非白名单只允许聊天，不允许驱动工具。
    await handleChat(peer, body, messageId, instance, config);
    return;
  }
  const picked = text.trim();
  if (/^\d{1,2}$/.test(picked)) {
    const choice = takeModelChoice(peer);
    if (choice) {
      const index = Number(picked) - 1;
      const item = choice.items[index];
      if (!item) {
        await instance.reply(peer, messageId, '没有第 ' + picked + ' 项，发 /model 重新看列表。');
        return;
      }
      if (config.chatMode) {
        store.writeConfig({ chatProviderId: item.providerId, chatModel: item.model });
        modelChoices.delete(bridge.peerKey(peer));
        await instance.reply(peer, messageId, '陪聊已切到 ' + item.providerName + ' / ' + item.model);
        return;
      }
      const sessionId = bridge.currentSession(peer);
      if (!sessionId) {
        await instance.reply(peer, messageId, '先发一条消息建会话，再切模型。');
        return;
      }
      try {
        await rpc.hostCall('host.chat.setModel', {
          sessionId,
          providerId: item.providerId,
          model: item.model,
        });
        modelChoices.delete(bridge.peerKey(peer));
        await instance.reply(peer, messageId, '已切到 ' + item.providerName + ' / ' + item.model);
      } catch (e) {
        const message = String((e && e.message) || e);
        if (/METHOD_UNKNOWN|host\.chat\.setModel/.test(message)) {
          await instance.reply(peer, messageId, '当前应用版本不支持插件切模型，请更新到支持 host.chat.setModel 的版本。');
        } else {
          await instance.reply(peer, messageId, '切换失败：' + message);
        }
      }
      return;
    }
  }
  store.log('收到 ' + bridge.peerKey(peer) + '：' + text.slice(0, 60));
  if (config.chatMode) {
    // 默认陪聊；要跑任务用 /agent。白名单用户也走这条，避免每句都起一轮 agent。
    await handleChat(peer, picked, messageId, instance, config);
    return;
  }
  const pending = bridge.handleMessage(peer, text, messageId, config, {
    notice: async (body) => {
      try {
        await instance.push(peer, body);
      } catch (e) {
        store.log('提醒发送失败：' + String((e && e.message) || e));
      }
    },
  });
  const result = await Promise.race([
    pending,
    new Promise((resolve) => setTimeout(
      () => resolve({ ok: false, empty: true, timeout: true }),
      Math.max(30000, Number(config.runTimeoutMs) || 180000) + 60000
    )),
  ]);
  if (!result.ok) {
    if (result.queueFull) {
      try {
        await instance.reply(peer, messageId,
          '这条没排上：前面还有 ' + (result.pending || 3) + ' 条在处理。等它们跑完再发，或发 /stop 清空队列。');
      } catch (e) {
        /* 忽略 */
      }
      return;
    }
    if (result.timeout) {
      // 宿主仍在跑：先回执，跑完后主动补发。否则会出现“应用里已经出回复、QQ 永远收不到”。
      try {
        await instance.reply(peer, messageId, '这条还在跑，跑完我把结果发过来；要停就发 /stop。');
      } catch (e) {
        /* 被动回复窗口可能已过，忽略 */
      }
      pending
        .then(async (later) => {
          if (!later || !later.ok || !later.text) return;
          for (const chunk of bridge.splitReply(later.text, config.maxReplyChars)) {
            try {
              await instance.push(peer, chunk);
            } catch (e) {
              store.log('超时后补发失败：' + String((e && e.message) || e));
            }
          }
          bridge.markPushed(later.sessionId, later.replyId, later.text);
        })
        .catch((e) => store.log('超时后补发任务异常：' + String((e && e.message) || e)));
      return;
    }
    try {
      await instance.reply(
        peer,
        messageId,
        result.empty
          ? '这一轮没有产出内容（可能被中断、工具被拒绝或模型报错）。可以重发一次，或发 /new 开新对话。'
          : '这条还在处理，等它跑完再发新的。'
      );
    } catch (e) {
      /* 忽略 */
    }
    return;
  }
  for (const chunk of bridge.splitReply(result.text, config.maxReplyChars)) {
    try {
      await instance.reply(peer, messageId, chunk);
    } catch (e) {
      const detail = String((e && e.message) || e);
      // 被动回复窗口（腾讯限制：同一条消息 5 分钟内、最多回 5 条）过了，退回主动消息。
      // 主动消息也失败时只记日志：不能让第一段失败把后面几段一起吞掉。
      store.log(/msg_id|message_id|过期|超时|无效/i.test(detail)
        ? '被动回复失败，改用主动消息：' + detail
        : '回复下发失败，改用主动消息：' + detail);
      try {
        await instance.push(peer, chunk);
      } catch (pushError) {
        store.log('主动消息也失败：' + String((pushError && pushError.message) || pushError));
      }
    }
  }
  bridge.markPushed(result.sessionId, result.replyId, result.text);
}

async function reconnectIfReady() {
  userDisconnected = false;
  clearAutoStart();
  const next = store.readConfig();
  const nextSecret = await readSecret();
  if (next.enabled && next.appId && nextSecret) {
    try {
      const instance = await ensureClient();
      await instance.start();
      void ensureOverlay();
      store.log('已重新连接 QQ 网关');
    } catch (error) {
      store.log('重新连接失败：' + String((error && error.message) || error));
    }
  } else {
    await closeOverlay();
  }
}

async function ensureClient() {
  if (client) return client;
  if (connecting) return connecting;
  connecting = (async () => {
    const built = await buildClient();
    client = built.instance;
    return client;
  })();
  try {
    return await connecting;
  } finally {
    connecting = null;
  }
}

function statusPayload() {
  const config = store.readConfig();
  return {
    ok: true,
    enabled: config.enabled,
    appId: config.appId,
    sandbox: Boolean(config.sandbox),
    hasSecret: Boolean(currentSecretHint),
    allowAll: config.allowAll,
    allowUsers: config.allowUsers,
    allowGroups: config.allowGroups,
    allowGroupMembers: config.allowGroupMembers,
    groupReplyMode: config.groupReplyMode,
    autoApproveTools: config.autoApproveTools,
    maxReplyChars: config.maxReplyChars,
    runTimeoutMs: config.runTimeoutMs,
    runtime: client ? client.snapshot() : { status: 'idle' },
    dataDir: store.DATA_DIR,
  };
}


/** 用户手动点过“断开”后不再自启动，直到手动连接或改配置。 */
let userDisconnected = false;
let autoStartTimer = null;
let autoStartFailures = 0;

function clearAutoStart() {
  if (autoStartTimer) clearTimeout(autoStartTimer);
  autoStartTimer = null;
}

function scheduleAutoStart(delayMs) {
  clearAutoStart();
  autoStartTimer = setTimeout(() => {
    void autoStart('retry');
  }, delayMs);
  if (autoStartTimer.unref) autoStartTimer.unref();
}

/**
 * 自启动：插件一加载就把连接拉起来，不等用户点“连接”。
 * 宿主刚启动时网络、secrets、RPC 都可能还没就绪，失败就退避重试，直到连上或用户关掉插件。
 */
async function autoStart(reason) {
  clearAutoStart();
  if (userDisconnected) {
    store.log('用户已手动断开，跳过自启动');
    return;
  }
  const config = store.readConfig();
  if (!config.enabled) {
    store.log('插件已停用，跳过自启动');
    return;
  }
  const secret = await readSecret();
  currentSecretHint = Boolean(secret);
  if (!config.appId || !secret) {
    store.log('缺少 AppID 或 AppSecret，等待在配置页填写');
    return;
  }
  if (client && client.status === 'online') return;
  try {
    const instance = await ensureClient();
    await instance.start();
    autoStartFailures = 0;
    store.log('已自动连接 QQ 网关（' + reason + '）');
    void ensureOverlay();
  } catch (error) {
    autoStartFailures += 1;
    const delay = Math.min(60000, 5000 * Math.pow(2, Math.min(4, autoStartFailures - 1)));
    store.log('自动连接失败（第 ' + autoStartFailures + ' 次）：' +
      String((error && error.message) || error) + '，' + Math.round(delay / 1000) + ' 秒后重试');
    if (store.readConfig().enabled && !userDisconnected) scheduleAutoStart(delay);
  }
}

async function boot() {
  await autoStart('boot');
}


/** 已提示过的审批 requestId，避免同一笔审批反复刷屏。 */
const notifiedApprovals = new Map();

function onlineClient() {
  return client && client.status === 'online' ? client : null;
}

async function pushChunks(instance, peer, text, config, tag) {
  for (const chunk of bridge.splitReply(text, config.maxReplyChars)) {
    try {
      await instance.push(peer, chunk);
    } catch (e) {
      store.log(tag + '失败：' + String((e && e.message) || e));
    }
  }
}

/**
 * 一轮跑完后的兜底回传。
 *
 * 正常链路是「收消息 → 等 run → 回发」，但被动回复窗口只有 5 分钟、进程被回收或
 * 宿主重启时那条 promise 会丢，QQ 那头就永远收不到结果。这里以本轮最后一条助手消息为准，
 * 用消息 id / 正文去重，已经把结果发过的不再重复发。
 */
async function pushFinishedRun(payload) {
  try {
    if (!payload || payload.scope !== 'main' || !payload.sessionId) return;
    const config = store.readConfig();
    if (!config.enabled || !config.fallbackPush) return;
    const peer = bridge.peerForSession(payload.sessionId);
    if (!peer || !bridge.isAllowed(peer, config)) return;
    const instance = onlineClient();
    if (!instance) return;
    // 消息落库一般比事件晚一拍，等一下再读，避免读到上一轮。
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const reply = await bridge.readLastReply(payload.sessionId, Date.now() - 30 * 60 * 1000);
    if (!reply || !reply.text) return;
    if (reply.id && reply.id === bridge.lastPushedId(payload.sessionId)) return;
    if (reply.text === bridge.lastPushedText(payload.sessionId)) return;
    if (payload.status && payload.status !== 'success') {
      const label = payload.status === 'cancelled' ? '这轮被中断了' : '这轮跑失败了';
      const bang = payload.errorCode ? '（' + payload.errorCode + '）' : '';
      await pushChunks(instance, peer, label + bang + '\n' + reply.text, config, '失败回传');
    } else {
      await pushChunks(instance, peer, reply.text, config, '兜底回传');
    }
    bridge.markPushed(payload.sessionId, reply.id, reply.text);
    store.log('兜底回传成功：' + bridge.peerKey(peer) + ' ' + payload.status);
  } catch (e) {
    store.log('兜底回传异常：' + String((e && e.message) || e));
  }
}

/**
 * 工具审批进入待处理时提醒 QQ 那头。
 *
 * 只做提醒，不替用户做决定：真正的放行仍在应用里点，或在 QQ 里发 /approve、/deny。
 */
async function notifyApproval(payload) {
  try {
    if (!payload || !payload.sessionId) return;
    const config = store.readConfig();
    if (!config.enabled || !config.approvalNotify) return;
    const peer = bridge.peerForSession(payload.sessionId);
    if (!peer || !bridge.isAllowed(peer, config)) return;
    const key = String(payload.callId || '') || payload.sessionId + ':' + String(payload.toolName || '');
    if (notifiedApprovals.has(key)) return;
    notifiedApprovals.set(key, Date.now());
    if (notifiedApprovals.size > 200) {
      const oldest = notifiedApprovals.keys().next();
      if (!oldest.done) notifiedApprovals.delete(oldest.value);
    }
    const instance = onlineClient();
    if (!instance) return;
    const toolName = String(payload.toolName || '工具');
    await pushChunks(
      instance,
      peer,
      '等你审批：' + toolName + '\n回复 /approve 放行，/deny 拒绝。',
      config,
      '审批提醒'
    );
    store.log('已提醒 QQ 审批：' + toolName + ' ' + bridge.peerKey(peer));
  } catch (e) {
    store.log('审批提醒异常：' + String((e && e.message) || e));
  }
}

const handlers = {
  'hooks.runFinished': async (payload) => {
    // 不阻塞宿主：回传在后台跑，钩子立即返回。
    void pushFinishedRun(payload);
    return { ok: true };
  },

  'hooks.reviewPermission': async (payload) => {
    // 只做提醒，不替用户决定：始终 pass，应用里的确认弹窗照常出现。
    void notifyApproval(payload);
    return { decision: 'pass' };
  },

  'hooks.boot': async () => {
    // 宿主启动完成后稍等一会再连，避开启动阶段的资源竞争。
    setTimeout(() => {
      void boot();
    }, 2500);
    return { ok: true };
  },

  'ui.status': async () => {
    const secret = await readSecret();
    currentSecretHint = Boolean(secret);
    return statusPayload();
  },

  'ui.config.save': async (args) => {
    const patch = {};
    if (args.enabled !== undefined) patch.enabled = Boolean(args.enabled);
    if (args.appId !== undefined) patch.appId = String(args.appId || '').trim();
    if (args.sandbox !== undefined) patch.sandbox = Boolean(args.sandbox);
    if (args.allowAll !== undefined) patch.allowAll = Boolean(args.allowAll);
    if (args.allowUsers !== undefined) patch.allowUsers = store.normalizeList(args.allowUsers);
    if (args.allowGroups !== undefined) patch.allowGroups = store.normalizeList(args.allowGroups);
    if (args.allowGroupMembers !== undefined) patch.allowGroupMembers = store.normalizeList(args.allowGroupMembers);
    if (args.groupReplyMode !== undefined) patch.groupReplyMode = args.groupReplyMode;
    if (args.autoApproveTools !== undefined) patch.autoApproveTools = Boolean(args.autoApproveTools);
    if (args.fallbackPush !== undefined) patch.fallbackPush = Boolean(args.fallbackPush);
    if (args.approvalNotify !== undefined) patch.approvalNotify = Boolean(args.approvalNotify);
    if (args.chatMode !== undefined) patch.chatMode = Boolean(args.chatMode);
    if (args.chatEngine !== undefined) patch.chatEngine = args.chatEngine === 'model' ? 'model' : 'session';
    if (args.allowAllC2C !== undefined) patch.allowAllC2C = Boolean(args.allowAllC2C);
    if (args.persona !== undefined) patch.persona = String(args.persona || 'dafeiyu');
    if (args.personaCustom !== undefined) patch.personaCustom = String(args.personaCustom || '');
    if (args.chatTurns !== undefined) patch.chatTurns = Number(args.chatTurns);
    if (args.chatPerMinute !== undefined) patch.chatPerMinute = Number(args.chatPerMinute);
    if (args.maxReplyChars !== undefined) patch.maxReplyChars = Number(args.maxReplyChars);
    if (args.runTimeoutMs !== undefined) patch.runTimeoutMs = Number(args.runTimeoutMs);
    store.writeConfig(patch);
    if (typeof args.appSecret === 'string' && args.appSecret.trim()) {
      await rpc.hostCall('host.secrets.set', { key: SECRET_KEY, value: args.appSecret.trim() });
      currentSecretHint = true;
    }
    if (args.clearSecret) {
      await rpc.hostCall('host.secrets.delete', { key: SECRET_KEY });
      currentSecretHint = false;
    }
    // 配置变了就重建客户端，避免旧 AppID 继续用旧 token。
    if (client) {
      await client.stop();
      client = null;
    }
    // 保存后立刻重连：否则改完白名单连接已经断了，QQ 发消息不会有任何反应。
    await reconnectIfReady();
    return statusPayload();
  },

  'ui.connect': async () => {
    userDisconnected = false;
    clearAutoStart();
    try {
      const instance = await ensureClient();
      const snap = await instance.start();
      autoStartFailures = 0;
      void ensureOverlay();
      return { ok: true, runtime: snap };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  },

  'ui.disconnect': async () => {
    userDisconnected = true;
    clearAutoStart();
    if (client) await client.stop();
    await closeOverlay();
    return { ok: true, runtime: client ? client.snapshot() : { status: 'idle' } };
  },

  'ui.logs': async (args) => ({ ok: true, logs: store.recentLogs(args && args.limit) }),

  'ui.test': async () => {
    const config = store.readConfig();
    const secret = await readSecret();
    if (!config.appId || !secret) return { ok: false, error: 'AppID 或 AppSecret 为空' };
    try {
      const instance = await ensureClient();
      await instance.accessToken(true);
      return { ok: true, message: 'access_token 获取成功，AppID 有效' };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  },

  'ui.bind.start': async () => {
    try {
      const task = await bind.createBindTask('aiverse');
      bindSession = task;
      return { ok: true, url: task.url, taskId: task.taskId };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  },

  'ui.bind.poll': async () => {
    if (!bindSession) return { ok: false, error: '没有进行中的绑定任务' };
    let result;
    try {
      result = await bind.pollBindResult(bindSession.taskId);
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
    if (result.status === bind.BindStatus.PENDING || result.status === bind.BindStatus.NONE) {
      return { pending: true };
    }
    if (result.status === bind.BindStatus.EXPIRED) {
      bindSession = null;
      return { expired: true };
    }
    if (result.status !== bind.BindStatus.COMPLETED) return { pending: true };
    let appSecret;
    try {
      appSecret = bind.decryptSecret(result.encryptSecret, bindSession.key);
    } catch (error) {
      return { ok: false, error: '解密凭据失败：' + String((error && error.message) || error) };
    }
    if (!result.appId || !appSecret) return { ok: false, error: '绑定结果缺少凭据' };
    await rpc.hostCall('host.secrets.set', { key: SECRET_KEY, value: appSecret });
    store.writeConfig({ appId: result.appId });
    currentSecretHint = true;
    if (client) {
      await client.stop();
      client = null;
    }
    bindSession = null;
    // 绑定完成后自动重连，否则要手动点一次“连接”。
    await reconnectIfReady();
    return { ok: true, appId: result.appId };
  },

  'tools.status': async () => statusPayload(),

  'tools.send': async (args) => {
    const kind = args && args.kind === 'group' ? 'group' : 'c2c';
    const peerId = String((args && args.peerId) || '').trim();
    const text = String((args && args.text) || '').trim();
    if (!peerId || !text) return { ok: false, error: 'peerId 与 text 必填' };
    const config = store.readConfig();
    const peer = { kind, id: peerId };
    if (!bridge.isAllowed(peer, config)) {
      return { ok: false, error: '目标不在白名单内，拒绝主动推送' };
    }
    const instance = await ensureClient();
    if (!instance || instance.status !== 'online') return { ok: false, error: '尚未连接 QQ 网关' };
    const chunks = bridge.splitReply(text, config.maxReplyChars);
    for (const chunk of chunks) {
      await instance.push({ kind, id: peerId }, chunk);
    }
    return { ok: true, chunks: chunks.length };
  },
};

rpc.registerAll(handlers);
rpc.start();

process.on('uncaughtException', (error) => {
  store.log('uncaughtException: ' + String((error && error.stack) || error));
});
process.on('unhandledRejection', (error) => {
  store.log('unhandledRejection: ' + String((error && error.stack) || error));
});
process.on('SIGTERM', async () => {
  if (client) await client.stop();
  process.exit(0);
});

// 定时同步悬浮窗状态（内容没变不会重复发）。
setInterval(() => {
  if (overlayId) void pushOverlay();
}, 30000).unref();

// stdin 由 rpc.start() 保持监听，进程常驻。
