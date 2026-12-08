"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/@jieapi/plugin-sdk/dist/index.js
var require_dist = __commonJS({
  "node_modules/@jieapi/plugin-sdk/dist/index.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.hostCall = hostCall2;
    exports2.emit = emit;
    exports2.log = log2;
    exports2.definePlugin = definePlugin2;
    var readline_1 = require("readline");
    var SUPPORTED_METHODS = /* @__PURE__ */ new Set(["tool.invoke", "hook.invoke", "ui.invoke"]);
    var pending = /* @__PURE__ */ new Map();
    var hostSeq = 0;
    var started = false;
    function send(message) {
      process.stdout.write(JSON.stringify(message) + "\n");
    }
    function errorMessage(error) {
      return String((error === null || error === void 0 ? void 0 : error.message) || error);
    }
    function errorCode(error) {
      const code = error === null || error === void 0 ? void 0 : error.code;
      return typeof code === "string" && code ? code : "PLUGIN_ERROR";
    }
    function hostCall2(method, params) {
      const id = "host-" + ++hostSeq;
      return new Promise((resolve, reject) => {
        pending.set(id, {
          resolve: (value) => resolve(value),
          reject
        });
        send({ jsonrpc: "2.0", id, method, params: params !== null && params !== void 0 ? params : {} });
      });
    }
    function emit(name, payload = null) {
      send({ jsonrpc: "2.0", method: "plugin.event", params: { name, payload } });
    }
    function log2(message) {
      process.stderr.write("[plugin] " + message + "\n");
    }
    function handleRequest(id, method, params, handlers2) {
      if (!SUPPORTED_METHODS.has(method)) {
        send({ jsonrpc: "2.0", id, error: { code: "METHOD_UNKNOWN", message: method } });
        return;
      }
      const name = typeof params.handler === "string" ? params.handler : "";
      const handler = handlers2[name];
      if (typeof handler !== "function") {
        send({ jsonrpc: "2.0", id, error: { code: "HANDLER_NOT_FOUND", message: name } });
        return;
      }
      Promise.resolve().then(() => {
        var _a;
        return handler((_a = params.args) !== null && _a !== void 0 ? _a : {});
      }).then((result) => send({ jsonrpc: "2.0", id, result: result === void 0 ? null : result })).catch((error) => send({
        jsonrpc: "2.0",
        id,
        error: { code: errorCode(error), message: errorMessage(error) }
      }));
    }
    function handleResponse(message) {
      const id = String(message.id);
      const waiter = pending.get(id);
      if (!waiter)
        return;
      pending.delete(id);
      if (message.error) {
        const error = new Error(message.error.message || "host error");
        error.code = message.error.code || "HOST_ERROR";
        waiter.reject(error);
      } else {
        waiter.resolve(message.result === void 0 ? null : message.result);
      }
    }
    function definePlugin2(definition) {
      if (started)
        throw new Error("definePlugin \u53EA\u80FD\u8C03\u7528\u4E00\u6B21");
      started = true;
      const handlers2 = definition.handlers;
      (0, readline_1.createInterface)({ input: process.stdin }).on("line", (line) => {
        var _a;
        if (!line.trim())
          return;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (message.method && message.id !== void 0) {
          handleRequest(message.id, message.method, (_a = message.params) !== null && _a !== void 0 ? _a : {}, handlers2);
        } else if (message.method) {
          return;
        } else if (message.id !== void 0) {
          handleResponse(message);
        }
      });
    }
  }
});

// src/index.ts
var import_plugin_sdk2 = __toESM(require_dist());

// src/lib/binary.ts
var import_node_child_process = require("node:child_process");
var import_promises2 = __toESM(require("node:fs/promises"));
var import_node_fs2 = __toESM(require("node:fs"));
var import_node_path3 = __toESM(require("node:path"));
var import_node_stream = require("node:stream");

