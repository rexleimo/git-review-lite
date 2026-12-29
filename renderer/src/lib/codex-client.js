const ipc = typeof window !== 'undefined' ? window.gitReview : undefined;

export const isElectron = Boolean(ipc);

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = data?.error || data?.message || `请求失败 (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

function postJson(url, body = {}) {
  return fetchJson(url, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export const codexClient = {
  async status() {
    if (isElectron && typeof ipc.codexStatus === 'function') {
      return ipc.codexStatus();
    }
    return fetchJson('/api/codex/status');
  },

  async listThreads(opts = {}) {
    if (isElectron && typeof ipc.codexThreads === 'function') {
      return ipc.codexThreads(opts);
    }
    const params = new URLSearchParams();
    if (opts?.limit != null) params.set('limit', String(opts.limit));
    if (opts?.repoRoot) params.set('repoRoot', opts.repoRoot);
    const qs = params.toString();
    return fetchJson(qs ? `/api/codex/threads?${qs}` : '/api/codex/threads');
  },

  async threadHistory({ threadId, limit } = {}) {
    if (isElectron && typeof ipc.codexThreadHistory === 'function') {
      return ipc.codexThreadHistory({ threadId, limit });
    }
    const params = new URLSearchParams();
    if (threadId) params.set('threadId', String(threadId));
    if (limit != null) params.set('limit', String(limit));
    return fetchJson(`/api/codex/thread-history?${params.toString()}`);
  },

  async dispatch(payload = {}) {
    if (isElectron && typeof ipc.codexDispatch === 'function') {
      return ipc.codexDispatch(payload);
    }
    return postJson('/api/codex/dispatch', payload);
  },

  async sendFollowUp(payload = {}) {
    if (isElectron && typeof ipc.codexFollowUp === 'function') {
      return ipc.codexFollowUp(payload);
    }
    return postJson('/api/codex/followup', payload);
  },

  async respondApproval({ requestId, decision } = {}) {
    const payload = { requestId, decision };
    if (isElectron && typeof ipc.codexApprove === 'function') {
      return ipc.codexApprove(payload);
    }
    return postJson('/api/codex/approve', payload);
  },

  async interrupt({ threadId, turnId } = {}) {
    const payload = { threadId, turnId };
    if (isElectron && typeof ipc.codexInterrupt === 'function') {
      return ipc.codexInterrupt(payload);
    }
    return postJson('/api/codex/interrupt', payload);
  },

  async openDesktop({ threadId, repoRoot, prompt } = {}) {
    const payload = { threadId, repoRoot, prompt };
    if (isElectron && typeof ipc.codexOpenDesktop === 'function') {
      return ipc.codexOpenDesktop(payload);
    }
    return postJson('/api/codex/open-desktop', payload);
  },

  async eventsSince(lastSeq = 0) {
    if (isElectron && typeof ipc.codexEventsSince === 'function') {
      return ipc.codexEventsSince(lastSeq);
    }
    const params = new URLSearchParams({ lastSeq: String(lastSeq || 0) });
    return fetchJson(`/api/codex/events-since?${params.toString()}`);
  },

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    let lastSeq = 0;
    const forward = (payload) => {
      if (payload && typeof payload.seq === 'number' && Number.isFinite(payload.seq)) {
        if (payload.seq <= lastSeq) return;
        lastSeq = payload.seq;
      }
      listener(payload);
    };

    if (isElectron && typeof ipc.onCodexEvent === 'function') {
      return ipc.onCodexEvent(forward);
    }
    if (typeof EventSource !== 'undefined') {
      const source = new EventSource('/api/codex/events');
      let hadConnected = false;
      let reconnecting = false;

      source.onopen = () => {
        if (hadConnected && reconnecting) {
          reconnecting = false;
          listener({ type: 'connection', state: 'open' });
        }
        hadConnected = true;
      };

      source.onerror = () => {
        if (source.readyState !== EventSource.CLOSED && !reconnecting) {
          reconnecting = true;
          listener({
            type: 'connection',
            state: 'reconnecting',
            message: '本地事件流连接中断，正在自动重连…',
          });
        }
      };

      source.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          forward(parsed);
        } catch {
          // Ignore malformed event payloads
        }
      };
      return () => {
        source.close();
      };
    }
    return () => {};
  },
};

export default codexClient;
