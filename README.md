# GitReviewLite

Official Website: https://git.rexai.top

**Code editors write code. GitReviewLite is a dedicated, AI-era Git review desk.**

Built with Electron, React, and **Wild UI** (`recipe="product"`, `wildness="wild"` — Classic Neo-Brutalism), GitReviewLite pairs a **JetBrains IntelliJ IDEA-style 3-column diff workbench** (`左侧` | `最终版本` | `右侧`) with a **GitHub Desktop-paced Git workflow**, **graphical Commit Graph**, **Codex / ChatGPT Agent Review Triage bundling**, a **first-run interactive onboarding tour**, and an **all-artifact read-only previewer** — without turning into another bloated code editor.

## Why GitReviewLite?

| Dimension | GitReviewLite (`v0.5.1`) | IDEs & Code Editors | Terminal & AI Chat |
| --- | --- | --- | --- |
| **Core Focus** | Pure review desk (zero accidental edits) | Full editing, indexing & LSP | Text scrolling & chat snippets |
| **Diff Craft** | Default 3-column curved ribbons, bidirectional `»` / `«` / `×` & undo stack | Mostly side-by-side or unified diff | Plain line-by-line output |
| **Artifact Review** | Video, audio, images, SVG, Markdown/Mermaid, CSV/JSON/YAML, **SQLite**, PDF, Hex | Requires multiple third-party plugins | No visual preview |
| **History & Branches** | Color-coded **Commit Graph**, branch/tag badges, per-commit tree, Worktree switcher | Scattered menus or extra windows | ASCII logs & manual `cd` |
| **Review Tracking** | Built-in reviewed/unreviewed checklist, progress bar, local file notes & first-run interactive spotlight onboarding (`? 引导`) | None by default | None |
| **AI Agent Handoff** | Inline `+ / C` tags + file notes + changed-file progress auto-bundled to local Codex / ChatGPT Agent with live streaming & approvals | Manual copy-paste | Manual chat snippets |

## Key Capabilities

- **IDEA-Style 3-Column Diff & 4-Color Semantics**
  - **3-column default (`左侧` / `最终版本` / `右侧`)**: Pixel-locked dual SVG curved gutter bridges, `»` / `«` / `×` adoption arrows (`Shift+Click` to keep both sides), hover range highlights, recalculated final line numbers, undo/redo (`Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z`), per-file decision persistence, and 1-click copy.
  - **Side-by-side (`双栏`) & Unified (`统一`)** modes, word/token intraline highlights, 4 whitespace modes, collapsible unchanged blocks, inline find (`Ctrl/Cmd+F`), keyboard diff jump (`F7` / `Shift+F7`, `Alt+↑/↓`), and overview ruler.
  - **Strict 4-color discipline**: Blue (modified), Green (added), Gray (deleted), Red (reserved strictly for real 3-way merge conflicts `UU`/`AA`/`DD`/etc. and conflict markers).
- **Graphical Commit Graph & History Tree**
  - Deterministic `--topo-order` SVG lane graph in the **历史** tab with circular node markers (solid commit, hollow ring merge, yellow-ring `HEAD`), branch/tag pills, and **全部分支 / 当前分支** scope toggle.
  - Expanding any commit shows its changed-file directory tree plus 1-click **回滚 (Revert)** and **建分支 (Create Branch)** actions.
- **Single-Hunk Staging & Everyday Git Workflow**
  - Tree-structured **已暂存 (Staged)** and **未暂存 (Unstaged)** groups with folder-level batch stage/unstage.
  - **Single-hunk staging / unstaging** (`+ 暂存此块` / `− 撤回此块`), including automatic Windows CRLF line-ending alignment for `git apply --cached --unidiff-zero`.
  - Bottom commit box, undo last commit (soft reset), branch switch/create, fetch/pull/push with ahead/behind counters.
- **Inline Git Blame & Commit Popover**
  - Toggle `Blame` directly in the diff toolbar to inspect grouped commit ownership per line, open a commit detail card, and jump straight to that commit's 3-column diff.
- **Multi-Repo & Git Worktree Switcher (`WT N`)**
  - Switch seamlessly between recent local repositories (persisted, up to 10) and parallel Git Worktrees from the top bar.