// src/lib/env.ts
var import_node_os = __toESM(require("node:os"));
var import_node_path = __toESM(require("node:path"));
var import_node_fs = __toESM(require("node:fs"));
var HOME = import_node_os.default.homedir();
var ROOT = process.env.AICODE_DATA_DIR || import_node_path.default.join(HOME, ".aicode", "plugins", "data", "jieapi.cpa-gateway");
var BIN_DIR = import_node_path.default.join(ROOT, "bin");
var BIN = import_node_path.default.join(BIN_DIR, "cli-proxy-api");
var CFG = import_node_path.default.join(ROOT, "config.yaml");
var STATE_DIR = import_node_path.default.join(ROOT, "state");
var SETTINGS_FILE = import_node_path.default.join(ROOT, "settings.json");
var LOG_FILE = import_node_path.default.join(ROOT, "cpa.log");
var AUTH_DIR = import_node_path.default.join(ROOT, "auth");
var PORT = 18913;
var PROVIDER_ID = "cpa";
var RELEASES_API = "https://api.github.com/repos/router-for-me/CLIProxyAPI/releases/latest";
function log(message) {
  process.stderr.write("[cpa-gateway] " + message + "\n");
}
function appendLog(line) {
  try {
    import_node_fs.default.appendFileSync(LOG_FILE, line.endsWith("\n") ? line : line + "\n");
  } catch {
  }
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + " KB";
  return bytes + " B";
}
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function errorText(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

// src/lib/settings.ts
var import_node_crypto = __toESM(require("node:crypto"));
var import_promises = __toESM(require("node:fs/promises"));
var import_node_path2 = __toESM(require("node:path"));
var DEFAULT_SETTINGS = {
  version: "",
  resolvedVersion: "",
  apiKey: "",
  managementKey: "",
  autoStart: true,
  ghProxy: false
};
async function ensureDirs() {
  const dirs = [ROOT, import_node_path2.default.join(ROOT, "bin"), STATE_DIR, AUTH_DIR];
  for (const dir of dirs) {
    await import_promises.default.mkdir(dir, { recursive: true });
  }
}
async function loadSettings() {
  try {
    const raw = await import_promises.default.readFile(SETTINGS_FILE, "utf8");
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  if (!next.apiKey) next.apiKey = "sk-cpa-" + import_node_crypto.default.randomBytes(18).toString("hex");
  if (!next.managementKey) next.managementKey = "mgmt-" + import_node_crypto.default.randomBytes(18).toString("hex");
  if (typeof next.version !== "string") next.version = "";
  next.version = next.version.trim();
  if (next.version && !/^\d+\.\d+\.\d+$/.test(next.version)) next.version = "";
  next.autoStart = next.autoStart !== false;
  next.ghProxy = next.ghProxy === true;
  await ensureDirs();
  await import_promises.default.writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2), "utf8");
  return next;
}
async function ensureKeys() {
  const settings = await loadSettings();
  if (settings.apiKey && settings.managementKey) return settings;
  return saveSettings({});
}
function renderConfig(settings) {
  const kvPath = import_node_path2.default.join(STATE_DIR, "kv.db");
  return [
    "config-version: 8",
    "server:",
    '  host: "127.0.0.1"',
    "  port: " + PORT,
    "  kv-store:",
    '    path: "' + kvPath + '"',
    "management:",
    "  allow-remote: false",
    '  secret-key: "' + settings.managementKey + '"',
    "access:",
    "  api-keys:",
    '    - "' + settings.apiKey + '"',
    "oauth:",
    '  auth-dir: "' + AUTH_DIR + '"',
    ""
  ].join("\n");
}

// src/state.ts
var rt = {
  child: null,
  desiredRunning: false,
  restartAttempts: 0,
  preparing: false,
  phase: "idle",
  lastError: null,
  currentApiKey: "",
  models: [],
  modelsAt: 0,
  download: null
};

