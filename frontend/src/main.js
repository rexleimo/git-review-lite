import { ReviewService } from "../bindings/github.com/rexleimo/git-review-lite/index";

const state = {
  repo: null,
  changes: [],
  selectedPath: "",
  loading: false,
};

const els = {
  openRepo: document.querySelector("#openRepo"),
  refresh: document.querySelector("#refresh"),
  repoSummary: document.querySelector("#repoSummary"),
  branchLine: document.querySelector("#branchLine"),
  changeCount: document.querySelector("#changeCount"),
  fileList: document.querySelector("#fileList"),
  fileTitle: document.querySelector("#fileTitle"),
  fileMeta: document.querySelector("#fileMeta"),
  reviewed: document.querySelector("#reviewed"),
  diffView: document.querySelector("#diffView"),
  note: document.querySelector("#note"),
  statusbar: document.querySelector("#statusbar"),
};

els.openRepo.addEventListener("click", chooseRepository);
els.refresh.addEventListener("click", refresh);
els.reviewed.addEventListener("click", toggleReviewed);
els.note.addEventListener("input", saveNote);

async function chooseRepository() {
  setStatus("Choose a Git repository…");
  try {
    const repo = await ReviewService.ChooseRepository();
    if (!repo?.path) {
      setStatus("No repository selected");
      return;
    }
    state.repo = repo;
    await refresh();
  } catch (error) {
    showError(error);
  }
}

async function refresh() {
  if (!state.repo) return;
  setBusy(true);
  try {
    state.repo = await ReviewService.Repository();
    state.changes = await ReviewService.Changes();
    renderRepository();
    renderFiles();
    if (state.changes.length === 0) {
      state.selectedPath = "";
      renderEmpty("No changes found in the working tree.");
    } else if (!state.changes.some((change) => change.path === state.selectedPath)) {
      await selectFile(state.changes[0].path);
    } else {
      await selectFile(state.selectedPath);
    }
    setStatus(`${state.changes.length} changed file${state.changes.length === 1 ? "" : "s"}`);
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
}

function renderRepository() {
  const repoName = state.repo.path.split("/").filter(Boolean).pop() || state.repo.path;
  els.repoSummary.textContent = repoName;
  els.branchLine.textContent = state.repo.branch
    ? `${state.repo.branch} · ${state.repo.commit || "uncommitted"}`
    : `detached · ${state.repo.commit || "uncommitted"}`;
}

function renderFiles() {
  els.changeCount.textContent = String(state.changes.length);
  if (state.changes.length === 0) {
    els.fileList.innerHTML = '<div class="empty small">No changed files.</div>';
    return;
  }
  els.fileList.innerHTML = state.changes.map((change) => {
    const active = change.path === state.selectedPath ? " active" : "";
    const reviewed = isReviewed(change.path) ? " reviewed-file" : "";
    const stats = `${change.added ? `+${change.added}` : ""}${change.deleted ? ` −${change.deleted}` : ""}`;
    return `<button class="file-item${active}${reviewed}" data-path="${escapeHTML(change.path)}">
      <span class="file-status status-${statusClass(change.status)}">${escapeHTML(statusLabel(change.status))}</span>
      <span class="file-name" title="${escapeHTML(change.path)}">${escapeHTML(change.path)}</span>
      <span class="file-stats">${stats}</span>
    </button>`;
  }).join("");
  els.fileList.querySelectorAll(".file-item").forEach((button) => {
    button.addEventListener("click", () => selectFile(button.dataset.path));
  });
}

async function selectFile(path) {
  state.selectedPath = path;
  renderFiles();
  const change = state.changes.find((item) => item.path === path);
  els.fileTitle.textContent = path;
  els.fileMeta.textContent = change ? `${statusLabel(change.status)} · ${change.added || 0} additions · ${change.deleted || 0} deletions` : "Local working tree";
  els.reviewed.disabled = false;
  els.reviewed.textContent = isReviewed(path) ? "Reviewed" : "Mark reviewed";
  els.reviewed.classList.toggle("is-done", isReviewed(path));
  els.note.disabled = false;
  els.note.value = localStorage.getItem(noteKey(path)) || "";
  els.diffView.innerHTML = '<div class="loading">Loading diff…</div>';
  try {
    const diff = await ReviewService.Diff(path);
    renderDiff(diff.patch);
    setStatus(`Reviewing ${path}`);
  } catch (error) {
    showError(error);
  }
}

function renderDiff(patch) {
  const rows = parsePatch(patch);
  if (rows.length === 0) {
    renderEmpty("No textual diff available for this file.");
    return;
  }
  els.diffView.innerHTML = rows.map((row) => {
    if (row.type === "hunk") return `<div class="hunk">${escapeHTML(row.text)}</div>`;
    if (row.type === "header") return `<div class="patch-header">${escapeHTML(row.text)}</div>`;
    return `<div class="diff-line ${row.type}">
      <span class="line-number old">${row.oldLine ?? ""}</span>
      <span class="line-number new">${row.newLine ?? ""}</span>
      <span class="line-marker">${row.type === "add" ? "+" : row.type === "remove" ? "−" : " "}</span>
      <code>${escapeHTML(row.text)}</code>
    </div>`;
  }).join("");
}

function parsePatch(patch) {
  let oldLine = 0;
  let newLine = 0;
  return patch.split("\n").filter((line, index, list) => !(index === list.length - 1 && line === "")).map((line) => {
    if (line.startsWith("@@")) {
      const match = line.match(/-(\d+)(?:,\d+)? \+(\d+)(?:,\d+)?/);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      return { type: "hunk", text: line };
    }
    if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
      return { type: "header", text: line };
    }
    if (line.startsWith("+")) return { type: "add", oldLine: null, newLine: newLine++, text: line.slice(1) };
    if (line.startsWith("-")) return { type: "remove", oldLine: oldLine++, newLine: null, text: line.slice(1) };
    if (line.startsWith(" ")) return { type: "context", oldLine: oldLine++, newLine: newLine++, text: line.slice(1) };
    return { type: "context", oldLine: oldLine++, newLine: newLine++, text: line };
  });
}

