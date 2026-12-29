const RETRY_MESSAGE_PATTERN = /^Reconnecting\.{0,3}\s*\d+\/\d+/i;

export function createInitialStreamState() {
  return {
    activeThreadId: '',
    activeTurnId: '',
    turnRunning: false,
    streamEntries: [],
    pendingApprovals: [],
    sessionError: '',
    reconnectingNotice: '',
    connectionState: 'open',
    lastSeq: 0,
  };
}

export function switchActiveThread(state, threadId) {
  const nextId = threadId ? String(threadId) : '';
  if (state.activeThreadId === nextId) return state;
  return {
    ...state,
    activeThreadId: nextId,
    activeTurnId: '',
    turnRunning: false,
    streamEntries: [],
    sessionError: '',
    reconnectingNotice: '',
  };
}

export function hydrateThreadHistory(state, history) {
  if (!history || !history.threadId) return state;
  const threadId = String(history.threadId);
  if (state.activeThreadId && state.activeThreadId !== threadId) {
    return state;
  }

  const turns = Array.isArray(history.turns) ? history.turns : [];
  const hydratedEntries = [];
  const hydratedTurnIds = new Set();
  const hydratedUserTexts = new Set();

  turns.forEach((turn, turnIdx) => {
    const turnId = turn?.id || '';
    if (turnId) hydratedTurnIds.add(turnId);
    const items = Array.isArray(turn?.items) ? turn.items : [];

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'userMessage' && item.text) {
        const key = item.id || `user:${turnId || turnIdx}`;
        hydratedUserTexts.add(item.text.trim());
        hydratedEntries.push({
          id: `user_${key}`,
          key,
          kind: 'user',
          threadId,
          turnId: turnId || null,
          title: turnIdx === 0 ? '初始任务' : '追问',
          text: item.text,
        });
      } else if (item.type === 'agentMessage' && item.text) {
        const key = item.id || `agent:${turnId || turnIdx}`;
        hydratedEntries.push({
          id: `agent_${key}`,
          key,
          kind: 'agent',
          threadId,
          turnId: turnId || null,
          title: 'Codex 回复',
          text: item.text,
        });
      } else if (item.type === 'reasoning' && item.text) {
        const key = item.id || `reasoning:${turnId || turnIdx}`;
        hydratedEntries.push({
          id: `reasoning_${key}`,
          key,
          kind: 'reasoning',
          threadId,
          turnId: turnId || null,
          title: '推理摘要',
          text: item.text,
        });
      } else if (item.type === 'commandExecution' && (item.title || item.text)) {
        const key = item.id || `cmd:${turnId || turnIdx}`;
        hydratedEntries.push({
          id: `command_${key}`,
          key,
          kind: 'command',
          threadId,
          turnId: turnId || null,
          title: item.title || '命令输出',
          text: item.text || '',
        });
      } else if (item.type === 'fileChange' && (item.title || item.text)) {
        const key = item.id || `fc:${turnId || turnIdx}`;
        hydratedEntries.push({
          id: `fc_${key}`,
          key,
          kind: 'file-change',
          threadId,
          turnId: turnId || null,
          title: item.title || '文件变更',
          text: item.text || '',
        });
      }
    }

    const statusText = formatTurnStatus(turn?.status);
    if (turn?.error) {
      const errKey = `turn-err:${turnId || turnIdx}`;
      hydratedEntries.push({
        id: errKey,
        key: errKey,
        kind: 'error',
        threadId,
        turnId: turnId || null,
        title: '执行异常',
        text: formatErrorMessage(turn.error),
      });
    } else if (statusText && statusText !== 'inProgress' && statusText !== 'running') {
      const doneKey = `done:${turnId || turnIdx}`;
      hydratedEntries.push({
        id: doneKey,
        key: doneKey,
        kind: 'status',
        threadId,
        turnId: turnId || null,
        title: `回合结束（${statusText}）`,
        text: '',
      });
    }
  });

  // Merge any in-flight live entries strictly belonging to THIS thread
  const seenKeys = new Set(hydratedEntries.map((e) => `${e.kind}::${e.key}`));
  const merged = [...hydratedEntries];

  for (const entry of state.streamEntries) {
    if (entry.threadId && entry.threadId !== threadId) continue;
    const sig = `${entry.kind}::${entry.key}`;
    if (seenKeys.has(sig)) continue;

    // Deduplicate optimistic user/dispatch entries once persisted turn is hydrated
    if (entry.kind === 'user') {
      if (entry.turnId && hydratedTurnIds.has(entry.turnId)) continue;
      if (hydratedUserTexts.has(String(entry.text || '').trim())) continue;
    }
    if (entry.kind === 'status' && entry.turnId && hydratedTurnIds.has(entry.turnId) && String(entry.key || '').startsWith('done:')) {
      continue;
    }
    // Skip stale optimistic turn-completed/dispatch entries for already-hydrated turns
    if (entry.kind === 'error' && entry.turnId && hydratedTurnIds.has(entry.turnId) && String(entry.key || '').startsWith('turn-err:')) {
      continue;
    }

    seenKeys.add(sig);
    merged.push(entry);
  }

  const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
  const lastStatus = formatTurnStatus(lastTurn?.status);
  const lastTurnInProgress = lastStatus === 'inProgress' || lastStatus === 'running';
  const liveTurnStillPending =
    state.turnRunning && state.activeTurnId && !hydratedTurnIds.has(state.activeTurnId);

  const turnRunning = lastTurnInProgress || Boolean(liveTurnStillPending);
  const activeTurnId = lastTurnInProgress
    ? lastTurn?.id || ''
    : liveTurnStillPending
      ? state.activeTurnId
      : '';

  const sessionError =
    !turnRunning && lastTurn?.error ? formatErrorMessage(lastTurn.error) : '';

  return {
    ...state,
    activeThreadId: threadId,
    activeTurnId,
    turnRunning,
    streamEntries: merged,
    sessionError,
  };
}

