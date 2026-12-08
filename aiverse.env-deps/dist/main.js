'use strict';
// 环境依赖查看器 (Env Deps) · muse 插件 runtime · 惊寒
//
// 作用：探测并显示当前执行环境里已安装的命令行工具 / 运行时 / 依赖 / SDK，
//       按类别分组，带版本号、可执行文件位置与检测命令。
//
// 协议（与宿主约定，参照 messenger / subagents-pack 插件）：
//   宿主 → 插件 {jsonrpc:'2.0', id, method:'tool.invoke'|'hook.invoke'|'ui.invoke',
//                params:{handler:'tools.xxx'|'hooks.xxx'|'ui.xxx', args:{...}}}
//   插件 → 宿主 {jsonrpc:'2.0', id, result|error}
//   插件 → 宿主 {jsonrpc:'2.0', id:'host-N', method:'host.log', params:{...}}
//
// 探测方式：child_process.spawn 异步并发跑白名单里的版本命令，并发上限 16，
//           单个命令超时 4s；不接受用户输入拼进命令。相比串行，耗时从
//           ~3s 降到 ~0.4s。路径解析用 PATH 遍历 + fs.access，不再额外起进程。

const readline = require('readline');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PKG_ROOT = path.resolve(__dirname, '..');
const CONFIG_FILE = path.join(PKG_ROOT, 'data', 'config.json');
const HOST_TIMEOUT_MS = 5000;
const PROBE_TIMEOUT_MS = 2500;
const CONCURRENCY = 8;
const PLUGIN_ID = 'jinghan.env-deps';

const DEFAULTS = {
  ttlSeconds: 60,     // 探测结果缓存时间
  installedOnly: false
};

// ── 依赖目录 ─────────────────────────────────────────────────
// 每项：group, key, name, cmds:[[bin, args..., stream?]], opts:{re,okStatus}
// cmds 按顺序尝试，第一个成功者为准；stream 为 'stderr' 时读标准错误。
function it(group, key, name, cmds, opts) {
  return Object.assign({ group: group, key: key, name: name, cmds: cmds }, opts || {});
}

