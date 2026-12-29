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

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    if (isElectron && typeof ipc.onCodexEvent === 'function') {
      return ipc.onCodexEvent(listener);
    }
    if (typeof EventSource !== 'undefined') {
      const source = new EventSource('/api/codex/events');
      source.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          listener(parsed);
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