export function isRetriableErrorEvent(event) {
  if (!event || event.type !== 'error') return false;
  if (event.willRetry === true) return true;
  if (event.willRetry === false) return false;
  const msg = typeof event.message === 'string' ? event.message.trim() : '';
  return RETRY_MESSAGE_PATTERN.test(msg);
}

function appendOrUpdateDelta(entries, kind, event) {
  const key = event.itemId || `${kind}:${event.turnId || 'active'}`;
  const delta = typeof event.delta === 'string' ? event.delta : '';
  if (!delta) return entries;
  const idx = entries.findIndex((entry) => entry.key === key && entry.kind === kind);
  if (idx >= 0) {
    const next = [...entries];
    next[idx] = { ...next[idx], text: next[idx].text + delta };
    return next;
  }
  const title =
    kind === 'reasoning' ? '推理摘要' : kind === 'command' ? '命令输出' : 'Codex 回复';
  return [
    ...entries,
    {
      id: `${kind}_${key}`,
      key,
      kind,
      threadId: event.threadId || null,
      turnId: event.turnId || null,
      text: delta,
      title,
    },
  ];
}

function reconcileAgentMessage(entries, event) {
  const item = event.item;
  if (!item || item.type !== 'agentMessage' || typeof item.text !== 'string') {
    return entries;
  }
  const key = item.id || `agent:${event.turnId || 'active'}`;
  const idx = entries.findIndex((entry) => entry.kind === 'agent' && entry.key === key);
  if (idx >= 0) {
    if (entries[idx].text === item.text) return entries;
    const next = [...entries];
    next[idx] = {
      ...next[idx],
      text: item.text,
      threadId: event.threadId || next[idx].threadId || null,
      turnId: event.turnId || next[idx].turnId || null,
    };
    return next;
  }
  if (!item.text) return entries;
  return [
    ...entries,
    {
      id: `agent_${key}`,
      key,
      kind: 'agent',
      threadId: event.threadId || null,
      turnId: event.turnId || null,
      text: item.text,
      title: 'Codex 回复',
    },
  ];
}

