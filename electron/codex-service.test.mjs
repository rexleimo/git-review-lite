import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  CodexAppServerClient,
  buildCodexDesktopUrl,
  normalizeRepoPath,
  normalizeThreadList,
  openInCodexDesktop,
} = require('./codex-service.cjs');

function createMockPair() {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const received = [];
  let buf = '';

  const listeners = [];

  clientToServer.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx = buf.indexOf('\n');
    while (idx !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line.trim()) {
        const msg = JSON.parse(line);
        received.push(msg);
        for (const fn of listeners) fn(msg);
      }
      idx = buf.indexOf('\n');
    }
  });

  function send(msg) {
    serverToClient.write(`${JSON.stringify(msg)}\n`);
  }

  function onMessage(fn) {
    listeners.push(fn);
  }

  const client = new CodexAppServerClient({
    stdin: clientToServer,
    stdout: serverToClient,
    requestTimeoutMs: 5000,
  });

  return { client, received, send, onMessage };
}

describe('codex-service', () => {
  it('completes JSON-RPC 2.0 initialize handshake', async () => {
    const { client, received, send, onMessage } = createMockPair();

    onMessage((msg) => {
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { userAgent: 'codex-cli 0.152.0' },
        });
      }
    });

    const initRes = await client.connect();
    assert.equal(client.connected, true);
    assert.equal(initRes.userAgent, 'codex-cli 0.152.0');

    // Wait one tick so the initialized notification is flushed
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(received[0].jsonrpc, '2.0');
    assert.equal(received[0].method, 'initialize');
    assert.deepEqual(received[0].params.clientInfo, {
      name: 'git-review-lite',
      version: '0.5.0',
    });
    assert.deepEqual(received[0].params.capabilities, {});

    assert.equal(received[1].jsonrpc, '2.0');
    assert.equal(received[1].method, 'initialized');
    assert.equal(received[1].id, undefined);

    client.shutdown();
  });

  it('sends exact payload shapes for thread/start and turn/start', async () => {
    const { client, received, send, onMessage } = createMockPair();

    onMessage((msg) => {
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'thread/start') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { thread: { id: 'thr_abc123' } },
        });
      } else if (msg.method === 'turn/start') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { turn: { id: 'turn_001' } },
        });
      }
    });

    const started = await client.startThread({
      cwd: 'E:\\coding\\git-review-lite',
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
      model: 'gpt-5-codex',
    });
    assert.equal(started.threadId, 'thr_abc123');

    const turn = await client.startTurn({
      threadId: started.threadId,
      cwd: 'E:\\coding\\git-review-lite',
      text: 'Fix the bug in parser',
      model: 'gpt-5-codex',
    });
    assert.equal(turn.turnId, 'turn_001');

    const threadStartMsg = received.find((m) => m.method === 'thread/start');
    assert.deepEqual(threadStartMsg.params, {
      cwd: 'E:\\coding\\git-review-lite',
      ephemeral: false,
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
      model: 'gpt-5-codex',
    });

    const turnStartMsg = received.find((m) => m.method === 'turn/start');
    assert.deepEqual(turnStartMsg.params, {
      threadId: 'thr_abc123',
      cwd: 'E:\\coding\\git-review-lite',
      input: [{ type: 'text', text: 'Fix the bug in parser' }],
      model: 'gpt-5-codex',
    });

    client.shutdown();
  });

  it('supports thread/resume flow', async () => {
    const { client, received, send, onMessage } = createMockPair();

    onMessage((msg) => {
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'thread/resume') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { thread: { id: msg.params.threadId } },
        });
      }
    });

    const resumed = await client.resumeThread({
      threadId: 'thr_existing',
      cwd: 'E:\\coding\\git-review-lite',
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
    });
    assert.equal(resumed.threadId, 'thr_existing');

    const resumeMsg = received.find((m) => m.method === 'thread/resume');
    assert.deepEqual(resumeMsg.params, {
      threadId: 'thr_existing',
      cwd: 'E:\\coding\\git-review-lite',
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
    });

    client.shutdown();
  });

  it('normalizes all verified server notifications', async () => {
    const { client, send, onMessage } = createMockPair();
    const events = [];
    client.on('event', (ev) => events.push(ev));

    onMessage((msg) => {
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    });

    await client.connect();

    const notifications = [
      { method: 'turn/started', params: { threadId: 't1', turn: { id: 'u1' } } },
      { method: 'item/agentMessage/delta', params: { threadId: 't1', turnId: 'u1', itemId: 'i1', delta: 'Hello' } },
      { method: 'item/reasoning/summaryTextDelta', params: { threadId: 't1', turnId: 'u1', itemId: 'r1', delta: 'Think' } },
      { method: 'item/reasoning/textDelta', params: { threadId: 't1', turnId: 'u1', itemId: 'r2', text: 'More' } },
      { method: 'item/commandExecution/outputDelta', params: { threadId: 't1', turnId: 'u1', itemId: 'c1', delta: 'ok\n' } },
      { method: 'command/exec/outputDelta', params: { threadId: 't1', turnId: 'u1', itemId: 'c2', output: 'done\n' } },
      { method: 'item/fileChange/patchUpdated', params: { threadId: 't1', turnId: 'u1', itemId: 'f1', summary: 'a.js', patch: '@@ -1 +1 @@' } },
      { method: 'item/started', params: { threadId: 't1', turnId: 'u1', item: { id: 'i1', type: 'agentMessage' } } },
      { method: 'item/completed', params: { threadId: 't1', turnId: 'u1', item: { id: 'i1', type: 'agentMessage' } } },
      { method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status: 'completed', error: null } } },
      { method: 'error', params: { message: 'boom' } },
    ];

    for (const n of notifications) {
      send({ jsonrpc: '2.0', method: n.method, params: n.params });
    }

    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(events[0], { type: 'turn-started', threadId: 't1', turnId: 'u1' });
    assert.deepEqual(events[1], { type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'i1', delta: 'Hello' });
    assert.deepEqual(events[2], { type: 'reasoning-delta', threadId: 't1', turnId: 'u1', itemId: 'r1', delta: 'Think' });
    assert.deepEqual(events[3], { type: 'reasoning-delta', threadId: 't1', turnId: 'u1', itemId: 'r2', delta: 'More' });
    assert.deepEqual(events[4], { type: 'command-delta', threadId: 't1', turnId: 'u1', itemId: 'c1', delta: 'ok\n' });
    assert.deepEqual(events[5], { type: 'command-delta', threadId: 't1', turnId: 'u1', itemId: 'c2', delta: 'done\n' });
    assert.deepEqual(events[6], {
      type: 'file-change',
      threadId: 't1',
      turnId: 'u1',
      itemId: 'f1',
      summary: 'a.js',
      patch: '@@ -1 +1 @@',
    });
    assert.deepEqual(events[7], {
      type: 'item-started',
      threadId: 't1',
      turnId: 'u1',
      item: { id: 'i1', type: 'agentMessage' },
    });
    assert.deepEqual(events[8], {
      type: 'item-completed',
      threadId: 't1',
      turnId: 'u1',
      item: { id: 'i1', type: 'agentMessage' },
    });
    assert.deepEqual(events[9], {
      type: 'turn-completed',
      threadId: 't1',
      turnId: 'u1',
      status: 'completed',
      error: null,
    });
    assert.deepEqual(events[10], { type: 'error', message: 'boom' });

    client.shutdown();
  });

  it('handles approval request/response roundtrip', async () => {
    const { client, received, send, onMessage } = createMockPair();
    const events = [];
    client.on('event', (ev) => events.push(ev));

    onMessage((msg) => {
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    });

    await client.connect();

    send({
      jsonrpc: '2.0',
      id: 42,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 't1', turnId: 'u1', command: 'npm test', reason: 'Run tests' },
    });
    send({
      jsonrpc: '2.0',
      id: 43,
      method: 'item/fileChange/requestApproval',
      params: { threadId: 't1', turnId: 'u1', reason: 'Edit file', patch: '+line' },
    });
    send({
      jsonrpc: '2.0',
      id: 44,
      method: 'item/permissions/requestApproval',
      params: { threadId: 't1', turnId: 'u1', reason: 'Network', permissions: { network: true } },
    });

    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(events.length, 3);
    assert.equal(events[0].type, 'approval-request');
    assert.equal(events[0].requestId, 42);
    assert.equal(events[0].kind, 'command');
    assert.equal(events[1].kind, 'file-change');
    assert.equal(events[2].kind, 'permissions');

    client.respondApproval(42, 'accept');
    client.respondApproval(43, 'acceptForSession');
    client.respondApproval(44, 'decline');

    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(received.find((m) => m.id === 42), {
      jsonrpc: '2.0',
      id: 42,
      result: { decision: 'accept' },
    });
    assert.deepEqual(received.find((m) => m.id === 43), {
      jsonrpc: '2.0',
      id: 43,
      result: { decision: 'acceptForSession' },
    });
    assert.deepEqual(received.find((m) => m.id === 44), {
      jsonrpc: '2.0',
      id: 44,
      result: { decision: 'decline' },
    });

    assert.throws(() => client.respondApproval(45, 'invalid'));
    client.shutdown();
  });

  it('normalizes Windows cwd paths and sorts matchesRepo threads first', () => {
    assert.equal(normalizeRepoPath('E:\\Coding\\Git-Review-Lite\\', 'win32'), 'e:/coding/git-review-lite');
    assert.equal(normalizeRepoPath('e:/coding/git-review-lite', 'win32'), 'e:/coding/git-review-lite');

    const sorted = normalizeThreadList(
      {
        data: [
          { id: 'other-new', cwd: 'E:\\coding\\other', preview: 'Other', updatedAt: 2000 },
          { id: 'match-old', cwd: 'e:/coding/git-review-lite/', preview: 'Old match', updatedAt: 1000 },
          { id: 'sibling', cwd: 'E:\\coding\\git-review-lite-2', preview: 'Sibling', updatedAt: 3000 },
          { id: 'match-new', cwd: 'E:\\Coding\\Git-Review-Lite\\renderer', preview: 'Subdir match', updatedAt: 1500 },
        ],
      },
      'E:\\coding\\git-review-lite'
    );

    assert.deepEqual(
      sorted.map((t) => ({ id: t.id, matchesRepo: t.matchesRepo })),
      [
        { id: 'match-new', matchesRepo: true },
        { id: 'match-old', matchesRepo: true },
        { id: 'sibling', matchesRepo: false },
        { id: 'other-new', matchesRepo: false },
      ]
    );
  });

  it('builds codex:// URLs properly and omits oversized prompts', async () => {
    assert.equal(
      buildCodexDesktopUrl({ threadId: 'thr/123', repoRoot: 'E:\\repo', prompt: 'ignored' }),
      'codex://threads/thr%2F123'
    );

    assert.equal(
      buildCodexDesktopUrl({ repoRoot: 'E:\\repo', prompt: 'hello world' }),
      'codex://new?path=E%3A%5Crepo&prompt=hello%20world'
    );

    const longPrompt = 'x'.repeat(2000);
    const url = buildCodexDesktopUrl({ repoRoot: 'E:\\repo', prompt: longPrompt });
    assert.equal(url, 'codex://new?path=E%3A%5Crepo');

    let opened = null;
    const res = await openInCodexDesktop({
      threadId: 'thr_xyz',
      openUrlFn: async (u) => {
        opened = u;
      },
    });
    assert.deepEqual(res, { ok: true, url: 'codex://threads/thr_xyz' });
    assert.equal(opened, 'codex://threads/thr_xyz');
  });

  it('handles unsupported turn/interrupt gracefully', async () => {
    const { client, send, onMessage } = createMockPair();
    onMessage((msg) => {
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'turn/interrupt') {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
      }
    });

    const res = await client.interruptTurn({ threadId: 't1', turnId: 'u1' });
    assert.equal(res.ok, false);
    assert.match(res.error, /Method not found/);
    client.shutdown();
  });
});
