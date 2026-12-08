'use strict';

/**
 * 用 WebView 登录后拿到的 cookie 会话，走 github.com 的网页接口自动创建 PAT。
 *
 * GitHub API 只认 token，不认 cookie；但用户已经在内置 WebView 里登录了，
 * 就可以复用这个会话提交「创建 Token」表单，免去手动复制粘贴。
 *
 * 表单字段随 GitHub 改版会变，所以这里抓取页面上全部 hidden input 原样提交，
 * 只额外补上描述与 scope，避免硬编码字段名失效。
 */

const https = require('https');
const { URL } = require('url');

const UA =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function cookieHeader(cookies) {
  if (!cookies) return '';
  if (typeof cookies === 'string') return cookies;
  return Object.keys(cookies)
    .map((key) => {
      const value = cookies[key];
      if (value == null) return '';
      // 兼容 {name: {value}} 与 {name: "value"} 两种形态
      const v = typeof value === 'object' ? value.value : value;
      return v == null ? '' : `${key}=${v}`;
    })
    .filter(Boolean)
    .join('; ');
}

function request(options) {
  const target = new URL(options.url);
  const headers = Object.assign(
    {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    options.headers || {},
  );
  const body = options.body == null ? null : Buffer.from(options.body, 'utf8');
  if (body) headers['Content-Length'] = String(body.length);

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        path: target.pathname + target.search,
        method: options.method || 'GET',
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.setTimeout(options.timeout || 25000, () => req.destroy(new Error('请求 GitHub 超时')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function requestWithRedirects(options, maxHops) {
  let current = options;
  let res = await request(current);
  let hops = 0;
  const chain = [current.url];
  while (res.status >= 300 && res.status < 400 && res.headers.location && hops < (maxHops || 6)) {
    hops += 1;
    const nextUrl = new URL(res.headers.location, current.url).toString();
    chain.push(nextUrl);
    const headers = Object.assign({}, current.headers);
    delete headers['Content-Type'];
    delete headers['Content-Length'];
    current = Object.assign({}, current, { url: nextUrl, method: 'GET', body: null, headers });
    res = await request(current);
  }
  res.chain = chain;
  return res;
}

function htmlDecode(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

// 抓取表单里所有 hidden input，原样回填
function extractHiddenInputs(html, formActionHint) {
  const fields = [];
  const formRe = formActionHint
    ? new RegExp(`<form[^>]*action="[^"]*${formActionHint}[^"]*"[\\s\\S]*?</form>`, 'i')
    : null;
  const scope = formRe ? (html.match(formRe) || [html])[0] : html;

  const inputRe = /<input\b[^>]*>/gi;
  let match;
  while ((match = inputRe.exec(scope))) {
    const tag = match[0];
    if (!/type="hidden"/i.test(tag)) continue;
    const name = (tag.match(/name="([^"]*)"/i) || [])[1];
    const value = (tag.match(/value="([^"]*)"/i) || [])[1];
    if (!name) continue;
    fields.push([htmlDecode(name), htmlDecode(value || '')]);
  }
  return fields;
}

function findToken(text) {
  const match = String(text || '').match(/gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/);
  return match ? match[0] : '';
}

function looksLikeLoginPage(html) {
  return /<title>[^<]*Sign in to GitHub/i.test(html) || /name="login"/.test(html) && /name="password"/.test(html);
}

/**
 * 在已登录的会话里自动创建一个 classic PAT。
 * @param {object} options { cookies, scopes, description, note }
 */
async function createPersonalAccessToken(options) {
  const cookies = cookieHeader(options.cookies);
  if (!cookies) {
    const error = new Error('没有拿到 GitHub 登录会话（cookie），无法自动创建 Token。');
    error.code = 'NO_SESSION';
    throw error;
  }
  const scopes = options.scopes || ['repo', 'read:org', 'read:user', 'notifications'];
  const description = options.description || 'Nox GitHub MCP';
  const formUrl = `https://github.com/settings/tokens/new?scopes=${encodeURIComponent(
    scopes.join(','),
  )}&description=${encodeURIComponent(description)}`;

  const page = await requestWithRedirects({ url: formUrl, headers: { Cookie: cookies } });
  const endedAtLogin = (page.chain || []).some((u) => /\/login|\/session/.test(u));

  // 会话缺失时 GitHub 会把请求重定向到登录页
  if (endedAtLogin || looksLikeLoginPage(page.body)) {
    const error = new Error('内置登录页的会话没有被取到（GitHub 将请求重定向到登录页）。请在页面里手动生成 Token 后点「从剪贴板导入 Token」。');
    error.code = 'SESSION_EXPIRED';
    throw error;
  }
  if (page.status !== 200) {
    const error = new Error(`打开 Token 创建页失败（HTTP ${page.status}）`);
    error.code = 'TOKEN_PAGE_FAILED';
    throw error;
  }

  const hidden = extractHiddenInputs(page.body, 'tokens');
  const hasAuthToken = hidden.some(([name]) => name === 'authenticity_token');
  if (!hasAuthToken) {
    const error = new Error('Token 创建页里没找到 authenticity_token，GitHub 页面结构可能已变化。');
    error.code = 'NO_AUTH_TOKEN';
    throw error;
  }

  const form = hidden.slice();
  scopes.forEach((scope) => form.push(['oauth_access[scopes][]', scope]));

  const body = form
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const created = await requestWithRedirects({
    url: 'https://github.com/settings/tokens',
    method: 'POST',
    headers: {
      Cookie: cookies,
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: formUrl,
      Origin: 'https://github.com',
    },
    body,
  });

  const token = findToken(created.body) || findToken(page.body);
  if (token) {
    return { token, scopes, description, method: 'webview' };
  }

  // 常见拦截：sudo 模式要求再次输入密码，或要求 2FA
  const needsPassword = /sudo|confirm your password|re-enter your password/i.test(created.body);
  const message = needsPassword
    ? 'GitHub 要求再次确认密码（sudo 模式），无法自动创建 Token。请在打开的页面里手动生成，复制后点「从剪贴板登录」。'
    : `自动创建 Token 失败（HTTP ${created.status}），请在页面里手动生成，复制后点「从剪贴板登录」。`;
  const error = new Error(message);
  error.code = needsPassword ? 'SUDO_REQUIRED' : 'CREATE_FAILED';
  throw error;
}

async function getSessionLogin(cookies) {
  const res = await requestWithRedirects({
    url: 'https://github.com/',
    headers: { Cookie: cookieHeader(cookies) },
  });
  const match = res.body.match(/"currentUserLogin":"([^"]+)"/) || res.body.match(/data-login="([^"]+)"/);
  return match ? match[1] : '';
}

module.exports = { createPersonalAccessToken, getSessionLogin, findToken, cookieHeader, extractHiddenInputs };
