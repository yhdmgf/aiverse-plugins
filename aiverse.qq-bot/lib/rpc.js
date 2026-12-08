'use strict';

/**
 * 与宿主之间的 JSON-RPC 通道。
 *
 * 宿主 → 插件：{ jsonrpc, id, method: 'ui.invoke'|'tool.invoke'|'hook.invoke', params: { handler, args } }
 * 插件 → 宿主：{ jsonrpc, id, method: 'host.xxx', params }
 * 宿主回包按 id 匹配；插件 handler 的返回值即 RPC result。
 */

const readline = require('readline');

const handlers = Object.create(null);
const pending = new Map();
let seq = 0;
let started = false;

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function hostCall(method, params) {
  const id = 'host-' + (++seq);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('宿主调用超时：' + method));
    }, 180000);
    if (timer.unref) timer.unref();
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    send({ jsonrpc: '2.0', id, method, params: params || {} });
  });
}

function register(name, fn) {
  handlers[name] = fn;
}

function registerAll(map) {
  Object.keys(map).forEach((name) => register(name, map[name]));
}

function start() {
  if (started) return;
  started = true;
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      process.stderr.write('[qq-bot] 非法 JSON 行，已忽略\n');
      return;
    }
    if (msg && typeof msg.method === 'string') {
      const params = msg.params || {};
      const name = typeof params.handler === 'string' ? params.handler : '';
      const fn = handlers[name];
      if (typeof fn !== 'function') {
        if (msg.id != null) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: 'HANDLER_NOT_FOUND', message: name || '(empty)' },
          });
        }
        return;
      }
      Promise.resolve()
        .then(() => fn(params.args || {}))
        .then((result) => {
          if (msg.id != null) send({ jsonrpc: '2.0', id: msg.id, result: result === undefined ? null : result });
        })
        .catch((error) => {
          if (msg.id != null) {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: 'PLUGIN_ERROR', message: String((error && error.message) || error) },
            });
          }
        });
      return;
    }
    if (msg && msg.id != null) {
      const waiter = pending.get(String(msg.id));
      if (!waiter) return;
      pending.delete(String(msg.id));
      if (msg.error) waiter.reject(new Error(msg.error.message || msg.error.code || '宿主返回错误'));
      else waiter.resolve(msg.result);
    }
  });
  rl.on('close', () => {
    process.stderr.write('[qq-bot] stdin 关闭，插件退出\n');
    process.exit(0);
  });
}

module.exports = { hostCall, register, registerAll, start, send };
