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

const SECRET_KEY = 'qq-bot.appSecret';

let client = null;
let connecting = null;
let currentSecretHint = false;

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
    void onIncoming(event, instance, config);
  };
  return { instance, config };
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

  if (['new', 'reset', '新对话', '重开'].indexOf(name) >= 0) {
    const old = bridge.resetPeer(peer);
    await say(old
      ? '已开新对话，旧会话 ' + old.slice(0, 8) + ' 还留在应用里。'
      : '当前还没有绑定会话，下一条消息会新建一个。');
    return true;
  }
  if (['stop', 'cancel', '中断', '停止'].indexOf(name) >= 0) {
    const sessionId = bridge.currentSession(peer);
    if (!sessionId) {
      await say('还没有会话。');
      return true;
    }
    try {
      await rpc.hostCall('host.chat.stop', { sessionId });
      await say('已中断当前回复。');
    } catch (e) {
      await say('中断失败：' + String((e && e.message) || e));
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
    await say(detail);
    return true;
  }
  if (['help', '帮助', '?'].indexOf(name) >= 0) {
    await say('/new 新对话　/stop 中断　/status 状态　/help 帮助');
    return true;
  }
  return false;
}

async function onIncoming(event, instance, config) {
  const { peer, text, messageId } = event;
  if (!config.enabled) {
    store.log('插件已停用，忽略来自 ' + bridge.peerKey(peer) + ' 的消息');
    return;
  }
  if (!bridge.isAllowed(peer, config)) {
    store.log('非白名单来源，忽略：' + bridge.peerKey(peer));
    try {
      await instance.reply(peer, messageId, '这个 QQ 号不在白名单里，先让主人在插件设置里加上。');
    } catch (e) {
      /* 提示失败不影响后续 */
    }
    return;
  }
  const command = text.trim();
  if (command.startsWith('/')) {
    const handled = await handleCommand(command, peer, messageId, instance);
    if (handled) return;
  }
  store.log('收到 ' + bridge.peerKey(peer) + '：' + text.slice(0, 60));
  const result = await bridge.handleMessage(peer, text, messageId, config);
  if (!result.ok) {
    try {
      await instance.reply(peer, messageId, '这条还在处理，等它跑完再发新的。');
    } catch (e) {
      /* 忽略 */
    }
    return;
  }
  for (const chunk of bridge.splitReply(result.text, config.maxReplyChars)) {
    await instance.reply(peer, messageId, chunk);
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
    groupReplyMode: config.groupReplyMode,
    autoApproveTools: config.autoApproveTools,
    maxReplyChars: config.maxReplyChars,
    runTimeoutMs: config.runTimeoutMs,
    runtime: client ? client.snapshot() : { status: 'idle' },
    dataDir: store.DATA_DIR,
  };
}


async function boot() {
  const config = store.readConfig();
  if (!config.enabled) {
    store.log('插件已停用，跳过自动连接');
    return;
  }
  const secret = await readSecret();
  currentSecretHint = Boolean(secret);
  if (!config.appId || !secret) {
    store.log('缺少 AppID 或 AppSecret，等待在配置页填写');
    return;
  }
  try {
    const instance = await ensureClient();
    await instance.start();
    store.log('已连接 QQ 网关');
  } catch (error) {
    store.log('自动连接失败：' + String((error && error.message) || error));
  }
}

const handlers = {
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
    if (args.groupReplyMode !== undefined) patch.groupReplyMode = args.groupReplyMode;
    if (args.autoApproveTools !== undefined) patch.autoApproveTools = Boolean(args.autoApproveTools);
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
    return statusPayload();
  },

  'ui.connect': async () => {
    try {
      const instance = await ensureClient();
      const snap = await instance.start();
      return { ok: true, runtime: snap };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  },

  'ui.disconnect': async () => {
    if (client) await client.stop();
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

  'tools.status': async () => statusPayload(),

  'tools.send': async (args) => {
    const kind = args && args.kind === 'group' ? 'group' : 'c2c';
    const peerId = String((args && args.peerId) || '').trim();
    const text = String((args && args.text) || '').trim();
    if (!peerId || !text) return { ok: false, error: 'peerId 与 text 必填' };
    const instance = await ensureClient();
    if (!instance || instance.status !== 'online') return { ok: false, error: '尚未连接 QQ 网关' };
    const config = store.readConfig();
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

// stdin 由 rpc.start() 保持监听，进程常驻。