const CATALOG = [
  {
    group: 'runtime', label: '运行时 / 语言', items: [
      it('runtime', 'node', 'Node.js', [['node', '--version']]),
      it('runtime', 'npm', 'npm', [['npm', '--version']], { timeoutMs: 1200 }),
      it('runtime', 'pnpm', 'pnpm', [['pnpm', '--version']]),
      it('runtime', 'yarn', 'Yarn', [['yarn', '--version']]),
      it('runtime', 'bun', 'Bun', [['bun', '--version']]),
      it('runtime', 'deno', 'Deno', [['deno', '--version']]),
      it('runtime', 'python', 'Python 3', [['python3', '--version'], ['python', '--version']]),
      it('runtime', 'pip', 'pip3', [['pip3', '--version']], { timeoutMs: 1200 }),
      it('runtime', 'java', 'Java 运行时', [['java', '-version', 'stderr']]),
      it('runtime', 'go', 'Go', [['go', 'version']]),
      it('runtime', 'rustc', 'Rustc', [['rustc', '--version']]),
      it('runtime', 'cargo', 'Cargo', [['cargo', '--version']]),
      it('runtime', 'php', 'PHP', [['php', '--version']]),
      it('runtime', 'ruby', 'Ruby', [['ruby', '--version']]),
      it('runtime', 'perl', 'Perl', [['perl', '-v']], { re: /(?:This is perl[^\n]*|v?\d+\.\d+\.\d+)/ }),
      it('runtime', 'dart', 'Dart', [['dart', '--version', 'stderr']]),
      it('runtime', 'flutter', 'Flutter', [['flutter', '--version']])
    ]
  },
  {
    group: 'sdk', label: 'SDK / 开发套件', items: [
      it('sdk', 'jdk', 'Java JDK', [['javac', '-version', 'stderr']]),
      it('sdk', 'androidsdk', 'Android SDK', [['sdkmanager', '--version']]),
      it('sdk', 'androidndk', 'Android NDK', [['ndk-build', '--version']], { okStatus: [0, 1] }),
      it('sdk', 'gradle', 'Gradle', [['gradle', '--version']]),
      it('sdk', 'maven', 'Maven', [['mvn', '--version']]),
      it('sdk', 'kotlin', 'Kotlin', [['kotlinc', '-version']]),
      it('sdk', 'dotnet', '.NET SDK', [['dotnet', '--version']]),
      it('sdk', 'xcode', 'Xcode CLI', [['xcodebuild', '-version']]),
      it('sdk', 'awscli', 'AWS CLI', [['aws', '--version']]),
      it('sdk', 'gcloud', 'Google Cloud SDK', [['gcloud', '--version']]),
      it('sdk', 'azcli', 'Azure CLI', [['az', '--version', 'stderr']])
    ]
  },
  {
    group: 'build', label: '编译 / 构建', items: [
      it('build', 'gcc', 'GCC', [['gcc', '--version']]),
      it('build', 'gpp', 'G++', [['g++', '--version']]),
      it('build', 'clang', 'Clang', [['clang', '--version']]),
      it('build', 'make', 'GNU Make', [['make', '--version']]),
      it('build', 'cmake', 'CMake', [['cmake', '--version']]),
      it('build', 'ninja', 'Ninja', [['ninja', '--version']]),
      it('build', 'meson', 'Meson', [['meson', '--version']]),
      it('build', 'pkgconfig', 'pkg-config', [['pkg-config', '--version']])
    ]
  },
  {
    group: 'vcs', label: '版本控制', items: [
      it('vcs', 'git', 'Git', [['git', '--version']]),
      it('vcs', 'svn', 'Subversion', [['svn', '--version']]),
      it('vcs', 'hg', 'Mercurial', [['hg', '--version']])
    ]
  },
  {
    group: 'network', label: '网络 / 传输', items: [
      it('network', 'curl', 'curl', [['curl', '--version']]),
      it('network', 'wget', 'wget', [['wget', '--version']]),
      it('network', 'ssh', 'OpenSSH', [['ssh', '-V', 'stderr']]),
      it('network', 'rsync', 'rsync', [['rsync', '--version']]),
      it('network', 'aria2', 'aria2c', [['aria2c', '--version']])
    ]
  },
  {
    group: 'utils', label: '实用工具', items: [
      it('utils', 'jq', 'jq', [['jq', '--version']]),
      it('utils', 'yq', 'yq', [['yq', '--version']]),
      it('utils', 'unzip', 'unzip', [['unzip', '-v']]),
      it('utils', 'zip', 'zip', [['zip', '-v']]),
      it('utils', 'tar', 'tar', [['tar', '--version']]),
      it('utils', 'gzip', 'gzip', [['gzip', '--version']]),
      it('utils', 'ffmpeg', 'FFmpeg', [['ffmpeg', '-version']]),
      it('utils', 'convert', 'ImageMagick', [['convert', '--version'], ['magick', '--version']]),
      it('utils', '7z', '7-Zip', [['7z']], { okStatus: [0, 1, 7] })
    ]
  },
  {
    group: 'database', label: '数据库客户端', items: [
      it('database', 'sqlite3', 'SQLite', [['sqlite3', '--version']]),
      it('database', 'mysql', 'MySQL Client', [['mysql', '--version']]),
      it('database', 'psql', 'PostgreSQL Client', [['psql', '--version']]),
      it('database', 'rediscli', 'Redis CLI', [['redis-cli', '--version']]),
      it('database', 'mongosh', 'MongoDB Shell', [['mongosh', '--version']])
    ]
  },
  {
    group: 'devops', label: '容器 / 云 / 移动端', items: [
      it('devops', 'docker', 'Docker', [['docker', '--version']]),
      it('devops', 'podman', 'Podman', [['podman', '--version']]),
      it('devops', 'kubectl', 'kubectl', [['kubectl', 'version', '--client']]),
      it('devops', 'helm', 'Helm', [['helm', 'version', '--short']]),
      it('devops', 'adb', 'ADB', [['adb', 'version']]),
      it('devops', 'terraform', 'Terraform', [['terraform', 'version']])
    ]
  },
  {
    group: 'pkgmgr', label: '包管理器', items: [
      it('pkgmgr', 'apt', 'APT', [['apt', '--version']]),
      it('pkgmgr', 'apk', 'APK', [['apk', '--version']]),
      it('pkgmgr', 'yum', 'YUM', [['yum', '--version']]),
      it('pkgmgr', 'dnf', 'DNF', [['dnf', '--version']]),
      it('pkgmgr', 'brew', 'Homebrew', [['brew', '--version']])
    ]
  }
];

