import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import {
  createInitialStreamState,
  reduceCodexStreamEvent,
} from '../renderer/src/lib/codex-stream.js';

const require = createRequire(import.meta.url);
const { version: PKG_VERSION } = require('../package.json');
const {
  CodexAppServerClient,
  buildCodexDesktopUrl,
  getEventsSince,
  normalizeRepoPath,
  normalizeThreadHistory,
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
      version: PKG_VERSION,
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
      { method: 'error', params: { threadId: 't1', turnId: 'u1', willRetry: true, error: { message: 'Reconnecting... 2/5', codexErrorInfo: 'streamError' } } },
      { method: 'error', params: { threadId: 't1', turnId: 'u1', willRetry: false, message: 'fatal boom' } },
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
    assert.deepEqual(events[10], {
      type: 'error',
      threadId: 't1',
      turnId: 'u1',
      message: 'Reconnecting... 2/5',
      willRetry: true,
      errorInfo: 'streamError',
    });
    assert.deepEqual(events[11], {
      type: 'error',
      threadId: 't1',
      turnId: 'u1',
      message: 'fatal boom',
      willRetry: false,
    });

    client.shutdown();
  });

  it('returns empty array for invalid or future getEventsSince cursors', () => {
    assert.deepEqual(getEventsSince(NaN), []);
    assert.deepEqual(getEventsSince(-1), []);
    assert.deepEqual(getEventsSince(9999999), []);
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

  it('[controlled] handles upstream willRetry Reconnecting 2/5..5/5 through CodexAppServerClient + reducer without false fatal errors', async () => {
    const { client, send, onMessage } = createMockPair();
    let state = createInitialStreamState();
    let seq = 0;
    client.on('event', (ev) => {
      state = reduceCodexStreamEvent(state, { ...ev, seq: ++seq });
    });

    onMessage((msg) => {
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    });

    await client.connect();

    const wire = [
      { method: 'turn/started', params: { threadId: 't-retry', turn: { id: 'u-retry' } } },
      { method: 'item/agentMessage/delta', params: { threadId: 't-retry', turnId: 'u-retry', itemId: 'm1', delta: 'First ' } },
      { method: 'error', params: { threadId: 't-retry', turnId: 'u-retry', willRetry: true, error: { message: 'Reconnecting... 2/5', codexErrorInfo: 'responseStreamDisconnected' } } },
      { method: 'error', params: { threadId: 't-retry', turnId: 'u-retry', willRetry: true, error: { message: 'Reconnecting... 3/5', codexErrorInfo: 'responseStreamDisconnected' } } },
      { method: 'error', params: { threadId: 't-retry', turnId: 'u-retry', willRetry: true, error: { message: 'Reconnecting... 4/5', codexErrorInfo: 'responseStreamDisconnected' } } },
      { method: 'error', params: { threadId: 't-retry', turnId: 'u-retry', willRetry: true, error: { message: 'Reconnecting... 5/5', codexErrorInfo: 'responseStreamDisconnected' } } },
      { method: 'item/agentMessage/delta', params: { threadId: 't-retry', turnId: 'u-retry', itemId: 'm1', delta: 'Second' } },
      { method: 'item/completed', params: { threadId: 't-retry', turnId: 'u-retry', item: { id: 'm1', type: 'agentMessage', text: 'First Second' } } },
      { method: 'turn/completed', params: { threadId: 't-retry', turn: { id: 'u-retry', status: 'completed', error: null } } },
    ];

    for (const msg of wire) {
      send({ jsonrpc: '2.0', ...msg });
    }
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.sessionError, '');
    assert.equal(state.reconnectingNotice, '');
    assert.equal(state.turnRunning, false);
    assert.equal(state.streamEntries.filter((e) => e.kind === 'error').length, 0);
    assert.equal(state.streamEntries.filter((e) => e.kind === 'agent').length, 1);
    assert.equal(state.streamEntries.find((e) => e.kind === 'agent').text, 'First Second');
    assert.equal(state.streamEntries.filter((e) => e.kind === 'status').length, 1);
    client.shutdown();
  });

  it('[controlled] clears dead pipes on unexpected child exit and respawns cleanly on next connect()', async () => {
    const spawns = [];
    const client = new CodexAppServerClient({
      launchSpec: { command: 'mock-codex', args: [], baseArgs: [], env: {}, cliPath: 'mock-codex', kind: 'binary' },
      spawnFn: () => {
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.exitCode = null;
        child.killed = false;
        child.kill = () => {
          child.killed = true;
          child.exitCode = 0;
        };
        let buf = '';
        child.stdin.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          let idx = buf.indexOf('\n');
          while (idx !== -1) {
            const line = buf.slice(0, idx).replace(/\r$/, '');
            buf = buf.slice(idx + 1);
            if (line.trim()) {
              const msg = JSON.parse(line);
              if (msg.method === 'initialize') {
                child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { gen: spawns.length } })}\n`);
              }
            }
            idx = buf.indexOf('\n');
          }
        });
        spawns.push(child);
        return child;
      },
    });

    const disconnectedEvents = [];
    let connectedCount = 0;
    client.on('disconnected', (info) => disconnectedEvents.push(info));
    client.on('connected', () => {
      connectedCount += 1;
    });

    const firstInit = await client.connect();
    assert.equal(firstInit.gen, 1);
    assert.equal(spawns.length, 1);
    assert.equal(connectedCount, 1);

    // Simulate unexpected crash of child process #1
    spawns[0].exitCode = 1;
    spawns[0].emit('exit', 1, null);

    assert.equal(client.connected, false);
    assert.equal(disconnectedEvents.length, 1);
    assert.equal(disconnectedEvents[0].expected, false);
    assert.equal(disconnectedEvents[0].code, 1);

    // Next connect() MUST spawn child #2 instead of reusing dead pipes
    const secondInit = await client.connect();
    assert.equal(secondInit.gen, 2);
    assert.equal(spawns.length, 2);
    assert.equal(connectedCount, 2);
    assert.equal(client.connected, true);

    client.shutdown();
  });

  it('normalizes thread/turns/list and thread/read history chronologically', () => {
    const fromTurnsList = normalizeThreadHistory('thr_hist_1', {
      data: [
        {
          id: 'turn_2',
          status: 'completed',
          error: null,
          startedAt: 2000,
          items: [
            { id: 'u2', type: 'userMessage', content: [{ type: 'text', text: '概括上次审查' }] },
            { id: 'a2', type: 'agentMessage', text: '已概括 pricing.js 和 search.js' },
          ],
        },
        {
          id: 'turn_1',
          status: 'failed',
          error: { message: 'model_not_found' },
          startedAt: 1000,
          items: [
            { id: 'u1', type: 'userMessage', content: [{ type: 'text', text: '初始审查任务' }] },
          ],
        },
      ],
    });

    assert.equal(fromTurnsList.threadId, 'thr_hist_1');
    assert.equal(fromTurnsList.turns.length, 2);
    assert.equal(fromTurnsList.turns[0].id, 'turn_1');
    assert.equal(fromTurnsList.turns[0].status, 'failed');
    assert.equal(fromTurnsList.turns[0].error, 'model_not_found');
    assert.equal(fromTurnsList.turns[0].items[0].text, '初始审查任务');
    assert.equal(fromTurnsList.turns[1].id, 'turn_2');
    assert.equal(fromTurnsList.turns[1].items[1].text, '已概括 pricing.js 和 search.js');

    const fromThreadRead = normalizeThreadHistory('thr_hist_2', {
      thread: {
        id: 'thr_hist_2',
        turns: [
          {
            id: 't1',
            status: { type: 'completed' },
            items: [{ id: 'a1', type: 'agentMessage', text: 'Fallback ok' }],
          },
        ],
      },
    });
    assert.equal(fromThreadRead.turns.length, 1);
    assert.equal(fromThreadRead.turns[0].status, 'completed');
    assert.equal(fromThreadRead.turns[0].items[0].text, 'Fallback ok');
  });

  it('getThreadHistory uses thread/turns/list and falls back to thread/read when unsupported', async () => {
    const { client, received, send, onMessage } = createMockPair();
    onMessage((msg) => {
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'thread/turns/list') {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
      } else if (msg.method === 'thread/read') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            thread: {
              id: msg.params.threadId,
              turns: [
                {
                  id: 'turn_fb',
                  status: 'completed',
                  items: [
                    { id: 'u_fb', type: 'userMessage', content: [{ type: 'text', text: 'hi' }] },
                    { id: 'a_fb', type: 'agentMessage', text: 'hello from fallback' },
                  ],
                },
              ],
            },
          },
        });
      }
    });

    const history = await client.getThreadHistory('thr_fb');
    assert.equal(received.some((m) => m.method === 'thread/turns/list'), true);
    assert.equal(received.some((m) => m.method === 'thread/read'), true);
    assert.equal(history.turns.length, 1);
    assert.equal(history.turns[0].items[1].text, 'hello from fallback');
    client.shutdown();
  });
});