// src/lib/binary.ts
function runCapture(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let proc;
    try {
      proc = (0, import_node_child_process.spawn)(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: errorText(error) });
      return;
    }
    const timer = setTimeout(() => {
      if (!settled) {
        try {
          proc?.kill("SIGKILL");
        } catch {
        }
      }
    }, Math.max(1e3, timeoutMs));
    proc.stdout?.on("data", (chunk) => {
      if (stdout.length < 65536) stdout += chunk.toString("utf8");
    });
    proc.stderr?.on("data", (chunk) => {
      if (stderr.length < 65536) stderr += chunk.toString("utf8");
    });
    proc.on("error", (error) => {
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: errorText(error) });
    });
    proc.on("close", (code) => {
      settled = true;
      clearTimeout(timer);
      resolve({ code: code === null ? -1 : code, stdout, stderr });
    });
  });
}
var binCache = null;
async function binaryInfo() {
  let key = "";
  try {
    const stat = await import_promises2.default.stat(BIN);
    key = `${stat.size}:${stat.mtimeMs}`;
  } catch {
    binCache = null;
    return { exists: false, version: null };
  }
  if (binCache && binCache.key === key) return binCache.info;
  const result = await runCapture(BIN, ["-h"], 2e4);
  const match = /CLIProxyAPI Version: ([^,\s]+)/.exec(result.stdout);
  const info = { exists: true, version: match ? match[1] : null };
  binCache = { key, info };
  return info;
}
function assetName(version) {
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "amd64" : process.arch;
  return `CLIProxyAPI_${version}_linux_${arch}_no-plugin.tar.gz`;
}
var MIRRORS = ["https://ghfast.top/", "https://gh-proxy.com/"];
async function pickMirror(original) {
  for (const prefix of MIRRORS) {
    try {
      const res = await fetch(prefix + original, {
        headers: { Range: "bytes=0-0" },
        redirect: "follow",
        signal: AbortSignal.timeout(6e3)
      });
      const ok = res.ok || res.status === 206;
      try {
        await res.body?.cancel();
      } catch {
      }
      if (ok) {
        appendLog("\u4F7F\u7528\u52A0\u901F\u955C\u50CF " + prefix);
        return prefix + original;
      }
    } catch {
    }
  }
  appendLog("\u52A0\u901F\u955C\u50CF\u5747\u4E0D\u53EF\u7528\uFF0C\u56DE\u9000\u76F4\u8FDE");
  return original;
}
function releaseUrl(version) {
  const original = `https://github.com/router-for-me/CLIProxyAPI/releases/download/v${version}/${assetName(version)}`;
  return original;
}
async function fetchLatestVersion() {
  const result = await runCapture(
    "curl",
    ["-fsSL", "-m", "25", "-H", "Accept: application/vnd.github+json", RELEASES_API],
    4e4
  );
  if (result.code !== 0) {
    throw new Error(`\u83B7\u53D6\u6700\u65B0\u7248\u672C\u5931\u8D25\uFF08curl ${result.code}\uFF09\uFF1A${result.stderr.trim()}`);
  }
  let tag = "";
  try {
    const parsed = JSON.parse(result.stdout);
    tag = parsed.tag_name ? String(parsed.tag_name) : "";
  } catch {
    throw new Error("GitHub API \u54CD\u5E94\u89E3\u6790\u5931\u8D25");
  }
  const version = tag.replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error("\u65E0\u6CD5\u8BC6\u522B release \u7248\u672C\u53F7\uFF1A" + (tag || "(\u7A7A)"));
  }
  return version;
}
function progressLine(state) {
  const pct = state.total ? Math.round(state.received / state.total * 100) : null;
  const size = formatBytes(state.received) + (state.total ? " / " + formatBytes(state.total) : "");
  const speed = state.speed > 0 ? ` \xB7 ${formatBytes(state.speed)}/s` : "";
  return `\u4E0B\u8F7D ${size}${pct === null ? "" : ` (${pct}%)`}${speed}`;
}
var MAX_ATTEMPTS = 6;
var IDLE_TIMEOUT_MS = 3e4;
async function downloadTo(url, dest) {
  let received = 0;
  try {
    const stat = await import_promises2.default.stat(dest);
    received = stat.size;
  } catch {
    received = 0;
  }
  if (received > 0) {
    appendLog(`\u68C0\u6D4B\u5230\u672A\u5B8C\u6210\u7684\u4E0B\u8F7D\uFF08${formatBytes(received)}\uFF09\uFF0C\u5C1D\u8BD5\u7EED\u4F20`);
  }
  rt.download = { received, total: 0, speed: 0 };
  appendLog("=== \u4E0B\u8F7D " + url + " ===");
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const headers = {};
    if (received > 0) headers.Range = `bytes=${received}-`;
    const controller = new AbortController();
    let idle = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers, redirect: "follow", signal: controller.signal });
      if (res.status === 416) {
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }
      const rangeTotal = res.headers.get("content-range")?.split("/")[1];
      const total = Number(rangeTotal || res.headers.get("content-length") || 0);
      if (total > 0) rt.download.total = total;
      const out = import_node_fs2.default.createWriteStream(dest, { flags: received > 0 ? "a" : "w" });
      let lastTick = Date.now();
      let lastBytes = received;
      let lastLog = 0;
      try {
        for await (const chunk of import_node_stream.Readable.fromWeb(res.body)) {
          const buf = chunk;
          if (!out.write(buf)) {
            await new Promise((resolve) => out.once("drain", () => resolve()));
          }
          received += buf.length;
          idle.refresh();
          const state = rt.download;
          state.received = received;
          const now = Date.now();
          if (now - lastTick >= 500) {
            state.speed = (received - lastBytes) / ((now - lastTick) / 1e3);
            lastBytes = received;
            lastTick = now;
          }
          if (now - lastLog >= 1e3) {
            lastLog = now;
            appendLog(progressLine(state));
          }
        }
      } finally {
        await new Promise((resolve) => out.end(() => resolve()));
      }
      if (rt.download.total > 0 && received < rt.download.total) {
        throw new Error(`\u8FDE\u63A5\u63D0\u524D\u7ED3\u675F\uFF08${formatBytes(received)} / ${formatBytes(rt.download.total)}\uFF09`);
      }
      appendLog(progressLine(rt.download) + " \u5B8C\u6210");
      return;
    } catch (error) {
      const text = errorText(error);
      appendLog(`\u4E0B\u8F7D\u4E2D\u65AD\uFF08\u7B2C ${attempt}/${MAX_ATTEMPTS} \u6B21\uFF09\uFF1A${text}\uFF0C\u5DF2\u4E0B\u8F7D ${formatBytes(received)}`);
      if (attempt === MAX_ATTEMPTS) {
        throw new Error(`\u4E0B\u8F7D\u5931\u8D25\uFF1A${text}\uFF08\u91CD\u8BD5 ${MAX_ATTEMPTS} \u6B21\uFF0C\u5DF2\u4E0B\u8F7D ${formatBytes(received)}\uFF09`);
      }
      await delay(1500 * attempt);
    } finally {
      clearTimeout(idle);
    }
  }
}
async function prepareBinary(force) {
  const settings = await loadSettings();
  const before = await binaryInfo();
  if (before.exists && !force) {
    return {
      ok: true,
      skipped: true,
      version: before.version,
      path: BIN,
      message: "\u5DF2\u5B58\u5728\uFF0C\u8DF3\u8FC7\u4E0B\u8F7D"
    };
  }
  await ensureDirs();
  rt.phase = "downloading";
  rt.lastError = null;
  rt.download = null;
  const version = settings.version || settings.resolvedVersion || await fetchLatestVersion();
  const asset = assetName(version);
  const original = releaseUrl(version);
  const url = settings.ghProxy ? await pickMirror(original) : original;
  const tmp = import_node_path3.default.join(STATE_DIR, asset);
  log("downloading " + url);
  try {
    await downloadTo(url, tmp);
  } catch (error) {
    rt.phase = "error";
    rt.lastError = "\u4E0B\u8F7D\u5931\u8D25\uFF1A" + errorText(error);
    rt.download = null;
    throw new Error(rt.lastError);
  }
  rt.phase = "extracting";
  const unpack = await runCapture("tar", ["-xzf", tmp, "-C", BIN_DIR, "cli-proxy-api"], 18e4);
  if (unpack.code !== 0) {
    rt.phase = "error";
    rt.lastError = `\u89E3\u538B\u5931\u8D25\uFF08tar ${unpack.code}\uFF09\uFF1A${unpack.stderr.trim()}`;
    throw new Error(rt.lastError);
  }
  await import_promises2.default.chmod(BIN, 493);
  await import_promises2.default.unlink(tmp).catch(() => void 0);
  const after = await binaryInfo();
  if (!after.exists) {
    rt.phase = "error";
    rt.lastError = "\u89E3\u538B\u5B8C\u6210\u4F46\u672A\u627E\u5230\u53EF\u6267\u884C\u6587\u4EF6";
    throw new Error(rt.lastError);
  }
  rt.phase = "stopped";
  rt.download = null;
  await saveSettings({ resolvedVersion: version });
  log("binary ready, version=" + after.version);
  return { ok: true, version: after.version, path: BIN, asset };
}
async function kickPrepare(force) {
  if (rt.preparing) return { started: false, phase: rt.phase, message: "\u6B63\u5728\u51C6\u5907\u4E2D\uFF0C\u7A0D\u7B49" };
  const info = await binaryInfo();
  if (info.exists && !force) {
    return {
      started: false,
      skipped: true,
      phase: rt.phase,
      version: info.version,
      path: BIN
    };
  }
  rt.preparing = true;
  rt.phase = "downloading";
  rt.lastError = null;
  void prepareBinary(force).catch((error) => {
    rt.lastError = errorText(error);
    if (rt.phase !== "stopped") rt.phase = "error";
    log("prepare failed: " + rt.lastError);
  }).finally(() => {
    rt.preparing = false;
  });
  const settings = await loadSettings();
  return { started: true, phase: "downloading", version: settings.version || "latest" };
}