// 扁平索引，供按 key 精确查询
const BY_KEY = {};
CATALOG.forEach(function (g) {
  g.items.forEach(function (item) { BY_KEY[item.key] = item; });
});

// ── JSON-RPC 传输 ────────────────────────────────────────────
const send = function (msg) { process.stdout.write(JSON.stringify(msg) + '\n'); };
let hostSeq = 0;
const hostPending = new Map();

function hostCall(method, params) {
  const id = 'host-' + (++hostSeq);
  return new Promise(function (resolve, reject) {
    const timer = setTimeout(function () {
      if (hostPending.has(id)) {
        hostPending.delete(id);
        reject(Object.assign(new Error('宿主未在 ' + HOST_TIMEOUT_MS + 'ms 内回应 ' + method), { code: 'HOST_TIMEOUT' }));
      }
    }, HOST_TIMEOUT_MS);
    hostPending.set(id, {
      resolve: function (v) { clearTimeout(timer); resolve(v); },
      reject: function (e) { clearTimeout(timer); reject(e); }
    });
    send({ jsonrpc: '2.0', id: id, method: method, params: params || {} });
  });
}
const log = function (message) {
  return hostCall('host.log', { level: 'info', message: '[环境依赖] ' + message }).catch(function () {});
};

function handleHostResponse(id, message) {
  const p = hostPending.get(String(id));
  if (!p) return;
  hostPending.delete(String(id));
  if (message.error) {
    p.reject(new Error((message.error && message.error.message) || 'host error'));
  } else {
    p.resolve(message.result === undefined ? null : message.result);
  }
}

// ── 配置读写（落插件自身 data 目录）─────────────────────────
function normalizeConfig(raw) {
  const c = Object.assign({}, DEFAULTS, raw || {});
  c.ttlSeconds = Math.max(0, Math.min(3600, Number(c.ttlSeconds) || DEFAULTS.ttlSeconds));
  c.installedOnly = c.installedOnly === true;
  return c;
}
function readConfig() {
  try {
    return normalizeConfig(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
  } catch (e) {
    return normalizeConfig({});
  }
}
function writeConfig(patch) {
  const next = normalizeConfig(Object.assign({}, readConfig(), patch || {}));
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {}
  return next;
}

// ── 探测核心（异步并发）──────────────────────────────────────
function extractVersion(r, stream, item) {
  let raw = stream === 'stderr'
    ? String(r.stderr || '')
    : String(r.stdout || '');
  if (!raw.trim()) raw = String(r.stdout || '') || String(r.stderr || '');
  let lines = raw.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
  let line = lines[0] || '';
  if (item.re && line) {
    const m = line.match(item.re);
    if (m) line = m[1] || m[0];
  }
  if (line.length > 140) line = line.slice(0, 140) + '…';
  return line;
}

// 纯 fs 遍历 PATH 找可执行文件，不再额外 spawn 一个 which
function resolvePath(bin) {
  try {
    if (bin.indexOf('/') >= 0) {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    }
  } catch (e) { return ''; }
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  for (let i = 0; i < dirs.length; i++) {
    const d = dirs[i];
    if (!d) continue;
    const p = path.join(d, bin);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch (e) {}
  }
  return '';
}

// 异步跑单条版本命令（可指定单项超时）
function runCommand(bin, args, timeoutMs) {
  return new Promise(function (resolve) {
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ error: e });
      return;
    }
    let stdout = '', stderr = '', done = false;
    const finish = function (val) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(function () {
      try { child.kill('SIGKILL'); } catch (e) {}
      finish({ timedOut: true, partial: stdout || stderr });
    }, timeoutMs || PROBE_TIMEOUT_MS);
    child.stdout && child.stdout.on('data', function (d) { stdout += d; });
    child.stderr && child.stderr.on('data', function (d) { stderr += d; });
    child.on('error', function (e) { finish({ error: e }); });
    child.on('close', function (status) { finish({ status: status, stdout: stdout, stderr: stderr }); });
  });
}

