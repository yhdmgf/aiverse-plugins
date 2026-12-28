'use strict';

// 双向 NDJSON。宿主回复也走 stdin，不能把回复当成新的插件调用。
function hostBridge(send) {
  let seq = 0;
  const pending = new Map();
  function call(method, params = {}, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const id = `host-${++seq}`;
      const timer = setTimeout(() => receive({ id, error: { code: 'TIMEOUT' } }), timeout);
      pending.set(id, { resolve, reject, timer });
      try { send({ jsonrpc: '2.0', id, method, params }); }
      catch { receive({ id, error: { code: 'DISCONNECTED' } }); }
    });
  }
  function receive(msg) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.code || 'HOST_ERROR'));
    else p.resolve(msg.result);
  }
  async function tool(name, args, timeoutMs = 30000) {
    const reply = await call('host.tools.execute', { name, arguments: args, timeoutMs }, 2 * timeoutMs + 2000);
    if (reply?.status !== 'success' || reply.dataTruncated) throw new Error(reply?.code || 'TOOL_ERROR');
    if (reply.data?.ok === false) throw new Error(reply.data.error?.code || 'TOOL_ERROR');
    return reply.data;
  }
  function close() {
    for (const id of pending.keys()) receive({ id, error: { code: 'DISCONNECTED' } });
  }
  return { call, tool, receive, close };
}
module.exports = { hostBridge };