// src/lib/service.ts
var import_node_child_process2 = require("node:child_process");
var import_node_fs3 = __toESM(require("node:fs"));
var import_promises3 = __toESM(require("node:fs/promises"));
var import_node_http = __toESM(require("node:http"));
var import_node_net = __toESM(require("node:net"));
var import_plugin_sdk = __toESM(require_dist());
var MODEL_CACHE_TTL = 6e4;
function probe(timeoutMs) {
  return new Promise((resolve) => {
    const headers = {};
    if (rt.currentApiKey) headers.Authorization = "Bearer " + rt.currentApiKey;
    const req = import_node_http.default.request(
      { host: "127.0.0.1", port: PORT, path: "/v1/models", method: "GET", headers, timeout: timeoutMs },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          if (body.length < 262144) body += chunk;
        });
        res.on("end", () => {
          let models = [];
          try {
            const parsed = JSON.parse(body);
            if (Array.isArray(parsed.data)) {
              models = parsed.data.map((item) => item?.id).filter((id) => typeof id === "string");
            }
          } catch {
          }
          resolve({ ok: res.statusCode === 200, status: res.statusCode ?? 0, models });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("health probe timeout")));
    req.on("error", (error) => resolve({ ok: false, status: 0, models: [], error: errorText(error) }));
    req.end();
  });
}
function probeTcp(timeoutMs) {
  return new Promise((resolve) => {
    const socket = import_node_net.default.connect({ host: "127.0.0.1", port: PORT });
    let settled = false;
    const finish = (ok, error = null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, error });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false, "timeout"));
    socket.once("error", (error) => finish(false, errorText(error)));
  });
}
async function fetchModels(force) {
  if (!force && Date.now() - rt.modelsAt < MODEL_CACHE_TTL) return rt.models;
  const result = await probe(3e3);
  if (result.ok || result.status === 401 || result.status === 403) {
    rt.models = result.models;
    rt.modelsAt = Date.now();
  }
  return rt.models;
}
async function countAuths() {
  try {
    const names = await import_promises3.default.readdir(AUTH_DIR);
    return names.filter((name) => name.endsWith(".json")).length;
  } catch {
    return 0;
  }
}
async function tailLog(maxBytes) {
  try {
    const stat = await import_promises3.default.stat(LOG_FILE);
    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    if (length <= 0) return "";
    const handle = await import_promises3.default.open(LOG_FILE, "r");
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    await handle.close();
    return buffer.toString("utf8");
  } catch {
    return "";
  }
}
async function syncProviderKey(apiKey) {
  try {
    await (0, import_plugin_sdk.hostCall)("host.providers.setApiKey", { providerId: PROVIDER_ID, apiKey });
    return true;
  } catch (error) {
    log("setApiKey failed: " + errorText(error));
    return false;
  }
}
async function writeConfigIfNeeded(settings) {
  let existing = "";
  try {
    existing = await import_promises3.default.readFile(CFG, "utf8");
  } catch {
    existing = "";
  }
  if (existing && existing.includes('"' + settings.apiKey + '"')) return false;
  await import_promises3.default.writeFile(CFG, renderConfig(settings), "utf8");
  return true;
}
async function statusPayload() {
  const settings = await loadSettings();
  const info = await binaryInfo();
  const running = !!(rt.child && rt.child.exitCode === null);
  let models = rt.models;
  let health = null;
  if (running) {
    const tcp = await probeTcp(1500);
    health = tcp.ok ? "ok" : tcp.error || "unreachable";
    if (tcp.ok) models = await fetchModels(false);
    else {
      rt.models = [];
      rt.modelsAt = 0;
    }
  }
  const state = running ? rt.phase === "starting" ? "starting" : "running" : rt.phase === "error" ? "error" : rt.phase === "downloading" || rt.phase === "extracting" ? rt.phase : "stopped";
  return {
    state,
    phase: rt.phase,
    running,
    pid: running ? rt.child?.pid ?? null : null,
    port: PORT,
    baseUrl: `http://127.0.0.1:${PORT}/v1`,
    binary: { exists: info.exists, version: info.version, path: BIN },
    configPath: CFG,
    apiKey: settings.apiKey || null,
    managementKey: settings.managementKey || null,
    panelUrl: `http://127.0.0.1:${PORT}/management.html`,
    targetVersion: settings.version || "",
    resolvedVersion: settings.resolvedVersion || info.version || "",
    autoStart: settings.autoStart,
    ghProxy: settings.ghProxy,
    authDir: AUTH_DIR,
    authCount: await countAuths(),
    modelCount: models.length,
    models: models.slice(0, 20),
    health,
    lastError: rt.lastError,
    logTail: await tailLog(6e3),
    download: rt.download ? {
      received: rt.download.received,
      total: rt.download.total,
      percent: rt.download.total ? Math.round(rt.download.received / rt.download.total * 100) : null,
      speed: rt.download.speed
    } : null
  };
}
async function startService() {
  if (rt.child && rt.child.exitCode === null) {
    return { ok: true, alreadyRunning: true, status: await statusPayload() };
  }
  const info = await binaryInfo();
  if (!info.exists) {
    rt.phase = "stopped";
    throw new Error("\u4E8C\u8FDB\u5236\u8FD8\u6CA1\u51C6\u5907\u597D\uFF1A\u5148\u70B9\u300C\u4E0B\u8F7D\u300D");
  }
  await ensureDirs();
  const settings = await ensureKeys();
  rt.currentApiKey = settings.apiKey;
  const wroteConfig = await writeConfigIfNeeded(settings);
  log("config.yaml " + (wroteConfig ? "\u5DF2\u5199\u5165" : "\u6CBF\u7528\u73B0\u6709"));
  rt.desiredRunning = true;
  rt.restartAttempts = 0;
  rt.phase = "starting";
  rt.lastError = null;
  const logFd = import_node_fs3.default.openSync(LOG_FILE, "a");
  import_node_fs3.default.writeSync(logFd, "\n=== start " + (/* @__PURE__ */ new Date()).toISOString() + " ===\n");
  const child = (0, import_node_child_process2.spawn)(BIN, ["-config", CFG], { cwd: ROOT, stdio: ["ignore", logFd, logFd] });
  rt.child = child;
  child.on("error", (error) => {
    rt.lastError = "\u542F\u52A8\u5931\u8D25\uFF1A" + errorText(error);
    rt.phase = "error";
    log(rt.lastError);
  });
  child.on("exit", (code) => {
    log(`service exited code=${code}`);
    rt.child = null;
    if (rt.phase !== "stopped") rt.phase = code === 0 ? "stopped" : "error";
    try {
      import_node_fs3.default.closeSync(logFd);
    } catch {
    }
    if (rt.desiredRunning && rt.restartAttempts < 3) {
      rt.restartAttempts += 1;
      rt.lastError = `\u670D\u52A1\u9000\u51FA\uFF08code=${code}\uFF09\uFF0C3 \u79D2\u540E\u7B2C ${rt.restartAttempts} \u6B21\u81EA\u52A8\u91CD\u542F`;
      setTimeout(() => {
        if (rt.desiredRunning) {
          void startService().catch((error) => {
            rt.lastError = errorText(error);
          });
        }
      }, 3e3);
    }
  });
  const deadline = Date.now() + 2e4;
  let ready = false;
  while (Date.now() < deadline) {
    await delay(600);
    const result = await probe(2e3);
    if (result.ok) {
      ready = true;
      break;
    }
  }
  if (!ready) {
    rt.phase = "error";
    rt.lastError = "\u670D\u52A1 20 \u79D2\u5185\u672A\u5C31\u7EEA";
    throw new Error(rt.lastError);
  }
  if (!rt.child || rt.child.exitCode !== null) {
    rt.phase = "error";
    rt.lastError = `\u7AEF\u53E3 ${PORT} \u5DF2\u88AB\u5176\u5B83 CLIProxyAPI \u5B9E\u4F8B\u5360\u7528\uFF08\u672C\u63D2\u4EF6\u8FDB\u7A0B\u5DF2\u9000\u51FA\uFF09\uFF0C\u5148\u505C\u6389\u90A3\u4E2A\u5B9E\u4F8B`;
    throw new Error(rt.lastError);
  }
  rt.phase = "running";
  rt.restartAttempts = 0;
  await fetchModels(true);
  const keySynced = await syncProviderKey(settings.apiKey);
  log(`service ready on :${PORT}, models=${rt.models.length}, keySynced=${keySynced}`);
  return { ok: true, status: await statusPayload() };
}
async function stopService() {
  rt.desiredRunning = false;
  rt.models = [];
  rt.modelsAt = 0;
  const child = rt.child;
  if (!child) {
    rt.phase = "stopped";
    return { ok: true, status: await statusPayload() };
  }
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    child.once("exit", finish);
    try {
      child.kill("SIGTERM");
    } catch {
    }
    setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
      }
      finish();
    }, 4e3);
  });
  rt.child = null;
  rt.phase = "stopped";
  return { ok: true, status: await statusPayload() };
}
async function restartService() {
  await stopService();
  await delay(400);
  return startService();
}

