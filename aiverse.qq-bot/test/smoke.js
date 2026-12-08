'use strict';

/** 不依赖宿主的纯函数冒烟测试：node test/smoke.js */

const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.AICODE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-test-'));

const store = require('../lib/store');
const bridge = require('../lib/bridge');

// 白名单
const base = { allowAll: false, allowUsers: ['u1'], allowGroups: ['g1'] };
assert.strictEqual(bridge.isAllowed({ kind: 'c2c', id: 'u1' }, base), true);
assert.strictEqual(bridge.isAllowed({ kind: 'c2c', id: 'u2' }, base), false);
assert.strictEqual(bridge.isAllowed({ kind: 'group', id: 'g1' }, base), true);

// 长文本切分：每段不超过上限，且拼回去内容不丢
const long = Array.from({ length: 60 }, (_, i) => '第' + i + '行内容').join('\n');
const parts = bridge.splitReply(long, 200);
assert.ok(parts.length > 1);
parts.forEach((part) => assert.ok(part.length <= 200));
assert.strictEqual(parts.join('\n').replace(/\s+/g, ''), long.replace(/\s+/g, ''));

// 配置读写与归一化
const saved = store.writeConfig({ allowUsers: 'a, b，c', maxReplyChars: 99999 });
assert.deepStrictEqual(saved.allowUsers, ['a', 'b', 'c']);
assert.strictEqual(saved.maxReplyChars, 2000);

// 状态持久化
const state = store.readState();
state.peers['c2c:u1'] = { sessionId: 's1' };
store.writeState(state);
assert.strictEqual(store.readState().peers['c2c:u1'].sessionId, 's1');

// 扫码绑定：AES-256-GCM 加解密往返（iv + 密文 + tag 结构）
const bind = require('../lib/bind');
const crypto = require('crypto');
const bindKey = bind.generateBindKey();
const k = Buffer.from(bindKey, 'base64');
const iv = crypto.randomBytes(12);
const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
const secret = 'app-secret-往返测试';
const ct = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
const tag = cipher.getAuthTag();
const encryptSecret = Buffer.concat([iv, ct, tag]).toString('base64');
assert.strictEqual(bind.decryptSecret(encryptSecret, bindKey), secret);

// 图片扩展名推断
const vision = require('../lib/vision');
assert.strictEqual(vision.guessExt('image/png', 'a.png'), 'png');
assert.strictEqual(vision.guessExt('image/jpeg', ''), 'jpg');
assert.strictEqual(vision.guessExt('image/gif', 'x.gif'), 'gif');

console.log('smoke ok');
