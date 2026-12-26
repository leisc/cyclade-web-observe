#!/usr/bin/env node
// 管理 attach 模式下 Chrome 的标签页：列出 / 清理。
//
// 用法：
//   node tabs.mjs list
//   node tabs.mjs close --keep zhihu.com        # 只保留 URL 含 zhihu.com 的，其余关闭
//   node tabs.mjs close --keep zhihu.com --apply # 真正执行（默认 dry-run）
//   node tabs.mjs selftest                      # 开一个临时标签再关掉，验证关闭通道可用
//
// 端点用 CYCLADE_CDP 覆盖，默认 http://127.0.0.1:9333

import { createRequire } from 'node:module';

const RUNTIME = process.env.CYCLADE_RUNTIME ?? `${process.env.HOME}/.cyclade/runtime`;
const require = createRequire(`${RUNTIME}/`);
const WebSocket = require('ws');

const ENDPOINT = process.env.CYCLADE_CDP || 'http://127.0.0.1:9333';
const [, , cmd, ...rest] = process.argv;

const flag = (name) => rest.includes(name);
const value = (name, dflt) => {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] ? rest[i + 1] : dflt;
};

async function requireEndpoint() {
  try {
    const res = await fetch(`${ENDPOINT}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch {
    console.error(`连不上 CDP 端点：${ENDPOINT}`);
    console.error('先启动浏览器，例如：');
    console.error('  scripts/login-desktop.sh start     # 服务器：Xvfb + 持久 profile');
    console.error('  scripts/chrome-profile.sh          # 本机：专用 Chrome');
    console.error('或用 CYCLADE_CDP 指定其他端点。');
    process.exit(1);
  }
}

async function pages() {
  const list = await (await fetch(`${ENDPOINT}/json/list`)).json();
  return list.filter((t) => t.type === 'page');
}

async function browserRpc() {
  const v = await (await fetch(`${ENDPOINT}/json/version`)).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  let seq = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    }
  });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  return {
    send: (method, params = {}) => new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    }),
    close: () => ws.close(),
  };
}

if (cmd === 'list') {
  await requireEndpoint();
  const ps = await pages();
  console.log(`标签页 ${ps.length} 个：`);
  ps.forEach((t, i) => console.log(`${i + 1}. ${(t.title || '').slice(0, 40)} | ${(t.url || '').slice(0, 70)}`));
  process.exit(0);
}

if (cmd === 'close') {
  await requireEndpoint();
  const keep = value('--keep', '');
  const apply = flag('--apply');
  const ps = await pages();
  const victims = ps.filter((t) => !keep || !t.url.includes(keep));
  if (victims.length === 0) {
    console.log('没有需要关闭的标签页。');
    process.exit(0);
  }
  console.log(`将关闭 ${victims.length} 个（保留 ${ps.length - victims.length} 个）：`);
  victims.forEach((t) => console.log(`  - ${(t.title || '').slice(0, 40)} | ${(t.url || '').slice(0, 60)}`));
  if (!apply) {
    console.log('\n这是 dry-run。加 --apply 才会真的关闭。');
    process.exit(0);
  }
  const b = await browserRpc();
  for (const t of victims) {
    try { await b.send('Target.closeTarget', { targetId: t.id }); } catch (e) { console.log('  失败:', t.id, e.message); }
  }
  b.close();
  const after = await pages();
  console.log(`\n完成，剩余 ${after.length} 个标签页。`);
  process.exit(0);
}

if (cmd === 'selftest') {
  await requireEndpoint();
  const b = await browserRpc();
  const before = (await pages()).length;
  const created = await b.send('Target.createTarget', { url: 'about:blank' });
  const mid = (await pages()).length;
  await b.send('Target.closeTarget', { targetId: created.targetId });
  const after = (await pages()).length;
  b.close();
  console.log(`自检：关闭前 ${before} → 新建后 ${mid} → 关闭后 ${after}`);
  console.log(after === before ? 'OK：关闭通道可用' : '异常：数量未回到初始值');
  process.exit(after === before ? 0 : 1);
}

console.log('用法：node tabs.mjs list | close --keep <substr> [--apply] | selftest');
process.exit(1);
