'use strict';

(() => {
  const enabled = $('ciAuto'), time = $('ciTime');
  let state, busy = false, timer, request = 0;
  const read = () => ({ enabled: enabled.checked, time: time.value });
  const dirty = () => state && Object.entries(read()).some(([k, v]) => state[k] !== v);
  const stamp = date => new Date(date + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
  function notice(message = '', error = true) {
    const node = $('ciNotice');
    node.textContent = message;
    node.hidden = !message;
    node.style.color = error ? 'var(--bad)' : 'var(--ok)';
  }
  function controls() {
    const locked = busy || !state || state.running;
    const tried = state && state.last?.day === state.day;
    enabled.disabled = locked;
    time.disabled = locked || !enabled.checked;
    $('ciSave').disabled = locked || !dirty();
    $('ciNow').disabled = locked || state.done || dirty();
    $('ciNow').textContent = state?.running ? '签到中…' : state?.done ? '今日已签' : tried ? '重新签到' : '立即签到';
    const list = (state && state.availableAccounts) || [];
    $('ciHint').textContent = (list.length
      ? '可用凭据 ' + list.length + ' 个：' + list.map(a => a.label + '（' + a.tokenPreview + '）').join('、') + '。签到时依次为每个账号调用官方接口，不打开应用或浏览器。'
      : '尚未导入豆包登录 Cookie，请先在下方「导入凭据」导入。');
    const timing = tried ? '今天已有记录，明天再自动尝试。' : '错过时间会在当天补跑。';
    $('ciPlan').textContent = (dirty() ? '更改尚未保存。' : '') + (enabled.checked
      ? '北京时间 ' + (time.value || '—') + ' 后，AiVerse 在前台时自动尝试一次。' + timing
      : '开启后按北京时间执行，仅在 AiVerse 前台触发。');
  }
  function render(next, syncForm) {
    if (!next?.ok || !next.day) throw new Error(next?.error || '未读到签到设置');
    if (syncForm || !state || !dirty()) {
      time.value = next.time;
      enabled.checked = next.enabled;
    }
    state = next;
    $('ciDate').textContent = next.day + ' 北京时间';
    const last = next.last;
    const failed = last && last.day === next.day && !next.done;
    $('ciPill').textContent = next.running ? '进行中' : next.done ? '已签到' : failed ? '待核对' : '未记录';
    $('ciPill').className = 'pill ' + (next.done ? 'ok' : next.running || failed ? 'warn' : 'off');
    $('ciMessage').textContent = next.summary;
    $('ciLast').textContent = last ? [stamp(last.at), last.auto ? '定时' : '手动',
      last.day !== next.day ? last.message : ''].filter(Boolean).join(' · ') : '';
    const rows = next.accounts || [];
    $('ciAccounts').innerHTML = rows.map(r => '<div class="sub"><b>' + escapeHtml(r.label || '豆包网页') + '</b>：'
      + '<span style="color:var(--' + (r.code === 'success' || r.code === 'already' ? 'ok' : 'bad') + ')">'
      + escapeHtml(r.message || '') + '</span>' + (r.continuousDays ? '（连续 ' + escapeHtml(String(r.continuousDays)) + ' 天）' : '') + '</div>').join('');
    controls();
  }
  function schedule(delay) {
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(refresh, delay ?? (state?.running ? 1600 : state?.enabled ? 15000 : 60000));
  }
  async function refresh() {
    if (busy) return;
    const id = ++request;
    try {
      const r = await api('ui.checkin.status');
      if (request === id) render(r, false);
    } catch (e) {
      if (request === id) {
        $('ciMessage').textContent = '暂时无法读取签到状态：' + e.message;
        $('ciPill').textContent = '待刷新';
      }
    } finally { if (request === id) schedule(); }
  }
  async function action(key) {
    if (busy) return;
    request++;
    busy = true;
    controls();
    notice();
    try {
      const result = await api('ui.checkin.' + key, key === 'save' ? read() : {});
      if (!result.ok) throw new Error(result.error || '操作失败');
      render(result, key === 'save');
      if (key === 'save') notice('已保存签到设置。', false);
    } catch (e) { notice(e.message || '操作失败'); }
    finally { busy = false; controls(); schedule(2200); }
  }
  for (const input of [time, enabled]) input.onchange = () => { notice(); controls(); };
  $('ciSave').onclick = () => action('save');
  $('ciNow').onclick = () => action('start');
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else refresh(); });
  try { window.aicode?.events?.on(event => { if (event.name === 'app.foreground.changed' && event.payload?.isForeground) refresh(); }); } catch { /* 兼容旧版页面桥 */ }
  refresh();
})();
