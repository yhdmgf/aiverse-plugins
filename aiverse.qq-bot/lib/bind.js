'use strict';

/**
 * 官方 QQ Bot 扫码绑定。
 *
 * 流程（与 @tencent-connect/qqbot-connector 对齐，只保留 Node 内置能力）：
 *   1. 本地生成 32 字节随机密钥，调 create_bind_task 拿 task_id；
 *   2. 拼出 connect.html 链接（配置页渲染成二维码）；
 *   3. 轮询 poll_bind_result，扫码成功后用本地密钥 AES-256-GCM 解出 AppSecret。
 */

const crypto = require('crypto');
const { postJson } = require('./http');

const BIND_HOST = 'https://q.qq.com';

const BindStatus = { NONE: 0, PENDING: 1, COMPLETED: 2, EXPIRED: 3 };

function generateBindKey() {
  return crypto.randomBytes(32).toString('base64');
}

async function createBindTask(source) {
  const key = generateBindKey();
  const res = await postJson(BIND_HOST + '/lite/create_bind_task', { key });
  if (res.retcode !== 0) throw new Error(res.msg || 'create_bind_task failed');
  const taskId = res.data && res.data.task_id;
  if (!taskId) throw new Error('create_bind_task: 缺少 task_id');
  return { taskId, key, url: buildConnectUrl(taskId, source || '') };
}

async function pollBindResult(taskId) {
  const res = await postJson(BIND_HOST + '/lite/poll_bind_result', { task_id: taskId });
  if (res.retcode !== 0) throw new Error(res.msg || 'poll_bind_result failed');
  const data = res.data || {};
  return {
    status: data.status != null ? data.status : BindStatus.NONE,
    appId: String(data.bot_appid || ''),
    encryptSecret: data.bot_encrypt_secret || '',
    userOpenid: data.user_openid || undefined,
  };
}

function buildConnectUrl(taskId, source) {
  return BIND_HOST + '/qqbot/openclaw/connect.html?task_id=' + encodeURIComponent(taskId) +
    '&source=' + encodeURIComponent(source || '') + '&_wv=2';
}

/** AES-256-GCM 解密服务端返回的加密 AppSecret。 */
function decryptSecret(encryptSecret, bindKey) {
  const key = Buffer.from(bindKey, 'base64');
  const body = Buffer.from(encryptSecret, 'base64');
  const iv = body.subarray(0, 12);
  const authTag = body.subarray(body.length - 16);
  const cipherText = body.subarray(12, body.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(cipherText), decipher.final()]).toString('utf8');
}

module.exports = { BindStatus, generateBindKey, createBindTask, pollBindResult, decryptSecret, buildConnectUrl };
