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

// 群成员白名单：名单非空时逐人校验，主动推送只校验群
const withMembers = { allowAll: false, allowUsers: [], allowGroups: ['g1'], allowGroupMembers: ['m1'] };
assert.strictEqual(bridge.isAllowed({ kind: 'group', id: 'g1', memberId: 'm1' }, withMembers), true);
assert.strictEqual(bridge.isAllowed({ kind: 'group', id: 'g1', memberId: 'm2' }, withMembers), false);
assert.strictEqual(bridge.isAllowed({ kind: 'group', id: 'g1' }, withMembers), true);

// 纯文本化不能吃掉乘号/通配符，但正常强调仍要去掉
assert.strictEqual(bridge.toPlain('结果是 2*3*4 等于 24'), '结果是 2*3*4 等于 24');
assert.strictEqual(bridge.toPlain('用 a*b 表示乘法'), '用 a*b 表示乘法');
assert.strictEqual(bridge.toPlain('这是 *斜体* 文本'), '这是 斜体 文本');

console.log('smoke ok');

// 会话反查对端：兜底补发与审批提示都靠它
const st2 = store.readState();
st2.peers['group:g9'] = { sessionId: 's-group', kind: 'group', peerId: 'g9', name: '测试群' };
store.writeState(st2);
const found = bridge.peerForSession('s-group');
assert.strictEqual(found.kind, 'group');
assert.strictEqual(found.id, 'g9');
assert.strictEqual(bridge.peerForSession('没有这个会话'), null);

// 已推送记录：按消息 id + 正文双键去重
bridge.markPushed('s-group', 'msg-1', '结果正文');
assert.strictEqual(bridge.lastPushedId('s-group'), 'msg-1');
assert.strictEqual(bridge.lastPushedText('s-group'), '结果正文');
assert.strictEqual(bridge.lastPushedId('s-none'), '');

// 两个新配置项默认开启，显式关掉也要生效
assert.strictEqual(store.readConfig().fallbackPush, true);
assert.strictEqual(store.readConfig().approvalNotify, true);
const off = store.writeConfig({ fallbackPush: false, approvalNotify: false });
assert.strictEqual(off.fallbackPush, false);
assert.strictEqual(off.approvalNotify, false);

// 人格预设：四个内置 + 自定义，都要带上同一段底线说明
const persona = require('../lib/persona');
const list = persona.listPersonas();
assert.ok(list.length >= 4);
assert.ok(list.some((item) => item.id === 'dafeiyu'));
const sys = persona.buildSystemPrompt({ persona: 'dafeiyu' });
assert.ok(sys.indexOf('大肥鱼') >= 0);
assert.ok(sys.indexOf('通用底线') >= 0);
const custom = persona.buildSystemPrompt({ persona: 'custom', personaCustom: '像东北大哥' });
assert.ok(custom.indexOf('东北大哥') >= 0);
const fallback = persona.buildSystemPrompt({ persona: '不存在的' });
assert.ok(fallback.indexOf('大肥鱼') >= 0);

// 陪聊历史：追加、按轮数截断、清空
const chat = require('../lib/chat');
const testPeer = { kind: 'c2c', id: 'chat-test' };
chat.clear(testPeer);
assert.deepStrictEqual(chat.messagesOf(testPeer, 12), []);
chat.reply;  // 只测纯函数部分
