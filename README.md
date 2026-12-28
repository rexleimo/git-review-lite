# GitReviewLite

GitReviewLite is a small macOS app for reviewing local Git changes. Choose a repository, scan changed files, read a unified diff, mark files as reviewed, and keep a short local note.

The desktop shell uses Electron and Node.js. The renderer uses React with Wild UI. Bun manages dependencies and runs the build scripts. Git commands run locally through the Git executable already installed on macOS, so Git LFS and the user's Git configuration continue to work.

## Features

- Native macOS folder picker for local Git repositories
- Changed file list with status and line counts
- Unified diff for working tree changes and the latest commit
- Local reviewed markers and per-file notes
- Compact dark interface for a quick review pass

## Build on macOS

Requirements are Git and Bun. Electron carries the Node.js runtime used by the desktop app.

```sh
bun install
bun run check
bun run package:mac
open bin/GitReviewLite.app
```

Or use Task.

```sh
task package
task run
```

## Scope

This is a local-first review tool. It does not connect to GitHub and does not try to replace an IDE's project index or code navigation.

## License

MIT. See [LICENSE](LICENSE).
