import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseLogLines, parseStructuredData } from './structured-view.js';

describe('parseStructuredData - JSON', () => {
  it('parses valid JSON with UTF-8 BOM and computes stats', () => {
    const raw = '\uFEFF{"name":"git-review","version":2,"flags":{"strict":true,"empty":null},"items":[1,2,3]}';
    const res = parseStructuredData(raw, 'package.json');
    assert.equal(res.ok, true);
    assert.equal(res.format, 'json');
    assert.equal(res.root.name, 'git-review');
    assert.equal(res.root.version, 2);
    assert.deepEqual(res.root.flags, { strict: true, empty: null });
    assert.deepEqual(res.root.items, [1, 2, 3]);
    assert.equal(res.stats.keys, 6);
    assert.equal(res.stats.depth, 3);
    assert.ok(res.stats.nodes >= 10);
  });

  it('handles JSON array root and empty objects', () => {
    const res = parseStructuredData('[{}, {"a": []}]', 'data.json');
    assert.equal(res.ok, true);
    assert.equal(res.format, 'json');
    assert.equal(res.stats.keys, 1);
    assert.equal(res.stats.nodes, 4);
    assert.equal(res.stats.depth, 3);
  });

  it('returns error on invalid JSON without throwing', () => {
    const res = parseStructuredData('{ "a": }', 'broken.json');
    assert.equal(res.ok, false);
    assert.equal(res.format, 'json');
    assert.equal(res.root, null);
    assert.ok(res.error && res.error.length > 0);
  });
});

describe('parseStructuredData - YAML', () => {
  it('parses nested mappings, comments, scalars, and quoted strings', () => {
    const yaml = [
      '---',
      '# top comment',
      'name: "git-review-lite" # inline comment',
      "color: '#ffd43b'",
      'hex_unquoted: #ff0000',
      'count: 42',
      'ratio: 3.14',
      'enabled: true',
      'disabled: false',
      'nothing: null',
      'tilde: ~',
      'nested:',
      '  host: localhost',
      '  port: 5173',
      '  "special:key": "line1\\nline2"',
      '  escaped_single: \'it\'\'s fine\'',
      '...',
    ].join('\n');

    const res = parseStructuredData(yaml, 'config.yaml');
    assert.equal(res.ok, true);
    assert.equal(res.format, 'yaml');
    assert.equal(res.root.name, 'git-review-lite');
    assert.equal(res.root.color, '#ffd43b');
    assert.equal(res.root.hex_unquoted, null); // '#' preceded by space starts comment
    assert.equal(res.root.count, 42);
    assert.equal(res.root.ratio, 3.14);
    assert.equal(res.root.enabled, true);
    assert.equal(res.root.disabled, false);
    assert.equal(res.root.nothing, null);
    assert.equal(res.root.tilde, null);
    assert.equal(res.root.nested.host, 'localhost');
    assert.equal(res.root.nested.port, 5173);
    assert.equal(res.root.nested['special:key'], 'line1\nline2');
    assert.equal(res.root.nested.escaped_single, "it's fine");
    assert.equal(res.stats.depth, 3);
  });

  it('parses sequences, inline mappings in sequences, and aligned sequences', () => {
    const yaml = [
      'steps:',
      '- name: install',
      '  run: bun install',
      '- name: check',
      '  run: bun run check',
      '  env:',
      '    CI: true',
      'tags:',
      '  - alpha',
      '  - beta',
      '  - 123',
    ].join('\n');

    const res = parseStructuredData(yaml, 'Taskfile.yml');
    assert.equal(res.ok, true);
    assert.equal(res.format, 'yaml');
    assert.equal(res.root.steps.length, 2);
    assert.deepEqual(res.root.steps[0], { name: 'install', run: 'bun install' });
    assert.deepEqual(res.root.steps[1], {
      name: 'check',
      run: 'bun run check',
      env: { CI: true },
    });
    assert.deepEqual(res.root.tags, ['alpha', 'beta', 123]);
  });

  it('parses inline arrays and inline objects', () => {
    const yaml = [
      'ports: [80, 443, "8080"]',
      'labels: { env: prod, tier: 1, active: true, note: "a: b" }',
      'nested_flow: [{ id: 1, tags: [x, y] }]',
    ].join('\n');

    const res = parseStructuredData(yaml, 'flow.yaml');
    assert.equal(res.ok, true);
    assert.deepEqual(res.root.ports, [80, 443, '8080']);
    assert.deepEqual(res.root.labels, { env: 'prod', tier: 1, active: true, note: 'a: b' });
    assert.deepEqual(res.root.nested_flow, [{ id: 1, tags: ['x', 'y'] }]);
  });

  it('parses literal (|) and folded (>) block scalars with chomping', () => {
    const yaml = [
      'literal: |',
      '  line one',
      '  line two',
      'stripped: |-',
      '  no newline',
      'folded: >',
      '  hello',
      '  world',
      '',
      '  next para',
      'after: ok',
    ].join('\n');

    const res = parseStructuredData(yaml, 'blocks.yml');
    assert.equal(res.ok, true);
    assert.equal(res.root.literal, 'line one\nline two\n');
    assert.equal(res.root.stripped, 'no newline');
    assert.equal(res.root.folded, 'hello world\nnext para\n');
    assert.equal(res.root.after, 'ok');
  });

  it('handles YAML tab indentation error gracefully', () => {
    const res = parseStructuredData('a:\n\tb: 1', 'bad.yml');
    assert.equal(res.ok, false);
    assert.equal(res.format, 'yaml');
    assert.ok(res.error);
  });
});

