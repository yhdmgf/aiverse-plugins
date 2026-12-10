'use strict';

/**
 * 腾讯官方 QQ 机器人（QQ Bot）通道。
 *
 * 链路：AppID + AppSecret 换 access_token → GET /gateway 拿 wss 地址 → identify(intents) →
 * 心跳保活 → 收 C2C_MESSAGE_CREATE / GROUP_AT_MESSAGE_CREATE → 回调上层 → 被动回复消息接口。
 *
 * 只用 Node 内置能力：https 发请求，全局 WebSocket（Node ≥ 21）收事件。
 */

const https = require('https');
const { log } = require('./store');

const API_BASE = 'https://api.sgroup.qq.com';
const SANDBOX_BASE = 'https://sandbox.api.sgroup.qq.com';
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';

function apiBase(sandbox) {
  return sandbox ? SANDBOX_BASE : API_BASE;
}
/** 群与私聊消息事件。 */
const INTENT_GROUP_AND_C2C = 1 << 25;

const OP_DISPATCH = 0;
const OP_HEARTBEAT = 1;
const OP_IDENTIFY = 2;
const OP_RESUME = 6;
const OP_RECONNECT = 7;
const OP_INVALID_SESSION = 9;
const OP_HELLO = 10;
const OP_HEARTBEAT_ACK = 11;

function request(url, options, body) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = body == null ? null : JSON.stringify(body);
    const req = https.request(
      {
        hostname: target.hostname,
        path: target.pathname + target.search,
        method: (options && options.method) || (payload ? 'POST' : 'GET'),
        headers: Object.assign(
          {
            'Content-Type': 'application/json',
            'User-Agent': 'AiVerse-QQBot/0.1',
          },
          (options && options.headers) || {},
          payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}
        ),
        timeout: 20000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          clearTimeout(overall);
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (e) {
            json = null;
          }
          if (res.statusCode >= 200 && res.statusCode < 300 && json) {
            resolve(json);
            return;
          }
          const detail = (json && (json.message || json.msg || json.code)) || text.slice(0, 300);
          reject(new Error('HTTP ' + res.statusCode + '：' + detail));
        });
      }
    );
    const overall = setTimeout(() => req.destroy(new Error('请求超时（总时长 20s）')), 20000);
    req.on('timeout', () => req.destroy(new Error('socket 空闲超时')));
    req.on('error', (err) => { clearTimeout(overall); reject(err); });
    if (payload) req.write(payload);
    req.end();
  });
}

class QQBotClient {
  constructor(config) {
    this.config = config;
    this.token = '';
    this.tokenExpiresAt = 0;
    this.ws = null;
    this.sessionId = null;
    this.lastSeq = null;
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
    this.reconnectDelay = 2000;
    /** 上一次收到心跳 ACK 的时间；长时间没有说明连接假死。 */
    this.lastAckAt = 0;
    this.stopped = true;
    this.status = 'idle';
    this.botInfo = null;
    this.seen = new Set();
    this.msgSeq = new Map();
    /** 上层注入：收到消息时调用。 */
    this.onMessage = null;
  }

  snapshot() {
    return {
      status: this.status,
      appId: this.config.appId,
      sandbox: Boolean(this.config.sandbox),
      sessionId: this.sessionId,
      bot: this.botInfo,
    };
  }

  /**
   * 取 access_token。腾讯给的只有 2 小时，所以这里做两层处理：
   * 到期前 60 秒就当作过期；同一时刻只发一次换取请求（单飞），避免并发重复换。
   */
  async accessToken(force) {
    if (!force && this.token && Date.now() < this.tokenExpiresAt - 60000) return this.token;
    if (this.tokenPromise) return this.tokenPromise;
    this.tokenPromise = this.fetchToken().finally(() => {
      this.tokenPromise = null;
    });
    return this.tokenPromise;
  }

  async fetchToken() {
    if (!this.config.appId) throw new Error('未填写 AppID');
    if (!this.config.appSecret) throw new Error('未填写 AppSecret');
    const res = await request(TOKEN_URL, { method: 'POST' }, {
      app_id: this.config.appId,
      client_secret: this.config.appSecret,
    });
    if (!res.access_token) throw new Error('换取 access_token 失败：' + JSON.stringify(res).slice(0, 200));
    this.token = res.access_token;
    this.tokenExpiresAt = Date.now() + (Number(res.expires_in) || 7200) * 1000;
    log('已获取 access_token，有效期约 ' + Math.round((Number(res.expires_in) || 7200) / 60) + ' 分钟');
    return this.token;
  }

  async api(method, apiPath, body) {
    const url = apiBase(this.config.sandbox) + apiPath;
    const send = async (force) => {
      const token = await this.accessToken(force);
      return request(url, {
        method,
        headers: { Authorization: 'QQBot ' + token },
      }, body);
    };
    try {
      return await send(false);
    } catch (error) {
      // token 在别处被刷新、或服务端提前作废时，强制换一次再试，避免 401 后彻底不回消息。
      if (!/HTTP 401|token|鉴权|unauthorized/i.test(String((error && error.message) || ''))) throw error;
      log('接口鉴权失败，重新换 token 后重试：' + String((error && error.message) || ''));
      this.token = '';
      this.tokenExpiresAt = 0;
      return send(true);
    }
  }

