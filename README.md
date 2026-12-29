# GitReviewLite

Official Website: https://git.rexai.top

GitReviewLite is a lightweight, strictly **read-only**, cross-platform desktop Git change reviewer powered by Electron, React, and **Wild UI** (`recipe="product"`, `wildness="wild"` — Classic Neo-Brutalism / Quaily Wild).

Open a local repository, switch across **Working Tree**, **Staged**, **Unstaged**, or any recent **Commit**, scan changed files in a collapsible file tree, and inspect differences in a **JetBrains IntelliJ IDEA-style** 3-column (`左侧` | `最终版本` | `右侧`), side-by-side, or unified diff viewer without ever modifying repository files.

## Features

- **Strictly read-only**: Runs local `git` with `GIT_OPTIONAL_LOCKS=0` and `-c core.quotepath=false`. Zero file writes and no mutations to your repository or index.
- **Cross-platform Git integration**: Uses `git` from `PATH` with `/usr/bin/git` fallback on macOS; native window chrome adapts per OS (`hiddenInset` on macOS).
- **Real Git conflict detection**: Automatically detects unmerged index statuses (`UU`, `AA`, `DD`, `AU`, `UA`, `DU`, `UD`) and conflict markers (`<<<<<<<` / `=======` / `>>>>>>>`, including diff3 `|||||||` bases) in Working Tree mode, reading `:1:` (common ancestor), `:2:` (ours), and `:3:` (theirs) read-only index stages.
- **IDEA-style Diff & 3-Column Review Viewer**:
  - **3-column default mode (`左侧` / `最终版本` / `右侧`)**: Pixel-locked dual SVG curved gutter bridges with `»` / `«` / `×` block selection arrows (`Shift+Click` to keep both sides), live read-only `最终版本` preview with recalculated line numbers, undo/redo (`Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z`), reset/batch apply, per-file decision persistence in `localStorage`, and 1-click **copy final result**
  - **Side-by-side view (`双栏`)**: Synchronized scroll panes with pixel-locked SVG curved gutter bridges
  - **Unified view (`统一`)**: Dual line numbers with intraline highlights
  - Word/token-level intraline highlights
  - 4 whitespace comparison modes (`none`, `trim`, `ignore-all`, `ignore-blank`)
  - Collapsible unchanged fragments, inline find (`Ctrl/Cmd+F`), keyboard navigation (`F7` / `Shift+F7`, `Alt+↑/↓`), and overview ruler
- **Wild UI Classic Neo-Brutalism Shell**:
  - Crisp light default theme (white paper `#FFFFFF`, newsprint recess `#F4F3EE`, `2px` `#111111` ink frames, hard offset shadows, `#FFD43B` brand yellow) with 1-click dark theme toggle
  - Persistent collapsible file tree with review progress bar, status badges, search, and flat/tree toggle
  - Local-only per-file review markers and notes drawer stored in `localStorage`

## Development & Verification

Requirements: Git, Node.js, and Bun.

```sh
bun install
bun run check
bun run build:renderer
bun run start
```

For browser preview against a local repository via the read-only Vite dev middleware (`/api/git/*`):

```sh
bunx vite --config renderer/vite.config.js
```

Set `GIT_REVIEW_REPO=/path/to/repo` to inspect a different local Git repository in Vite dev mode.

## Packaging (macOS)

```sh
bun run package:mac
open bin/GitReviewLite.app
```

Or use Task:

```sh
task package
task run
```

## Scope

GitReviewLite is a local-first, read-only code review tool. It does not connect to GitHub/GitLab and does not modify or write files in your repository.

## Website

The standalone static landing site lives in `website/` and deploys directly to Vercel at `https://git.rexai.top` (configured via root `vercel.json` with empty install/build commands and immutable caching for `/assets/*`).

## License

MIT. See [LICENSE](LICENSE).
