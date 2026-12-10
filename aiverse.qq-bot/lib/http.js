'use strict';

/**
 * 通用 HTTP 小工具：JSON POST 与二进制下载，只依赖 Node 内置能力。
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

function postJson(url, body, options) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = body == null ? null : JSON.stringify(body);
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(overall);
      fn(arg);
    };
    const req = https.request(
      {
        hostname: target.hostname,
        path: target.pathname + target.search,
        method: (options && options.method) || 'POST',
        headers: Object.assign(
          {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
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
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (e) {
            json = null;
          }
          if (res.statusCode >= 200 && res.statusCode < 300 && json) {
            finish(resolve, json);
            return;
          }
          const detail = (json && (json.message || json.msg || json.code)) || text.slice(0, 300);
          finish(reject, new Error('HTTP ' + res.statusCode + '：' + detail));
        });
        res.on('error', (err) => finish(reject, err));
      }
    );
    const overall = setTimeout(() => req.destroy(new Error('请求超时（总时长 20s）')), 20000);
    req.on('timeout', () => req.destroy(new Error('socket 空闲超时')));
    req.on('error', (err) => finish(reject, err));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 图片下载上限与重定向次数：QQ 多媒体地址经常 302 跳 CDN，也要防止超大文件写满磁盘。 */
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/** 下载二进制到本地文件，返回 { filePath, sizeBytes, mimeType }。 */
function downloadFile(url, destDir, fileName, redirectsLeft) {
  const left = redirectsLeft == null ? MAX_REDIRECTS : redirectsLeft;
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (e) {
      reject(new Error('图片地址不合法：' + url));
      return;
    }
    if (target.protocol !== 'https:') {
      reject(new Error('只允许 https 下载图片：' + target.protocol));
      return;
    }
    fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
    const destPath = path.join(destDir, fileName);
    let sizeBytes = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      fs.unlink(destPath, () => undefined);
      reject(error);
    };
    const req = https.request(
      { hostname: target.hostname, path: target.pathname + target.search, method: 'GET', timeout: 20000 },
      (res) => {
        if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 303 ||
            res.statusCode === 307 || res.statusCode === 308) {
          res.resume();
          const location = res.headers.location;
          if (!location) {
            fail(new Error('HTTP ' + res.statusCode + ' 缺少 Location'));
            return;
          }
          if (left <= 0) {
            fail(new Error('重定向次数超过 ' + MAX_REDIRECTS + ' 次'));
            return;
          }
          settled = true;
          resolve(downloadFile(new URL(location, target).toString(), destDir, fileName, left - 1));
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          fail(new Error('下载图片失败：HTTP ' + res.statusCode));
          return;
        }
        const declared = Number(res.headers['content-length'] || 0);
        if (declared > MAX_DOWNLOAD_BYTES) {
          res.resume();
          fail(new Error('图片超过 20MB 上限'));
          return;
        }
        const mimeType = String(res.headers['content-type'] || 'image/jpeg');
        const file = fs.createWriteStream(destPath);
        const done = () => {
          if (settled) return;
          settled = true;
          resolve({ filePath: destPath, sizeBytes, mimeType });
        };
        res.on('data', (chunk) => {
          sizeBytes += chunk.length;
          if (sizeBytes > MAX_DOWNLOAD_BYTES) {
            req.destroy(new Error('图片超过 20MB 上限'));
          }
        });
        res.pipe(file);
        file.on('finish', () => {
          file.close(done);
        });
        file.on('error', fail);
        res.on('error', fail);
      }
    );
    req.on('timeout', () => req.destroy(new Error('下载图片超时')));
    req.on('error', fail);
    req.end();
  });
}

module.exports = { postJson, downloadFile };