- **Global Command Palette (`Ctrl/Cmd + K`)**
  - Filter files, branches, worktrees, recent repositories, quick actions, onboarding replay, and keyboard shortcuts from one Wild UI modal.
- **Codex / ChatGPT Agent Review Triage & Full Review Bundling (`⚡ Codex Agent`)**
  - **Discoverable controls everywhere**: Prominent topbar `⚡ Codex Agent` CTA with combined open-item count, wrapping diff toolbar (`+ 标注 (C)` / `⚡ Codex`), diff footer `⚡ 汇总发给 Codex`, red-framed `×` ignore buttons, and active/hover gutter `+` triggers.
  - **Full review bundling**: Automatically merges checked inline annotations, deduplicated local file notes (`审查备注`), changed file list, and reviewed/unreviewed progress into one structured Markdown prompt — with toggleable bundle chips, live prompt preview, and zero-annotation whole-review dispatch.
  - **Live local Codex bridge**: Connects via local `codex app-server --listen stdio://` JSON-RPC 2.0, streams output with reconnect replay and persisted thread history recovery, pins interactive approval cards (`允许一次` / `本会话允许` / `拒绝`), offers `+ 附带当前 Review 汇总` for follow-ups, and opens threads in Codex Desktop (`codex://`).
- **First-Run Interactive Onboarding Tour (`? 引导`)**
  - Launches a non-blocking 5-step Neo-Brutalist spotlight tour automatically on first visit (`localStorage` persisted per version): Welcome → Sidebar → 3-column Diff (`« / » / × / +`) → `⚡ Codex Agent` bundling → Shortcuts.
  - Dismiss anytime with `×` or `Esc`, jump straight to `Codex Agent` on the final step, and replay anytime from the topbar **`? 引导`** button or `Ctrl/Cmd + K` (`重新查看新手引导`).
- **All-Artifact Read-Only Repository Browser (`文件` tab)**
  - **Media**: Video & audio with HTTP Range 206 streaming, speed & loop controls; PNG/JPG/WebP zoom with transparency checkerboard; SVG preview + source.
  - **Docs & Data**: Safe Markdown rendering + theme-aware Mermaid diagrams; CSV/TSV sticky-header tables; JSON/YAML/TOML structured views; zero-dependency **SQLite** (`.db` / `.sqlite` / `.sqlite3` / `.db3`) read-only table pagination & schema viewer via built-in `node:sqlite`.
  - **Developer Files**: 60+ language read-only syntax highlighting, colored filterable logs, sandboxed HTML preview, PDF viewer, font specimen preview, and binary Hex dump.

## Safety Model

Code, diff, and file browsing (including SQLite inspection) are **strictly read-only**: no cursor editing, no background file watchers mutating files, and no cloud uploads or accounts. Local `git` reads use `GIT_OPTIONAL_LOCKS=0` and `-c core.quotepath=false`. Repository state only changes when you explicitly trigger a Git action (stage/unstage hunk or file, discard, commit, undo, revert, checkout/create branch, pull/push, or apply final 3-column diff result).

## Development & Verification

Requirements: **Git**, **Node.js 24+** (for built-in `node:sqlite`), and **Bun**.

```sh
bun install
bun run check          # syntax checks + unit tests + Vite production build
bun run build:renderer
bun run start          # launch Electron desktop app
```

For browser preview against a local repository via the Vite dev middleware (`/api/git/*`):

```sh
bunx vite --config renderer/vite.config.js
```

Set `GIT_REVIEW_REPO=/path/to/repo` to inspect another local Git repository in Vite dev mode.

## Downloads & Packaging

Prebuilt **macOS (arm64)** and **Windows (x64)** archives with `SHA256SUMS.txt` are built automatically by GitHub Actions on every `v*` tag:

- Latest Release: https://github.com/rexleimo/git-review-lite/releases/latest

Local packaging commands:

```sh
bun run package:mac    # outputs macOS app bundle under bin/
bun run package:win    # outputs Windows build under bin/
```

> Note: Release builds are currently unsigned community ZIPs; follow your OS prompt when opening for the first time, or verify integrity with `SHA256SUMS.txt`.

## Website

The standalone zero-build bilingual (`中文 / EN`) landing site lives in `website/` and deploys directly to Vercel at https://git.rexai.top (configured via root `vercel.json`).

## License

MIT. See [LICENSE](LICENSE).
