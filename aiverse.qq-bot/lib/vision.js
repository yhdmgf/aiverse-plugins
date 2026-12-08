'use strict';

/**
 * 路线 A 识图：把 QQ 收到的图片下载到本地，走插件自带的模型句柄直接调视觉模型。
 *
 * 注意：这条链路不经过会话，图片与识图结果不会进入会话上下文；
 * 后续要做会话级识图，需要宿主给 host.chat.sendMessage 加图片入参（路线 B）。
 */

const path = require('path');
const store = require('./store');
const { downloadFile } = require('./http');

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

function guessExt(mimeType, fileName) {
  const fromMime = EXT_BY_MIME[String(mimeType || '').toLowerCase()];
  if (fromMime) return fromMime;
  if (fileName) {
    const dot = fileName.lastIndexOf('.');
    if (dot >= 0 && dot < fileName.length - 1) return fileName.slice(dot + 1).toLowerCase();
  }
  return 'jpg';
}

/** 下载图片到插件数据目录，返回模型句柄可用的本地图片描述。 */
async function downloadImages(images, messageId) {
  const mediaDir = path.join(store.DATA_DIR, 'media');
  const local = [];
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const ext = guessExt(img.mimeType, img.fileName);
    const fileName = 'msg-' + (messageId || 'x') + '-' + i + '.' + ext;
    const dl = await downloadFile(img.url, mediaDir, fileName);
    local.push({ mimeType: dl.mimeType, path: dl.filePath });
  }
  return local;
}

/**
 * 调视觉模型识图。
 *
 * @param {object} args
 * @param {Function} args.hostCall 宿主 RPC 调用
 * @param {string} args.providerId 供应商 id
 * @param {string} args.model 模型 id
 * @param {string} args.text 用户随图附带的文字（可空）
 * @param {Array} args.localImages downloadImages 返回的本地图片
 * @returns {{ text: string, images: Array }}
 */
async function describeImages(args) {
  const { hostCall, providerId, model, text, localImages } = args;
  const created = await hostCall('host.model.create', {
    providerId,
    model,
    name: 'qq-bot-vision',
  });
  const handleId = created.handle.id;
  let streamId = '';
  try {
    const started = await hostCall('host.model.start', {
      handleId,
      messages: [{
        role: 'user',
        content: text || '请描述这张图片里的内容。',
        images: localImages,
      }],
    });
    streamId = started.streamId;

    let cursor = 0;
    let done = false;
    let streamed = '';
    let finalText = '';
    let finalImages = [];
    let guard = 0;

    while (!done && guard < 120) {
      guard += 1;
      const res = await hostCall('host.model.read', {
        streamId,
        cursor,
        waitMs: 15000,
      });
      cursor = typeof res.cursor === 'number' ? res.cursor : cursor;
      for (const event of (res.events || [])) {
        if (event.type === 'text') streamed += event.text;
      }
      done = Boolean(res.done);
      if (res.final) {
        finalText = res.final.content || streamed;
        finalImages = res.final.images || [];
      }
      if (res.status === 'error') {
        throw new Error((res.error && res.error.message) || '模型识图失败');
      }
    }
    return { text: finalText || streamed, images: finalImages };
  } finally {
    try {
      await hostCall('host.model.close', { handleId });
    } catch (e) {
      /* 句柄清理失败不影响主流程 */
    }
  }
}

module.exports = { downloadImages, describeImages, guessExt };