function formatErrorMessage(error) {
  if (!error) return '执行失败';
  if (typeof error === 'string') return error;
  if (typeof error.message === 'string' && error.message) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function formatTurnStatus(rawStatus) {
  if (rawStatus && typeof rawStatus === 'object') {
    return rawStatus.type || '';
  }
  return String(rawStatus || '');
}

export function reduceCodexStreamEvent(state, event) {
  if (!event || typeof event !== 'object') return state;

  let nextLastSeq = state.lastSeq;
  if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
    if (event.seq <= state.lastSeq) {
      return state;
    }
    nextLastSeq = event.seq;
  }

  const withSeq = (patch) => ({
    ...state,
    ...patch,
    lastSeq: nextLastSeq,
  });

  const type = event.type;

  // Connection state events from SSE transport apply regardless of threadId
  if (type === 'connection') {
    if (event.state === 'reconnecting') {
      return withSeq({
        connectionState: 'reconnecting',
        reconnectingNotice: event.message || '本地事件流连接中断，正在自动重连…',
      });
    }
    if (event.state === 'open') {
      return withSeq({
        connectionState: 'open',
        reconnectingNotice:
          state.connectionState === 'reconnecting' ? '' : state.reconnectingNotice,
      });
    }
    return withSeq({});
  }

  // Scope thread-specific events cleanly when an active thread is selected
  // Keep approval-request events global so background threads never hang awaiting unseen approvals
  if (
    state.activeThreadId &&
    event.threadId &&
    event.threadId !== state.activeThreadId &&
    type !== 'turn-started' &&
    type !== 'approval-request'
  ) {
    return withSeq({});
  }

  if (type === 'turn-started') {
    if (state.activeThreadId && event.threadId && event.threadId !== state.activeThreadId) {
      return withSeq({});
    }
    return withSeq({
      turnRunning: true,
      sessionError: '',
      reconnectingNotice: '',
      activeThreadId: event.threadId || state.activeThreadId,
      activeTurnId: event.turnId || state.activeTurnId,
    });
  }

  if (type === 'agent-delta') {
    return withSeq({
      reconnectingNotice: '',
      streamEntries: appendOrUpdateDelta(state.streamEntries, 'agent', event),
    });
  }

  if (type === 'reasoning-delta') {
    return withSeq({
      reconnectingNotice: '',
      streamEntries: appendOrUpdateDelta(state.streamEntries, 'reasoning', event),
    });
  }

  if (type === 'command-delta') {
    return withSeq({
      reconnectingNotice: '',
      streamEntries: appendOrUpdateDelta(state.streamEntries, 'command', event),
    });
  }

  if (type === 'item-completed') {
    const nextEntries = reconcileAgentMessage(state.streamEntries, event);
    const isAgentMsg = event.item?.type === 'agentMessage';
    return withSeq({
      reconnectingNotice: isAgentMsg ? '' : state.reconnectingNotice,
      streamEntries: nextEntries,
    });
  }

  if (type === 'file-change') {
    const key = event.itemId || `fc:${event.turnId || 'active'}`;
    const summary = event.summary || '文件变更';
    const patch = typeof event.patch === 'string' ? event.patch : '';
    const idx = state.streamEntries.findIndex(
      (entry) => entry.key === key && entry.kind === 'file-change'
    );
    const nextEntry = {
      id: `fc_${key}`,
      key,
      kind: 'file-change',
      threadId: event.threadId || null,
      turnId: event.turnId || null,
      title: summary,
      text: patch,
    };
    const nextEntries =
      idx >= 0
        ? state.streamEntries.map((entry, i) => (i === idx ? { ...entry, ...nextEntry } : entry))
        : [...state.streamEntries, nextEntry];
    return withSeq({
      reconnectingNotice: '',
      streamEntries: nextEntries,
    });
  }

  if (type === 'approval-request') {
    const exists = state.pendingApprovals.some((req) => req.requestId === event.requestId);
    return withSeq({
      reconnectingNotice: '',
      pendingApprovals: exists ? state.pendingApprovals : [...state.pendingApprovals, event],
    });
  }

  if (type === 'error') {
    const msg = formatErrorMessage(event.message);
    if (isRetriableErrorEvent(event)) {
      return withSeq({
        reconnectingNotice: `上游连接波动，Codex 正在自动重试（${msg}）…`,
      });
    }
    const last = state.streamEntries[state.streamEntries.length - 1];
    const isDuplicate = last && last.kind === 'error' && last.text === msg;
    return withSeq({
      reconnectingNotice: '',
      sessionError: msg,
      streamEntries: isDuplicate
        ? state.streamEntries
        : [
            ...state.streamEntries,
            {
              id: `err_${event.turnId || 'active'}_${event.seq ?? state.streamEntries.length}`,
              key: `err:${event.turnId || 'active'}:${msg}`,
              kind: 'error',
              title: '错误',
              text: msg,
            },
          ],
    });
  }

  if (type === 'turn-completed') {
    if (event.error) {
      const msg = formatErrorMessage(event.error);
      const errKey = `turn-err:${event.turnId || 'active'}`;
      const hasErr = state.streamEntries.some((entry) => entry.key === errKey);
      return withSeq({
        turnRunning: false,
        activeTurnId: '',
        reconnectingNotice: '',
        sessionError: msg,
        streamEntries: hasErr
          ? state.streamEntries
          : [
              ...state.streamEntries,
              {
                id: errKey,
                key: errKey,
                kind: 'error',
                title: '执行异常',
                text: msg,
              },
            ],
      });
    }

    const statusText = formatTurnStatus(event.status);
    const doneKey = `done:${event.turnId || 'active'}`;
    const hasDone = state.streamEntries.some((entry) => entry.key === doneKey);
    return withSeq({
      turnRunning: false,
      activeTurnId: '',
      reconnectingNotice: '',
      sessionError: '',
      streamEntries: hasDone
        ? state.streamEntries
        : [
            ...state.streamEntries,
            {
              id: doneKey,
              key: doneKey,
              kind: 'status',
              title: statusText ? `回合结束（${statusText}）` : '回合已完成',
              text: '',
            },
          ],
    });
  }

  return withSeq({});
}