function toggleReviewed() {
  if (!state.selectedPath) return;
  const key = reviewKey(state.selectedPath);
  if (isReviewed(state.selectedPath)) localStorage.removeItem(key);
  else localStorage.setItem(key, "1");
  renderFiles();
  els.reviewed.textContent = isReviewed(state.selectedPath) ? "Reviewed" : "Mark reviewed";
  els.reviewed.classList.toggle("is-done", isReviewed(state.selectedPath));
}

function saveNote() {
  if (state.selectedPath) localStorage.setItem(noteKey(state.selectedPath), els.note.value);
}

function reviewKey(path) { return `git-review-lite:${state.repo?.path || "repo"}:reviewed:${path}`; }
function noteKey(path) { return `git-review-lite:${state.repo?.path || "repo"}:note:${path}`; }
function isReviewed(path) { return Boolean(localStorage.getItem(reviewKey(path))); }
function statusLabel(status) { return status === "??" ? "A" : status.trim().slice(-1) || "M"; }
function statusClass(status) { return statusLabel(status).toLowerCase(); }
function setStatus(text) { els.statusbar.textContent = text; }
function setBusy(busy) { state.loading = busy; els.openRepo.disabled = busy; els.refresh.disabled = busy || !state.repo; }
function renderEmpty(text) { els.diffView.innerHTML = `<div class="empty">${escapeHTML(text)}</div>`; }
function showError(error) { const message = error?.message || String(error); setStatus(message); renderEmpty(message); }
function escapeHTML(value) { return String(value).replace(/[&<>'"]/g, (char) => ({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[char])); }

async function initialise() {
  try {
    const repo = await ReviewService.Repository();
    if (repo?.path) {
      state.repo = repo;
      await refresh();
    }
  } catch {
    setStatus("Ready · open a Git repository to begin");
  }
}

initialise();
