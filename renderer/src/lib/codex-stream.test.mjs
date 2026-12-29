import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialStreamState,
  hydrateThreadHistory,
  isRetriableErrorEvent,
  reduceCodexStreamEvent,
  switchActiveThread,
} from './codex-stream.js';

function applyAll(events, initial = createInitialStreamState()) {
  return events.reduce((state, ev) => reduceCodexStreamEvent(state, ev), initial);
}

describe('codex-stream reducer', () => {
  it('treats willRetry errors (Reconnecting 2/5..5/5) as non-fatal notices and clears on flow/completion', () => {
    const start = applyAll([
      { seq: 1, type: 'turn-started', threadId: 't1', turnId: 'u1' },
      { seq: 2, type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'm1', delta: 'Part 1 ' },
      { seq: 3, type: 'error', threadId: 't1', turnId: 'u1', willRetry: true, message: 'Reconnecting... 2/5' },
      { seq: 4, type: 'error', threadId: 't1', turnId: 'u1', willRetry: true, message: 'Reconnecting... 5/5' },
    ]);

    assert.equal(isRetriableErrorEvent({ type: 'error', willRetry: true, message: 'x' }), true);
    assert.equal(isRetriableErrorEvent({ type: 'error', willRetry: false, message: 'Reconnecting... 2/5' }), false);
    assert.equal(isRetriableErrorEvent({ type: 'error', message: 'Reconnecting... 3/5' }), true);
    assert.equal(start.sessionError, '');
    assert.match(start.reconnectingNotice, /Reconnecting\.\.\. 5\/5/);
    assert.equal(start.streamEntries.filter((e) => e.kind === 'error').length, 0);

    // Resuming delta clears transient notice immediately
    const resumed = reduceCodexStreamEvent(start, {
      seq: 5,
      type: 'agent-delta',
      threadId: 't1',
      turnId: 'u1',
      itemId: 'm1',
      delta: 'Part 2',
    });
    assert.equal(resumed.reconnectingNotice, '');
    assert.equal(resumed.streamEntries[0].text, 'Part 1 Part 2');

    // Clean completion converges fully
    const done = reduceCodexStreamEvent(resumed, {
      seq: 6,
      type: 'turn-completed',
      threadId: 't1',
      turnId: 'u1',
      status: 'completed',
      error: null,
    });
    assert.equal(done.turnRunning, false);
    assert.equal(done.activeTurnId, '');
    assert.equal(done.sessionError, '');
    assert.equal(done.reconnectingNotice, '');
    assert.equal(done.streamEntries.filter((e) => e.kind === 'status').length, 1);
  });

  it('deduplicates replayed seq events with zero duplicate deltas or completion cards', () => {
    const events = [
      { seq: 10, type: 'turn-started', threadId: 't1', turnId: 'u1' },
      { seq: 11, type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'm1', delta: 'Hello ' },
      { seq: 11, type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'm1', delta: 'Hello ' },
      { seq: 12, type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'm1', delta: 'World' },
      { seq: 13, type: 'turn-completed', threadId: 't1', turnId: 'u1', status: 'completed', error: null },
      { seq: 13, type: 'turn-completed', threadId: 't1', turnId: 'u1', status: 'completed', error: null },
    ];

    const state = applyAll(events);
    assert.equal(state.lastSeq, 13);
    assert.equal(state.streamEntries.length, 2);
    assert.equal(state.streamEntries[0].text, 'Hello World');
    assert.equal(state.streamEntries[1].kind, 'status');
  });

  it('reconciles missed mid-stream deltas using authoritative item-completed agentMessage text', () => {
    const state = applyAll([
      { seq: 1, type: 'turn-started', threadId: 't1', turnId: 'u1' },
      { seq: 2, type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'm1', delta: 'Start ' },
      // Simulate missed seq 3 delta
      {
        seq: 4,
        type: 'item-completed',
        threadId: 't1',
        turnId: 'u1',
        item: { id: 'm1', type: 'agentMessage', text: 'Start Middle End' },
      },
      { seq: 5, type: 'turn-completed', threadId: 't1', turnId: 'u1', status: 'completed', error: null },
    ]);

    assert.equal(state.streamEntries[0].text, 'Start Middle End');
    assert.equal(state.streamEntries.filter((e) => e.kind === 'agent').length, 1);
  });

  it('handles SSE connection reconnect and replayed turn-completed convergence', () => {
    const disconnected = applyAll([
      { seq: 1, type: 'turn-started', threadId: 't1', turnId: 'u1' },
      { seq: 2, type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'm1', delta: 'A' },
      { type: 'connection', state: 'reconnecting', message: '本地事件流连接中断，正在自动重连…' },
    ]);
    assert.equal(disconnected.connectionState, 'reconnecting');
    assert.equal(disconnected.sessionError, '');
    assert.ok(disconnected.reconnectingNotice.length > 0);
    assert.equal(disconnected.turnRunning, true);

    const recovered = applyAll(
      [
        { type: 'connection', state: 'open' },
        { seq: 3, type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'm1', delta: 'B' },
        { seq: 4, type: 'turn-completed', threadId: 't1', turnId: 'u1', status: 'completed', error: null },
      ],
      disconnected
    );
    assert.equal(recovered.connectionState, 'open');
    assert.equal(recovered.reconnectingNotice, '');
    assert.equal(recovered.sessionError, '');
    assert.equal(recovered.turnRunning, false);
    assert.equal(recovered.streamEntries[0].text, 'AB');
  });

  it('surfaces genuine non-retriable fatal errors and ignores foreign-thread events', () => {
    const state = applyAll([
      { seq: 1, type: 'turn-started', threadId: 't1', turnId: 'u1' },
      { seq: 2, type: 'agent-delta', threadId: 't-other', turnId: 'u9', itemId: 'm9', delta: 'IGNORE' },
      { seq: 3, type: 'error', threadId: 't1', turnId: 'u1', willRetry: false, message: 'model_not_found' },
    ]);

    assert.equal(state.sessionError, 'model_not_found');
    assert.equal(state.streamEntries.filter((e) => e.kind === 'agent').length, 0);
    assert.equal(state.streamEntries.filter((e) => e.kind === 'error').length, 1);
  });

  it('switchActiveThread clears prior thread messages and blocks foreign turn-started hijack', () => {
    const t1 = applyAll([
      { seq: 1, type: 'turn-started', threadId: 't1', turnId: 'u1' },
      { seq: 2, type: 'agent-delta', threadId: 't1', turnId: 'u1', itemId: 'm1', delta: 'Thread 1 msg' },
      { seq: 3, type: 'error', threadId: 't1', turnId: 'u1', willRetry: false, message: 't1 err' },
    ]);

    // Foreign turn-started must NOT hijack activeThreadId
    const afterForeign = reduceCodexStreamEvent(t1, {
      seq: 4,
      type: 'turn-started',
      threadId: 't2',
      turnId: 'u2',
    });
    assert.equal(afterForeign.activeThreadId, 't1');
    assert.equal(afterForeign.streamEntries.length, 2);

    // Explicit thread switch resets messages & error cleanly while preserving lastSeq
    const switched = switchActiveThread(afterForeign, 't2');
    assert.equal(switched.activeThreadId, 't2');
    assert.equal(switched.streamEntries.length, 0);
    assert.equal(switched.sessionError, '');
    assert.equal(switched.reconnectingNotice, '');
    assert.equal(switched.lastSeq, 4);
  });

  it('hydrateThreadHistory restores turns, drops stale foreign responses, and deduplicates optimistic entries', () => {
    const base = {
      ...createInitialStreamState(),
      activeThreadId: 't-active',
      streamEntries: [
        {
          id: 'user_opt',
          key: 'user:u2',
          kind: 'user',
          threadId: 't-active',
          turnId: 'u2',
          title: '追问',
          text: '概括上次审查',
        },
        {
          id: 'agent_live',
          key: 'a2',
          kind: 'agent',
          threadId: 't-active',
          turnId: 'u2',
          title: 'Codex 回复',
          text: 'pricing.js 和 search.js',
        },
        {
          id: 'agent_foreign',
          key: 'af',
          kind: 'agent',
          threadId: 't-other',
          turnId: 'uf',
          title: 'Codex 回复',
          text: 'MUST NOT LEAK',
        },
      ],
    };

    // Stale async response for another thread must be ignored
    const ignored = hydrateThreadHistory(base, {
      threadId: 't-stale',
      turns: [{ id: 'us', status: 'completed', items: [{ id: 'as', type: 'agentMessage', text: 'stale' }] }],
    });
    assert.equal(ignored, base);

    const hydrated = hydrateThreadHistory(base, {
      threadId: 't-active',
      turns: [
        {
          id: 'u1',
          status: 'completed',
          error: null,
          items: [
            { id: 'usr1', type: 'userMessage', text: '初始任务' },
            { id: 'a1', type: 'agentMessage', text: '首次审查回复' },
          ],
        },
        {
          id: 'u2',
          status: 'completed',
          error: null,
          items: [
            { id: 'usr2', type: 'userMessage', text: '概括上次审查' },
            { id: 'a2', type: 'agentMessage', text: 'pricing.js 和 search.js' },
          ],
        },
      ],
    });

    assert.equal(hydrated.turnRunning, false);
    assert.equal(hydrated.sessionError, '');
    assert.equal(hydrated.streamEntries.some((e) => e.text === 'MUST NOT LEAK'), false);
    assert.equal(hydrated.streamEntries.filter((e) => e.kind === 'user').length, 2);
    assert.equal(hydrated.streamEntries.filter((e) => e.kind === 'agent').length, 2);
    assert.equal(hydrated.streamEntries.filter((e) => e.kind === 'status').length, 2);
    assert.equal(hydrated.streamEntries[hydrated.streamEntries.length - 1].title, '回合结束（completed）');

    // Failed last turn sets sessionError cleanly
    const failed = hydrateThreadHistory(switchActiveThread(hydrated, 't-fail'), {
      threadId: 't-fail',
      turns: [
        {
          id: 'uf1',
          status: 'failed',
          error: 'model_not_found',
          items: [{ id: 'uf_u1', type: 'userMessage', text: 'test' }],
        },
      ],
    });
    assert.equal(failed.sessionError, 'model_not_found');
    assert.equal(failed.streamEntries.filter((e) => e.kind === 'error').length, 1);
  });

  it('keeps pending approval requests visible across background threads and thread switches', () => {
    const start = applyAll([
      { seq: 1, type: 'turn-started', threadId: 't1', turnId: 'u1' },
      { seq: 2, type: 'approval-request', requestId: 99, kind: 'command', threadId: 't2', turnId: 'u2', title: 'Run node -v', detail: 'node -v' },
    ]);
    assert.equal(start.activeThreadId, 't1');
    assert.equal(start.pendingApprovals.length, 1);
    assert.equal(start.pendingApprovals[0].threadId, 't2');

    const switched = switchActiveThread(start, 't3');
    assert.equal(switched.activeThreadId, 't3');
    assert.equal(switched.pendingApprovals.length, 1);
    assert.equal(switched.pendingApprovals[0].requestId, 99);
  });
});
