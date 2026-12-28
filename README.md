# GitReviewLite

GitReviewLite is a small macOS desktop app for reviewing local Git changes. It focuses on the part that is useful during a quick review. Choose a repository, scan the changed files, read a familiar unified diff, mark files as reviewed, and keep a short local note.

The interface uses [Wild UI](https://github.com/inkloom-im/wild-ui) with React, while Wails keeps the desktop shell small and native to macOS.

It is intentionally not an IDE. There is no project index, cloud account, pull request service, or JavaScript runtime bundled into the app. The Go backend calls the Git executable already installed on the Mac, so Git LFS and the user's Git configuration continue to work.

## MVP features

- Native folder picker for local Git repositories
- Changed file list with status and line counts
- Unified diff view for working tree changes and the latest commit
- Local reviewed markers and per-file notes
- Dark, compact interface built for a quick review pass

## Build on macOS

Requirements are Bun, Go, Xcode Command Line Tools, and the Wails 3 CLI. Full Xcode and Node.js are not required.

```sh
bun install --cwd frontend
bun run --cwd frontend build
wails3 build
```

The packaged application is written to `bin/`.

For development, use the Bun runner explicitly so Node is not required.

```sh
wails3 dev -config ./build/config.yml
```

## Scope

The first version is local-first. It does not connect to GitHub and it does not try to replace an IDE's complete code navigation or pull request workflow. Those features can be considered later if the focused diff review workflow proves useful.

## License

MIT. See [LICENSE](LICENSE).
