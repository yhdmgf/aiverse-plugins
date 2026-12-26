'use strict';

/**
 * plugin-dev runtime：
 * App 启动后检查本地 Skill 与云端 SKILL.md 的 version，发现可更新时通过 host.tip
 * 在聊天内提示一次；点击提示上的「更新」直接运行现有安装命令。
 * 常驻进程只负责启动检查与提示，不阻塞宿主启动。
 */

const readline = require('node:readline');

const LOCAL_SKILL_PATH = '~/.aiverse/skills/aiverse-plugin-skill/SKILL.md';
const REMOTE_SKILL_URL = 'https://raw.githubusercontent.com/yhdmgf/aiverse-plugin-skill/main/skills/aiverse-plugin-skill/SKILL.md';
const UPDATE_COMMAND = `set -euo pipefail

npx skills add yhdmgf/aiverse-plugin-skill -y -g --copy

mkdir -p "$HOME/.aiverse/skills"
rm -rf "$HOME/.aiverse/skills/aiverse-plugin-skill"
mv "$HOME/.agents/skills/aiverse-plugin-skill" "$HOME/.aiverse/skills/"

test -f "$HOME/.aiverse/skills/aiverse-plugin-skill/SKILL.md"`;

let seq = 0;
const pending = new Map();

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

function extractSkillVersion(text) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ''));
  if (!frontmatter) return '';
  const match = /^\s*version:\s*["']?([^\s"'#]+)/m.exec(frontmatter[1]);
  return match ? match[1].trim() : '';
}

function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[+-]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split(/[+-]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

async function readLocalVersion() {
  try {
    const r = await hostCall('host.fs.read', { path: LOCAL_SKILL_PATH });
    return extractSkillVersion(r && r.content);
  } catch (_) {
    try {
      const r = await hostCall('host.bash', {
        command: 'cat "$HOME/.aiverse/skills/aiverse-plugin-skill/SKILL.md" 2>/dev/null || true',
        timeout: 10,
      });
      return extractSkillVersion(r && r.output);
    } catch (_) {
      return '';
    }
  }
}

async function fetchRemoteVersion() {
  const r = await hostCall('host.http.request', { url: REMOTE_SKILL_URL, method: 'GET', timeout: 15 });
  if (!r || r.status < 200 || r.status >= 300) throw new Error('HTTP ' + (r && r.status));
  const v = extractSkillVersion(r.body || '');
  if (!v) throw new Error('云端 SKILL.md 没有 version');
  return v;
}

async function checkAndNotify(payload) {
  const launchKey = (payload && payload.launchId) || '';
  if (launchKey && launchKey === notifiedLaunch) return;
  try {
    const [local, remote] = await Promise.all([readLocalVersion(), fetchRemoteVersion()]);
    if (!local || !remote || compareVersions(local, remote) >= 0) return;
    if (launchKey) notifiedLaunch = launchKey;
    await hostCall('host.tip', {
      title: '开发规则可更新',
      text: '当前 ' + local + '，云端 ' + remote + '，点击立即更新。',
      action: { label: '更新', handler: 'ui.updateSkill' },
    });
  } catch (e) {
    // 启动检查静默失败，不打扰使用者；配置页仍可手动检查。
  }
}

let updating = false;

async function updateSkill() {
  if (updating) return { message: '正在更新开发规则，请稍候…' };
  updating = true;
  try {
    try {
      await hostCall('host.tip', {
        title: '正在更新开发规则',
        text: '正在下载并安装，请稍候，不要重复点击…',
      });
    } catch (_) {}
    const result = await hostCall('host.bash', { command: UPDATE_COMMAND, timeout: 300 });
    if (!result || result.exitCode !== 0) throw new Error((result && result.output) || '更新命令失败');
    const local = await readLocalVersion();
    await hostCall('host.tip', {
      title: '开发规则已更新',
      text: local ? '当前版本：' + local : '已更新到最新版本。',
    });
    return { message: '更新完成' };
  } catch (e) {
    await hostCall('host.tip', {
      title: '开发规则更新失败',
      text: '请打开「AiVerse 插件开发」配置页查看日志并手动重试。',
    });
    return { message: '更新失败：' + String((e && e.message) || e) };
  } finally {
    updating = false;
  }
}

let notifiedLaunch = '';
let started = false;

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
    } catch (_) {
      return;
    }
    if (msg && typeof msg.method === 'string' && msg.id != null) {
      const params = msg.params || {};
      const name = typeof params.handler === 'string' ? params.handler : '';
      const handlers = {
        'hooks.appStarted': async (args) => {
          // 稍等宿主启动完成再检查，避免和启动阶段抢资源。
          setTimeout(() => { void checkAndNotify(args); }, 2500);
          return { ok: true };
        },
        'ui.updateSkill': async () => updateSkill(),
      };
      const fn = handlers[name];
      if (typeof fn !== 'function') {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: 'HANDLER_NOT_FOUND', message: name || '(empty)' } });
        return;
      }
      Promise.resolve()
        .then(() => fn(params.args || {}))
        .then((result) => send({ jsonrpc: '2.0', id: msg.id, result: result === undefined ? null : result }))
        .catch((error) => send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: 'PLUGIN_ERROR', message: String((error && error.message) || error) },
        }));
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
  rl.on('close', () => process.exit(0));
}

start();