// src/index.ts
process.on("uncaughtException", (error) => {
  process.stderr.write("[cpa-gateway] uncaught: " + String(error?.stack || error) + "\n");
});
process.on("unhandledRejection", (error) => {
  process.stderr.write("[cpa-gateway] unhandled: " + String(error?.message || error) + "\n");
});
var handlers = {
  /** App 主进程启动完成：按 autoStart 拉起网关 */
  "hooks.boot": async () => {
    const settings = await ensureKeys();
    rt.currentApiKey = settings.apiKey;
    await syncProviderKey(settings.apiKey);
    const info = await binaryInfo();
    if (!info.exists) {
      rt.phase = "stopped";
      return { logs: ["\u4E8C\u8FDB\u5236\u7F3A\u5931\uFF0C\u8DF3\u8FC7\u81EA\u542F\u52A8\uFF1B\u8BF7\u5728\u63D2\u4EF6\u9875\u70B9\u300C\u4E0B\u8F7D\u300D"] };
    }
    if (!settings.autoStart) return { logs: ["autoStart \u5DF2\u5173\u95ED\uFF0C\u8DF3\u8FC7\u81EA\u542F\u52A8"] };
    try {
      await startService();
      return { logs: ["\u5DF2\u968F App \u542F\u52A8\u62C9\u8D77\u7F51\u5173"] };
    } catch (error) {
      return { logs: ["\u81EA\u542F\u52A8\u5931\u8D25\uFF1A" + String(error?.message || error)] };
    }
  },
  "tools.status": async () => statusPayload(),
  "tools.restart": async () => restartService(),
  "tools.prepare": async (args) => kickPrepare(args?.force === true),
  "ui.status": async () => statusPayload(),
  "ui.start": async () => startService(),
  "ui.stop": async () => stopService(),
  "ui.restart": async () => restartService(),
  "ui.prepare": async (args) => kickPrepare(args?.force === true),
  "ui.save": async (args) => {
    await saveSettings({
      version: typeof args?.version === "string" ? args.version : void 0,
      ghProxy: args?.ghProxy === void 0 ? void 0 : args.ghProxy === true,
      autoStart: args?.autoStart === void 0 ? void 0 : args.autoStart === true
    });
    return statusPayload();
  },
  "ui.syncKey": async () => {
    const settings = await ensureKeys();
    await syncProviderKey(settings.apiKey);
    return statusPayload();
  }
};
(0, import_plugin_sdk2.definePlugin)({ handlers });
