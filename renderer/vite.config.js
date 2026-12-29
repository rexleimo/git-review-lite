import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const gitService = require('../electron/git-service.cjs');
const codexService = require('../electron/codex-service.cjs');

let activeRepoRoot = process.env.GIT_REVIEW_REPO
  ? path.resolve(process.env.GIT_REVIEW_REPO)
  : path.resolve(root, '..');
let recentRepos = [activeRepoRoot];

function rememberRepo(repoPath) {
  const resolved = path.resolve(repoPath);
  const key = resolved.toLowerCase();
  const next = [resolved];
  for (const item of recentRepos) {
    if (path.resolve(item).toLowerCase() !== key) next.push(item);
    if (next.length >= 10) break;
  }
  recentRepos = next;
}

function resolveRepoRootForRequest() {
  return activeRepoRoot;
}

const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024;

function getHttpStatusForError(error) {
  if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return 404;
  if (error && error.code === 'INVALID_RANGE') return 416;
  if (error && error.code === 'PAYLOAD_TOO_LARGE') return 413;
  return 400;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        const err = new Error('请求体过大（超过 16MB 上限）');
        err.code = 'PAYLOAD_TOO_LARGE';
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (!text) {
          resolve({});
          return;
        }
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('请求体必须是 JSON 对象'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new Error('请求 JSON 格式无效'));
      }
    });

    req.on('error', (err) => {
      fail(err);
    });
  });
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function serveRawFile(req, res, repoRoot, filePath) {
  const info = gitService.resolveSafeRepoFilePath(repoRoot, filePath);
  const rangeHeader = req.headers.range;
  const parsedRange = gitService.parseHttpRange(rangeHeader, info.size);

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Accept-Ranges', 'bytes');

  if (parsedRange.type === 'invalid') {
    res.statusCode = 416;
    res.setHeader('Content-Range', `bytes */${info.size}`);
    res.end();
    return;
  }

  let start = 0;
  let end = info.size - 1;
  let statusCode = 200;

  if (parsedRange.type === 'ok') {
    start = parsedRange.start;
    end = parsedRange.end;
    statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`);
  }

  const contentLength = info.size === 0 ? 0 : (end - start + 1);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', info.mime);
  res.setHeader('Content-Length', String(contentLength));

  if (req.method === 'HEAD' || contentLength === 0) {
    res.end();
    return;
  }

  const stream = parsedRange.type === 'ok'
    ? fs.createReadStream(info.fullPath, { start, end })
    : fs.createReadStream(info.fullPath);

  req.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });

  stream.on('error', (error) => {
    if (!res.headersSent) {
      sendJson(res, getHttpStatusForError(error), { error: error.message || '读取文件失败' });
    } else if (!res.destroyed) {
      res.destroy();
    }
  });

  stream.pipe(res);
}

function gitReviewApiPlugin() {
  return {
    name: 'git-review-readonly-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.pathname === '/favicon.ico' && (req.method === 'GET' || req.method === 'HEAD')) {
          res.statusCode = 204;
          res.end();
          return;
        }
        next();
      });

      server.middlewares.use('/api/git', (req, res, next) => {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = reqUrl.pathname;
        const repoRoot = resolveRepoRootForRequest();

        try {
          if (pathname === '/repository' && req.method === 'GET') {
            return sendJson(res, 200, gitService.getRepositoryInfo(repoRoot));
          }

          if (pathname === '/choose-repository') {
            return sendJson(res, 501, {
              error: '网页预览模式不支持原生文件夹选择器，请使用 Electron 桌面端打开仓库。',
            });
          }

          if (pathname === '/commits' && req.method === 'GET') {
            const limitParam = reqUrl.searchParams.get('limit');
            const limit = limitParam ? Number(limitParam) : 20;
            const allParam = reqUrl.searchParams.get('all');
            const all = allParam === '1' || allParam === 'true';
            return sendJson(res, 200, gitService.getCommits(repoRoot, limit, { all }));
          }

          if (pathname === '/changes' && req.method === 'GET') {
            const mode = reqUrl.searchParams.get('mode') || 'working';
            const commit = reqUrl.searchParams.get('commit') || undefined;
            const scope = mode === 'commit' ? { mode, commit } : { mode };
            return sendJson(res, 200, gitService.getChanges(repoRoot, scope));
          }

          if (pathname === '/file-diff' && req.method === 'GET') {
            const filePath = reqUrl.searchParams.get('path') || '';
            if (!filePath) return sendJson(res, 400, { error: '缺少 path 参数' });
            const mode = reqUrl.searchParams.get('mode') || 'working';
            const commit = reqUrl.searchParams.get('commit') || undefined;
            const scope = mode === 'commit' ? { mode, commit } : { mode };
            return sendJson(res, 200, gitService.getFileDiff(repoRoot, filePath, scope));
          }

          if (pathname === '/files' && req.method === 'GET') {
            return sendJson(res, 200, gitService.listRepoFiles(repoRoot));
          }

          if (pathname === '/file' && req.method === 'GET') {
            const filePath = reqUrl.searchParams.get('path') || '';
            if (!filePath) return sendJson(res, 400, { error: '缺少 path 参数' });
            return sendJson(res, 200, gitService.readRepoFile(repoRoot, filePath));
          }

          if (pathname === '/raw' && (req.method === 'GET' || req.method === 'HEAD')) {
            const filePath = reqUrl.searchParams.get('path') || '';
            if (!filePath) return sendJson(res, 400, { error: '缺少 path 参数' });
            return serveRawFile(req, res, repoRoot, filePath);
          }

          if (pathname === '/working-groups' && req.method === 'GET') {
            return sendJson(res, 200, gitService.getWorkingGroups(repoRoot));
          }

          if (pathname === '/branches' && req.method === 'GET') {
            return sendJson(res, 200, gitService.getBranches(repoRoot));
          }

          if (pathname === '/blame' && req.method === 'GET') {
            const filePath = reqUrl.searchParams.get('path') || '';
            if (!filePath) return sendJson(res, 400, { error: '缺少 path 参数' });
            const ref = reqUrl.searchParams.get('ref') || undefined;
            return sendJson(res, 200, gitService.getFileBlame(repoRoot, filePath, ref));
          }

          if (pathname === '/worktrees' && req.method === 'GET') {
            return sendJson(res, 200, gitService.getWorktrees(repoRoot));
          }

          if (pathname === '/recent-repos' && req.method === 'GET') {
            const currentKey = path.resolve(repoRoot).toLowerCase();
            return sendJson(
              res,
              200,
              recentRepos.map((p) => ({
                path: p,
                name: path.basename(p) || p,
                isCurrent: path.resolve(p).toLowerCase() === currentKey,
              }))
            );
          }

          if (pathname === '/sqlite' && req.method === 'GET') {
            const filePath = reqUrl.searchParams.get('path') || '';
            if (!filePath) return sendJson(res, 400, { error: '缺少 path 参数' });
            const table = reqUrl.searchParams.get('table') || '';
            const limit = Number(reqUrl.searchParams.get('limit') || 100);
            const offset = Number(reqUrl.searchParams.get('offset') || 0);
            return sendJson(res, 200, gitService.readSqliteDatabase(repoRoot, filePath, { table, limit, offset }));
          }

          const postRoutes = new Map([
            ['/checkout', (body) => gitService.checkoutBranch(repoRoot, body.name)],
            ['/create-branch', (body) => gitService.createBranch(repoRoot, body.name, body.startPoint)],
            ['/stage', (body) => gitService.stageFiles(repoRoot, body.paths)],
            ['/unstage', (body) => gitService.unstageFiles(repoRoot, body.paths)],
            ['/discard', (body) => gitService.discardFiles(repoRoot, body.items)],
            ['/commit', (body) => gitService.commitChanges(repoRoot, body)],
            ['/undo-commit', () => gitService.undoLastCommit(repoRoot)],
            ['/revert', (body) => gitService.revertCommit(repoRoot, body.hash)],
            ['/pull', () => gitService.pullRemote(repoRoot)],
            ['/push', () => gitService.pushRemote(repoRoot)],
            ['/fetch', () => gitService.fetchRemote(repoRoot)],
            ['/apply-file', (body) => gitService.applyFileContent(repoRoot, body.filePath ?? body.path, body.content, Boolean(body.markResolved))],
            ['/switch-repository', (body) => {
              const nextRoot = gitService.resolveRepoRoot(String(body.path || ''));
              activeRepoRoot = nextRoot;
              rememberRepo(nextRoot);
              return gitService.getRepositoryInfo(nextRoot);
            }],
            ['/stage-hunk', (body) => gitService.stageHunk(repoRoot, body.filePath ?? body.path, body.patchText)],
            ['/unstage-hunk', (body) => gitService.unstageHunk(repoRoot, body.filePath ?? body.path, body.patchText)],
          ]);

          if (postRoutes.has(pathname) && req.method === 'POST') {
            const handler = postRoutes.get(pathname);
            readJsonBody(req)
              .then((body) => sendJson(res, 200, handler(body)))
              .catch((error) => {
                const message = error instanceof Error ? error.message : String(error);
                sendJson(res, getHttpStatusForError(error), { error: message });
              });
            return;
          }

          return next();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return sendJson(res, getHttpStatusForError(error), { error: message });
        }
      });

      server.middlewares.use('/api/codex', (req, res, next) => {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = reqUrl.pathname;
        const repoRoot = resolveRepoRootForRequest();

        if (pathname === '/status' && req.method === 'GET') {
          codexService
            .getStatus(repoRoot)
            .then((data) => sendJson(res, 200, data))
            .catch((error) => {
              const message = error instanceof Error ? error.message : String(error);
              sendJson(res, getHttpStatusForError(error), { error: message });
            });
          return;
        }

        if (pathname === '/threads' && req.method === 'GET') {
          const limitParam = reqUrl.searchParams.get('limit');
          const limit = limitParam ? Number(limitParam) : undefined;
          const targetRepo = reqUrl.searchParams.get('repoRoot') || repoRoot;
          codexService
            .listThreads(targetRepo, limit)
            .then((data) => sendJson(res, 200, data))
            .catch((error) => {
              const message = error instanceof Error ? error.message : String(error);
              sendJson(res, getHttpStatusForError(error), { error: message });
            });
          return;
        }

        if (pathname === '/thread-history' && req.method === 'GET') {
          const threadId = reqUrl.searchParams.get('threadId') || '';
          if (!threadId.trim()) {
            return sendJson(res, 400, { error: '缺少 threadId 参数' });
          }
          const limitParam = reqUrl.searchParams.get('limit');
          const limit = limitParam ? Number(limitParam) : undefined;
          codexService
            .getThreadHistory(threadId, { limit })
            .then((data) => sendJson(res, 200, data))
            .catch((error) => {
              const message = error instanceof Error ? error.message : String(error);
              sendJson(res, getHttpStatusForError(error), { error: message });
            });
          return;
        }

        if (pathname === '/events-since' && req.method === 'GET') {
          const lastSeqParam = reqUrl.searchParams.get('lastSeq');
          const lastSeq = lastSeqParam != null && lastSeqParam.trim() !== '' ? Number(lastSeqParam) : 0;
          return sendJson(res, 200, codexService.getEventsSince(lastSeq));
        }

        if (pathname === '/events' && req.method === 'GET') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
          res.write('retry: 1500\n: connected\n\n');

          let sentSeq = 0;
          const writeEvent = (ev) => {
            if (res.writableEnded || res.destroyed) return;
            if (typeof ev?.seq === 'number') {
              if (ev.seq <= sentSeq) return;
              sentSeq = ev.seq;
              res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
            } else {
              res.write(`data: ${JSON.stringify(ev)}\n\n`);
            }
          };

          const rawLastId = req.headers['last-event-id'] ?? reqUrl.searchParams.get('lastEventId');
          const lastEventId = rawLastId != null && String(rawLastId).trim() !== '' ? Number(rawLastId) : NaN;
          if (Number.isFinite(lastEventId) && lastEventId > 0 && typeof codexService.getEventsSince === 'function') {
            for (const ev of codexService.getEventsSince(lastEventId)) {
              writeEvent(ev);
            }
          }

          const unsubscribe = codexService.onEvent(writeEvent);

          const keepalive = setInterval(() => {
            if (!res.writableEnded && !res.destroyed) {
              res.write(': ping\n\n');
            }
          }, 25000);
          keepalive.unref?.();

          const cleanup = () => {
            clearInterval(keepalive);
            unsubscribe();
          };
          req.on('close', cleanup);
          res.on('close', cleanup);
          return;
        }

        const postRoutes = new Map([
          ['/dispatch', (body) => codexService.dispatchTask({ ...body, repoRoot: body.repoRoot || repoRoot })],
          ['/followup', (body) => codexService.sendFollowUp({ ...body, repoRoot: body.repoRoot || repoRoot })],
          ['/approve', (body) => codexService.respondApproval(body.requestId, body.decision)],
          ['/interrupt', (body) => codexService.interruptTurn({ threadId: body.threadId, turnId: body.turnId })],
          ['/open-desktop', (body) => codexService.openInCodexDesktop({ ...body, repoRoot: body.repoRoot || repoRoot })],
        ]);

        if (postRoutes.has(pathname) && req.method === 'POST') {
          const handler = postRoutes.get(pathname);
          readJsonBody(req)
            .then((body) => Promise.resolve(handler(body)))
            .then((data) => sendJson(res, 200, data))
            .catch((error) => {
              const message = error instanceof Error ? error.message : String(error);
              sendJson(res, getHttpStatusForError(error), { error: message });
            });
          return;
        }

        return next();
      });

      server.httpServer?.on('close', () => {
        codexService.shutdown();
      });
    },
  };
}

export default defineConfig({
  root,
  base: './',
  plugins: [react(), gitReviewApiPlugin()],
  build: { outDir: 'dist', emptyOutDir: true },
});