  async start() {
    if (!this.stopped) return this.snapshot();
    this.stopped = false;
    this.status = 'connecting';
    try {
      await this.connect();
    } catch (error) {
      this.status = 'error';
      this.lastError = String((error && error.message) || error);
      log('连接失败：' + this.lastError);
      throw error;
    }
    return this.snapshot();
  }

  async stop() {
    this.stopped = true;
    this.status = 'idle';
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close();
      } catch (e) {
        /* 忽略 */
      }
      this.ws = null;
    }
    this.sessionId = null;
    this.lastSeq = null;
  }

  clearTimers() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
  }

  async connect() {
    const token = await this.accessToken(false);
    log('开始获取 WebSocket 网关地址');
    const base = apiBase(this.config.sandbox);
    const info = await request(base + '/gateway', {
      headers: { Authorization: 'QQBot ' + token },
    });
    if (!info.url) throw new Error('未拿到 WebSocket 网关地址：' + JSON.stringify(info).slice(0, 200));
    const WebSocketImpl = globalThis.WebSocket || tryRequireWs();
    if (!WebSocketImpl) throw new Error('当前运行时不支持 WebSocket（需要 Node ≥ 21 或内置 ws）');
    log('连接网关：' + info.url);
    const ws = new WebSocketImpl(info.url);
    this.ws = ws;
    ws.onopen = () => log('WebSocket 已连接，等待 HELLO');

    ws.onmessage = (event) => {
      let payload;
      try {
        payload = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch (e) {
        return;
      }
      this.handlePayload(payload);
    };
    ws.onclose = (event) => {
      if (this.stopped) return;
      const code = (event && event.code) || 0;
      // 4004 = token 无效，4014 = 鉴权失败；这两种必须丢掉旧 token 再连。
      if (code === 4004 || code === 4014) {
        this.token = '';
        this.tokenExpiresAt = 0;
        this.sessionId = null;
        this.lastSeq = null;
      }
      log('网关断开（' + code + '），准备重连');
      this.status = 'reconnecting';
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      /* onclose 会跟着触发，这里不重复处理 */
    };
  }

  scheduleReconnect() {
    this.clearTimers();
    if (this.stopped) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(60000, Math.round(delay * 1.6));
    this.reconnectTimer = setTimeout(async () => {
      if (this.stopped) return;
      try {
        await this.connect();
      } catch (error) {
        log('重连失败：' + String((error && error.message) || error));
        this.scheduleReconnect();
      }
    }, delay);
  }

  sendRaw(payload) {
    if (!this.ws) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch (e) {
      return false;
    }
  }

  async identify() {
    // 用缓存 token：重连频繁时每次强刷会撞腾讯的换取频率限制，只有 401 才走强制刷新。
    const token = await this.accessToken(false);
    this.sendRaw({
      op: OP_IDENTIFY,
      d: {
        token: 'QQBot ' + token,
        intents: INTENT_GROUP_AND_C2C,
        shard: [0, 1],
        properties: { $os: 'android', $browser: 'aiverse', $device: 'aiverse' },
      },
    });
  }

  async resume() {
    if (!this.sessionId) {
      await this.identify();
      return;
    }
    const token = await this.accessToken(false);
    this.sendRaw({
      op: OP_RESUME,
      d: { token: 'QQBot ' + token, session_id: this.sessionId, seq: this.lastSeq || 0 },
    });
  }

  handlePayload(payload) {
    if (payload.s != null) this.lastSeq = payload.s;
    switch (payload.op) {
      case OP_HELLO: {
        this.status = 'online';
        this.reconnectDelay = 2000;
        const interval = Number(payload.d && payload.d.heartbeat_interval) || 30000;
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.lastAckAt = Date.now();
        this.heartbeatTimer = setInterval(() => {
          // 两个心跳周期都没回 ACK，说明连接假死（切网/休眠后常见），主动断开走重连。
          if (this.lastAckAt && Date.now() - this.lastAckAt > interval * 2 + 10000) {
            log('心跳无响应，主动断开重连');
            try {
              this.ws && this.ws.close();
            } catch (e) {
              /* 忽略 */
            }
            return;
          }
          if (this.ws) this.ws.send(JSON.stringify({ op: OP_HEARTBEAT, d: this.lastSeq }));
        }, interval);
        void this.resume();
        break;
      }
      case OP_HEARTBEAT_ACK:
        this.lastAckAt = Date.now();
        break;
      case OP_RECONNECT:
        log('服务端要求重连');
        try {
          this.ws && this.ws.close();
        } catch (e) {
          /* 忽略 */
        }
        break;
      case OP_INVALID_SESSION:
        log('会话失效，重新 identify');
        this.sessionId = null;
        this.lastSeq = null;
        this.token = '';
        this.tokenExpiresAt = 0;
        void this.identify();
        break;
      case OP_DISPATCH:
        this.handleDispatch(payload.t, payload.d);
        break;
      default:
        break;
    }
  }

  handleDispatch(type, data) {
    if (!type || !data) return;
    if (type === 'READY') {
      this.sessionId = data.session_id || null;
      this.botInfo = data.user ? { id: data.user.id, username: data.user.username } : null;
      this.status = 'online';
      log('机器人已上线：' + (this.botInfo ? this.botInfo.username : '(未知)'));
      return;
    }
    if (type === 'C2C_MESSAGE_CREATE' || type === 'GROUP_AT_MESSAGE_CREATE' || type === 'GROUP_MESSAGE_CREATE') {
      if (!data.id || this.seen.has(data.id)) return;
      this.seen.add(data.id);
      if (this.seen.size > 800) {
        const first = this.seen.values().next();
        if (!first.done) this.seen.delete(first.value);
      }
      const peer =
        type === 'C2C_MESSAGE_CREATE'
          ? {
              kind: 'c2c',
              id: (data.author && data.author.user_openid) || '',
              name: (data.author && data.author.username) || 'QQ 用户',
            }
          : {
              kind: 'group',
              id: data.group_openid || '',
              name: 'QQ 群',
              // 群内成员身份：用于群成员白名单，缺省时按空串处理（老版本事件没有该字段）。
              memberId: (data.author && (data.author.member_openid || data.author.id)) || '',
            };
      if (!peer.id) return;
      const text = String(data.content || '').trim();
      const attachments = Array.isArray(data.attachments) ? data.attachments : [];
      const images = attachments
        .filter((item) => item && item.url && String(item.content_type || '').indexOf('image/') === 0)
        .map((item) => ({
          url: item.url,
          fileName: item.filename || '',
          mimeType: String(item.content_type || 'image/jpeg'),
          width: item.width,
          height: item.height,
        }));
      if (!text && !images.length) return;
      if (this.onMessage) {
        try {
          this.onMessage({ peer, text, images, messageId: data.id, eventType: type, raw: data });
        } catch (error) {
          log('处理消息出错：' + String((error && error.message) || error));
        }
      }
    }
  }

  /** 被动回复；同一 messageId 多次回复时 msg_seq 递增。 */
  async reply(peer, messageId, content) {
    const seqKey = String(messageId || '');
    const seq = (this.msgSeq.get(seqKey) || 0) + 1;
    this.msgSeq.set(seqKey, seq);
    if (this.msgSeq.size > 500) {
      const first = this.msgSeq.keys().next();
      if (!first.done) this.msgSeq.delete(first.value);
    }
    const body = { content, msg_type: 0, msg_id: messageId, msg_seq: seq };
    if (peer.kind === 'group') {
      return this.api('POST', '/v2/groups/' + peer.id + '/messages', body);
    }
    return this.api('POST', '/v2/users/' + peer.id + '/messages', body);
  }

  /** 主动推送（不需要 msg_id）。 */
  async push(peer, content) {
    const body = { content, msg_type: 0 };
    if (peer.kind === 'group') {
      return this.api('POST', '/v2/groups/' + peer.id + '/messages', body);
    }
    return this.api('POST', '/v2/users/' + peer.id + '/messages', body);
  }

  /**
   * 上传富媒体（图片），返回可用于消息 media 字段的 file_info。
   * fileType: 1 图片；url 与 fileData(base64) 二选一。
   */
  async uploadMedia(peer, options) {
    const fileType = Number(options.fileType || 1);
    const body = { file_type: fileType };
    if (options.url) body.url = options.url;
    if (options.fileData) body.file_data = options.fileData;
    const prefix = peer.kind === 'group'
      ? '/v2/groups/' + peer.id + '/files'
      : '/v2/users/' + peer.id + '/files';
    const res = await this.api('POST', prefix, body);
    const fileInfo = (res && (res.file_info || res.data && res.data.file_info)) || '';
    if (!fileInfo) throw new Error('上传图片未返回 file_info：' + JSON.stringify(res).slice(0, 200));
    return fileInfo;
  }

  /** 以富媒体消息回复一张已上传图片。 */
  async replyImage(peer, messageId, fileInfo) {
    const seqKey = String(messageId || '');
    const seq = (this.msgSeq.get(seqKey) || 0) + 1;
    this.msgSeq.set(seqKey, seq);
    const body = { msg_type: 7, media: { file_info: fileInfo }, msg_id: messageId, msg_seq: seq };
    if (peer.kind === 'group') {
      return this.api('POST', '/v2/groups/' + peer.id + '/messages', body);
    }
    return this.api('POST', '/v2/users/' + peer.id + '/messages', body);
  }

  /** 主动推送一张已上传图片。 */
  async pushImage(peer, fileInfo) {
    const body = { msg_type: 7, media: { file_info: fileInfo } };
    if (peer.kind === 'group') {
      return this.api('POST', '/v2/groups/' + peer.id + '/messages', body);
    }
    return this.api('POST', '/v2/users/' + peer.id + '/messages', body);
  }
}

function tryRequireWs() {
  try {
    return require('ws');
  } catch (e) {
    return null;
  }
}

module.exports = { QQBotClient, INTENT_GROUP_AND_C2C };