// 简易并发池
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  const workers = [];
  const n = Math.min(limit, items.length);
  for (let w = 0; w < n; w++) {
    workers.push((async function () {
      while (true) {
        const i = idx++;
        if (i >= items.length) break;
        out[i] = await fn(items[i]);
      }
    })());
  }
  await Promise.all(workers);
  return out;
}

async function probeItem(item) {
  const okStatus = item.okStatus || [0];
  let lastReason = '未找到';
  for (let i = 0; i < item.cmds.length; i++) {
    const c = item.cmds[i];
    const bin = c[0];
    const args = c.slice(1).filter(function (x) { return x !== 'stdout' && x !== 'stderr'; });
    const stream = c.indexOf('stderr') >= 0 ? 'stderr' : 'stdout';

    // 关键优化：先用纯 fs 遍历 PATH 确认二进制是否存在。
    // 容器里 spawn 一个不存在的命令也要 ~1s，69 个全 spawn 会拖到 4s；
    // 先用 resolvePath 秒筛，只对真实存在的命令才起进程。
    const binPath = resolvePath(bin);
    if (!binPath) { lastReason = '未找到 ' + bin; continue; }

    const r = await runCommand(bin, args, item.timeoutMs);
    // 超时：二进制已由 resolvePath 确认存在，判为已安装，版本取部分输出或占位
    if (r.timedOut) {
      const partial = String(r.partial || '').split(/\r?\n/)[0].trim();
      return {
        key: item.key,
        name: item.name,
        group: item.group,
        installed: true,
        version: partial.slice(0, 40) || '已安装（版本读取超时）',
        cmd: ([bin].concat(args)).join(' '),
        path: binPath,
        slow: true
      };
    }
    if (r.error) {
      lastReason = r.error.code || r.error.message || '无法执行';
      continue;
    }
    if (okStatus.indexOf(r.status) >= 0) {
      return {
        key: item.key,
        name: item.name,
        group: item.group,
        installed: true,
        version: extractVersion(r, stream, item),
        cmd: ([bin].concat(args)).join(' '),
        path: binPath
      };
    }
    lastReason = 'exit ' + r.status;
  }
  return {
    key: item.key,
    name: item.name,
    group: item.group,
    installed: false,
    version: null,
    cmd: item.cmds.map(function (c) { return c.join(' '); }).join(' / '),
    path: '',
    reason: lastReason
  };
}

// 缓存
let cache = { ts: 0, data: null };

async function probeAll(force) {
  const cfg = readConfig();
  const ttl = cfg.ttlSeconds * 1000;
  if (!force && cache.data && ttl > 0 && (Date.now() - cache.ts) < ttl) {
    return cache.data;
  }
  const started = Date.now();
  const allItems = [];
  CATALOG.forEach(function (g) { g.items.forEach(function (x) { allItems.push(x); }); });
  const probed = await mapLimit(allItems, CONCURRENCY, probeItem);
  const byKey = {};
  probed.forEach(function (p) { byKey[p.key] = p; });
  const groups = CATALOG.map(function (g) {
    return {
      group: g.group,
      label: g.label,
      items: g.items.map(function (item) { return byKey[item.key]; })
    };
  });
  const result = {
    groups: groups,
    flat: probed,
    meta: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      hostname: os.hostname(),
      probedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      fromCache: false
    }
  };
  cache = { ts: Date.now(), data: result };
  return result;
}