describe('parseLogLines', () => {
  it('handles empty text', () => {
    const res = parseLogLines('');
    assert.deepEqual(res.lines, []);
    assert.deepEqual(res.counts, { error: 0, warn: 0, info: 0, debug: 0, other: 0 });
  });

  it('classifies levels, bracket tokens, JSON levels, and ISO timestamps', () => {
    const log = [
      '2026-12-29T09:00:00.123Z [INFO] Server listening on :5173 (0 errors)',
      '2026-12-29 09:00:01,456 WARN Disk usage above 85%',
      '[2026-12-29T09:00:02Z] [ERROR] Failed to connect to database',
      '2026-12-29T09:00:03+08:00 DEBUG Cache miss for key=user:1',
      'FATAL: unrecoverable crash',
      'CRIT memory exhausted',
      'EXCEPTION NullPointerException in Worker',
      '{"ts":"2026-12-29T09:00:04Z","level":"warning","msg":"slow query"}',
      'TRACE entering parse()',
      'NOTICE reloaded config',
      'ERR socket hang up',
      '    at Object.<anonymous> (index.js:12:3)',
    ].join('\n');

    const res = parseLogLines(log);
    assert.equal(res.lines.length, 12);
    assert.equal(res.lines[0].level, 'info');
    assert.equal(res.lines[0].timestamp, '2026-12-29T09:00:00.123Z');
    assert.equal(res.lines[1].level, 'warn');
    assert.equal(res.lines[1].timestamp, '2026-12-29 09:00:01,456');
    assert.equal(res.lines[2].level, 'error');
    assert.equal(res.lines[2].timestamp, '2026-12-29T09:00:02Z');
    assert.equal(res.lines[3].level, 'debug');
    assert.equal(res.lines[3].timestamp, '2026-12-29T09:00:03+08:00');
    assert.equal(res.lines[4].level, 'error');
    assert.equal(res.lines[5].level, 'error');
    assert.equal(res.lines[6].level, 'error');
    assert.equal(res.lines[7].level, 'warn');
    assert.equal(res.lines[8].level, 'debug');
    assert.equal(res.lines[9].level, 'info');
    assert.equal(res.lines[10].level, 'error');
    assert.equal(res.lines[11].level, 'other');
    assert.equal(res.lines[11].lineNumber, 12);
    assert.deepEqual(res.counts, {
      error: 5,
      warn: 2,
      info: 2,
      debug: 2,
      other: 1,
    });
  });

  it('normalizes CRLF line endings cleanly', () => {
    const res = parseLogLines('INFO one\r\nWARN two\r\nERROR three');
    assert.equal(res.lines.length, 3);
    assert.equal(res.lines[0].text, 'INFO one');
    assert.equal(res.counts.info, 1);
    assert.equal(res.counts.warn, 1);
    assert.equal(res.counts.error, 1);
  });
});
