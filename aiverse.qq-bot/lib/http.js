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

/** 下载二进制到本地文件，返回 { filePath, sizeBytes, mimeType }。 */
function downloadFile(url, destDir, fileName) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
    const destPath = path.join(destDir, fileName);
    let sizeBytes = 0;
    const req = https.request(
      { hostname: target.hostname, path: target.pathname + target.search, method: 'GET', timeout: 20000 },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error('下载图片失败：HTTP ' + res.statusCode));
          return;
        }
        const mimeType = String(res.headers['content-type'] || 'image/jpeg');
        const file = fs.createWriteStream(destPath);
        res.on('data', (chunk) => { sizeBytes += chunk.length; });
        res.pipe(file);
        file.on('finish', () => {
          file.close();
          resolve({ filePath: destPath, sizeBytes, mimeType });
        });
        file.on('error', (err) => reject(err));
      }
    );
    req.on('timeout', () => req.destroy(new Error('下载图片超时')));
    req.on('error', (err) => { fs.unlink(destPath, () => undefined); reject(err); });
    req.end();
  });
}

module.exports = { postJson, downloadFile };