function summarize(result) {
  const byGroup = {};
  result.groups.forEach(function (g) {
    const installed = g.items.filter(function (x) { return x.installed; }).length;
    byGroup[g.group] = { label: g.label, total: g.items.length, installed: installed, missing: g.items.length - installed };
  });
  return {
    total: result.flat.length,
    installed: result.flat.filter(function (x) { return x.installed; }).length,
    missing: result.flat.filter(function (x) { return !x.installed; }).length,
    byGroup: byGroup
  };
}

function filterResult(result, opts) {
  opts = opts || {};
  const q = String(opts.query || '').trim().toLowerCase();
  const group = String(opts.group || '').trim();
  const installedOnly = opts.installedOnly === undefined
    ? readConfig().installedOnly
    : opts.installedOnly === true;

  const groups = result.groups.map(function (g) {
    if (group && g.group !== group) return null;
    const items = g.items.filter(function (x) {
      if (installedOnly && !x.installed) return false;
      if (q && (x.name + ' ' + x.key + ' ' + (x.version || '') + ' ' + x.cmd).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    if (!items.length) return null;
    return { group: g.group, label: g.label, items: items };
  }).filter(Boolean);

  const flat = [];
  groups.forEach(function (g) { g.items.forEach(function (x) { flat.push(x); }); });
  return {
    groups: groups,
    flat: flat,
    meta: Object.assign({}, result.meta, { filtered: true }),
    summary: summarize({ groups: groups, flat: flat })
  };
}

function withSummary(result) {
  return {
    groups: result.groups,
    flat: result.flat,
    meta: result.meta,
    summary: summarize(result)
  };
}

// ── handlers ─────────────────────────────────────────────────
const handlers = {
  'hooks.boot': async function () {
    const cfg = readConfig();
    await log('启动：缓存 ' + cfg.ttlSeconds + 's');
    return { ok: true };
  },
  'hooks.pluginEnabled': async function () { return { ok: true }; },
  'hooks.pluginDisabled': async function () { return { ok: true }; },
  'hooks.pluginUninstalled': async function () { return { ok: true }; },

  // 列出（可按类别 / 关键词 / 仅已安装 过滤；force 跳过缓存）
  'tools.env_deps_list': async function (args) {
    const a = args || {};
    const result = await probeAll(a.force === true);
    return Object.assign({ ok: true }, filterResult(result, a));
  },

  // 精确检查指定 key（单个字符串或数组）
  'tools.env_deps_check': async function (args) {
    const a = args || {};
    let keys = [];
    if (typeof a.key === 'string') keys = [a.key];
    else if (Array.isArray(a.keys)) keys = a.keys.map(String);
    else if (Array.isArray(a.names)) keys = a.names.map(String);
    if (!keys.length) keys = ['node', 'python', 'git', 'npm', 'gcc'];
    const result = await probeAll(a.force === true);
    const checked = keys.map(function (k) {
      const hit = result.flat.find(function (x) { return x.key === k || x.name.toLowerCase() === String(k).toLowerCase(); });
      if (hit) return hit;
      const def = BY_KEY[k];
      return {
        key: k, name: def ? def.name : k, group: def ? def.group : 'unknown',
        installed: false, version: null, cmd: def ? def.cmds.map(function (c) { return c.join(' '); }).join(' / ') : '',
        path: '', reason: '目录中无此依赖'
      };
    });
    return {
      ok: true,
      checked: checked,
      installedCount: checked.filter(function (x) { return x.installed; }).length,
      meta: result.meta
    };
  },

  // 强制刷新缓存并重新探测
  'tools.env_deps_refresh': async function () {
    const result = await probeAll(true);
    return Object.assign({ ok: true, message: '已重新探测' }, withSummary(result));
  },

  // 只看统计
  'tools.env_deps_summary': async function (args) {
    const result = await probeAll(args && args.force === true);
    return { ok: true, summary: summarize(result), meta: result.meta };
  },

  // 配置
  'tools.env_deps_configure': async function (args) {
    const cfg = writeConfig(args || {});
    return { ok: true, config: cfg };
  },

  // 设置页
  'ui.status': async function (args) {
    const result = await probeAll(args && args.force === true);
    return Object.assign({ ok: true }, filterResult(result, args || {}), { config: readConfig() });
  },
  'ui.refresh': async function () {
    const result = await probeAll(true);
    return Object.assign({ ok: true }, withSummary(result), { config: readConfig() });
  },
  'ui.setConfig': async function (args) {
    const cfg = writeConfig(args || {});
    const result = await probeAll(true);
    return Object.assign({ ok: true, config: cfg }, withSummary(result));
  },
  'ui.info': async function () {
    return {
      ok: true,
      pluginId: PLUGIN_ID,
      version: '1.1.0',
      author: '惊寒',
      catalogSize: Object.keys(BY_KEY).length,
      groups: CATALOG.map(function (g) { return { group: g.group, label: g.label, count: g.items.length }; }),
      config: readConfig()
    };
  }
};

// ── 宿主请求分发 ────────────────────────────────────────────
const CALL_METHODS = ['tool.invoke', 'hook.invoke', 'ui.invoke'];
const replyOk = function (id, result) { send({ jsonrpc: '2.0', id: id, result: result === undefined ? null : result }); };
const replyErr = function (id, code, message) { send({ jsonrpc: '2.0', id: id, error: { code: code, message: String(message) } }); };

function handleHostRequest(id, method, params) {
  params = params || {};
  let handlerName = params.handler;
  let args = params.args;
  if (CALL_METHODS.indexOf(method) < 0) {
    if (handlers[method]) { handlerName = method; args = params; }
    else return replyErr(id, 'METHOD_UNKNOWN', method);
  }
  const handler = handlers[handlerName];
  if (typeof handler !== 'function') return replyErr(id, 'HANDLER_NOT_FOUND', handlerName || '(空)');
  Promise.resolve()
    .then(function () { return handler(args || {}); })
    .then(function (result) { replyOk(id, result); })
    .catch(function (error) { replyErr(id, 'PLUGIN_ERROR', (error && error.message) || error); });
}

// ── 进程存活兜底 ────────────────────────────────────────────
process.on('uncaughtException', function (error) {
  try { send({ jsonrpc: '2.0', id: 'crash-' + Date.now(), error: { code: 'PLUGIN_UNCAUGHT', message: String((error && error.stack) || error) } }); } catch (e) {}
});
process.on('unhandledRejection', function (reason) {
  try { send({ jsonrpc: '2.0', id: 'reject-' + Date.now(), error: { code: 'PLUGIN_UNHANDLED', message: String((reason && reason.message) || reason) } }); } catch (e) {}
});
const keepAlive = setInterval(function () {}, 1 << 30);
keepAlive.unref && keepAlive.unref();

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', function (line) {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch (e) { return; }
  try {
    if (message.method && message.id !== undefined) {
      handleHostRequest(message.id, message.method, message.params || {});
    } else if (message.id !== undefined) {
      handleHostResponse(message.id, message);
    }
  } catch (error) {
    if (message && message.id !== undefined) replyErr(message.id, 'PLUGIN_ERROR', (error && error.message) || error);
  }
});
rl.on('close', function () { process.exit(0); });

module.exports = { handlers, probeAll, summarize, CATALOG, BY_KEY };
