import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage, tokenizeSyntaxLine } from './syntax-highlight.js';

function assertSortedNonOverlapping(tokens, maxLen) {
  let prevEnd = 0;
  const validKinds = new Set([
    'comment',
    'string',
    'keyword',
    'number',
    'type',
    'fn',
    'prop',
  ]);
  for (const tok of tokens) {
    assert.ok(tok.start >= prevEnd, `Token overlap: ${tok.start} < ${prevEnd}`);
    assert.ok(tok.end > tok.start, `Empty token: ${tok.start}..${tok.end}`);
    assert.ok(tok.end <= maxLen, `Token exceeds length: ${tok.end} > ${maxLen}`);
    assert.ok(validKinds.has(tok.kind), `Unknown token kind: ${tok.kind}`);
    prevEnd = tok.end;
  }
}

function pick(text, tokens) {
  return tokens.map((t) => [t.kind, text.slice(t.start, t.end)]);
}

describe('detectLanguage', () => {
  it('detects all supported languages from paths and basenames', () => {
    assert.equal(detectLanguage('src/App.jsx'), 'js');
    assert.equal(detectLanguage('lib/index.mjs'), 'js');
    assert.equal(detectLanguage('scripts/run.cjs'), 'js');
    assert.equal(detectLanguage('types/foo.tsx'), 'ts');
    assert.equal(detectLanguage('styles/main.scss'), 'css');
    assert.equal(detectLanguage('package.json'), 'json');
    assert.equal(detectLanguage('public/index.html'), 'html');
    assert.equal(detectLanguage('assets/logo.svg'), 'html');
    assert.equal(detectLanguage('README.md'), 'markdown');
    assert.equal(detectLanguage('tools/build.py'), 'python');
    assert.equal(detectLanguage('cmd/server.go'), 'go');
    assert.equal(detectLanguage('src/lib.rs'), 'rust');
    assert.equal(detectLanguage('App.java'), 'java');
    assert.equal(detectLanguage('Main.kt'), 'java');
    assert.equal(detectLanguage('core/engine.cpp'), 'c');
    assert.equal(detectLanguage('Program.cs'), 'c');
    assert.equal(detectLanguage('scripts/deploy.sh'), 'shell');
    assert.equal(detectLanguage('.github/workflows/ci.yml'), 'yaml');
    assert.equal(detectLanguage('Dockerfile'), 'shell');
    assert.equal(detectLanguage('LICENSE'), null);
    assert.equal(detectLanguage(''), null);
    assert.equal(detectLanguage(null), null);
  });
});

describe('tokenizeSyntaxLine', () => {
  it('tokenizes JS/TS keywords, types, functions, props, strings, numbers, comments', () => {
    const line = "export const count: number = compute(item.value, 'ok', 42); // note";
    const tokens = tokenizeSyntaxLine(line, 'ts');
    assertSortedNonOverlapping(tokens, line.length);
    const pairs = pick(line, tokens);
    assert.deepEqual(pairs, [
      ['keyword', 'export'],
      ['keyword', 'const'],
      ['prop', 'count'],
      ['keyword', 'number'],
      ['fn', 'compute'],
      ['prop', 'value'],
      ['string', "'ok'"],
      ['number', '42'],
      ['comment', '// note'],
    ]);
  });

  it('recognizes PascalCase types and template strings in JSX/JS', () => {
    const line = 'const view = new IdeaDiffViewer(`file:${name}`);';
    const tokens = tokenizeSyntaxLine(line, 'js');
    assertSortedNonOverlapping(tokens, line.length);
    assert.deepEqual(pick(line, tokens), [
      ['keyword', 'const'],
      ['keyword', 'new'],
      ['fn', 'IdeaDiffViewer'],
      ['string', '`file:${name}`'],
    ]);

    const line2 = 'const x: Map<string, number> = new Set();';
    const tokens2 = tokenizeSyntaxLine(line2, 'ts');
    assertSortedNonOverlapping(tokens2, line2.length);
    assert.ok(tokens2.some((t) => t.kind === 'type' && line2.slice(t.start, t.end) === 'Map'));
  });

  it('tokenizes CSS properties, units, hex colors, comments, and functions', () => {
    const line = '  border-color: #ffd43b; width: calc(100% - 12px); /* accent */';
    const tokens = tokenizeSyntaxLine(line, 'css');
    assertSortedNonOverlapping(tokens, line.length);
    assert.deepEqual(pick(line, tokens), [
      ['prop', 'border-color'],
      ['number', '#ffd43b'],
      ['prop', 'width'],
      ['fn', 'calc'],
      ['number', '100%'],
      ['number', '12px'],
      ['comment', '/* accent */'],
    ]);
  });

  it('tokenizes JSON keys, strings, numbers, and literals', () => {
    const line = '  "retries": 3, "enabled": true, "label": "ok"';
    const tokens = tokenizeSyntaxLine(line, 'json');
    assertSortedNonOverlapping(tokens, line.length);
    assert.deepEqual(pick(line, tokens), [
      ['prop', '"retries"'],
      ['number', '3'],
      ['prop', '"enabled"'],
      ['keyword', 'true'],
      ['prop', '"label"'],
      ['string', '"ok"'],
    ]);
  });

  it('tokenizes HTML tags, attributes, values, and comments', () => {
    const line = '<button type="button" class="btn">OK</button> <!-- hi -->';
    const tokens = tokenizeSyntaxLine(line, 'html');
    assertSortedNonOverlapping(tokens, line.length);
    assert.deepEqual(pick(line, tokens), [
      ['keyword', 'button'],
      ['prop', 'type'],
      ['string', '"button"'],
      ['prop', 'class'],
      ['string', '"btn"'],
      ['keyword', 'button'],
      ['comment', '<!-- hi -->'],
    ]);
  });

  it('tokenizes Markdown headings, inline code, and links', () => {
    const h = '## Overview';
    assert.deepEqual(pick(h, tokenizeSyntaxLine(h, 'markdown')), [
      ['keyword', '## Overview'],
    ]);
    const body = 'Run `bun check` via [docs](https://example.com).';
    const tokens = tokenizeSyntaxLine(body, 'markdown');
    assertSortedNonOverlapping(tokens, body.length);
    assert.deepEqual(pick(body, tokens), [
      ['string', '`bun check`'],
      ['fn', '[docs]'],
      ['string', 'https://example.com'],
    ]);
  });

  it('tokenizes Python, Go, Rust, Java, C, Shell, and YAML', () => {
    const py = "def run(x): return x + 1 # comment";
    const pyTok = tokenizeSyntaxLine(py, 'python');
    assertSortedNonOverlapping(pyTok, py.length);
    assert.deepEqual(pick(py, pyTok), [
      ['keyword', 'def'],
      ['fn', 'run'],
      ['keyword', 'return'],
      ['number', '1'],
      ['comment', '# comment'],
    ]);

    const go = 'func main() { fmt.Println("hi") }';
    const goTok = tokenizeSyntaxLine(go, 'go');
    assertSortedNonOverlapping(goTok, go.length);
    assert.deepEqual(pick(go, goTok), [
      ['keyword', 'func'],
      ['fn', 'main'],
      ['fn', 'Println'],
      ['string', '"hi"'],
    ]);

    const rs = "pub fn get<'a>(x: &'a str) -> Option<i32> { None }";
    const rsTok = tokenizeSyntaxLine(rs, 'rust');
    assertSortedNonOverlapping(rsTok, rs.length);
    assert.ok(rsTok.some((t) => t.kind === 'keyword' && rs.slice(t.start, t.end) === 'pub'));
    assert.ok(rsTok.some((t) => t.kind === 'type' && rs.slice(t.start, t.end) === "'a"));
    assert.ok(rsTok.some((t) => t.kind === 'type' && rs.slice(t.start, t.end) === 'Option'));

    const java = '@Override public String name() { return "a"; }';
    const javaTok = tokenizeSyntaxLine(java, 'java');
    assertSortedNonOverlapping(javaTok, java.length);
    assert.ok(javaTok.some((t) => t.kind === 'type' && java.slice(t.start, t.end) === '@Override'));

    const cpp = '#include <vector>';
    const cppTok = tokenizeSyntaxLine(cpp, 'c');
    assertSortedNonOverlapping(cppTok, cpp.length);
    assert.equal(pick(cpp, cppTok)[0][0], 'keyword');

    const sh = 'export FOO="bar" # env';
    const shTok = tokenizeSyntaxLine(sh, 'shell');
    assertSortedNonOverlapping(shTok, sh.length);
    assert.deepEqual(pick(sh, shTok), [
      ['keyword', 'export'],
      ['string', '"bar"'],
      ['comment', '# env'],
    ]);

    const yml = 'enabled: true # flag';
    const ymlTok = tokenizeSyntaxLine(yml, 'yaml');
    assertSortedNonOverlapping(ymlTok, yml.length);
    assert.deepEqual(pick(yml, ymlTok), [
      ['prop', 'enabled'],
      ['keyword', 'true'],
      ['comment', '# flag'],
    ]);
  });

  it('caps tokenization at 2000 characters per line for performance', () => {
    const longLine = `${'const a = 1; '.repeat(260)}const tail = 99;`;
    assert.ok(longLine.length > 2000);
    const tokens = tokenizeSyntaxLine(longLine, 'js');
    assertSortedNonOverlapping(tokens, 2000);
    assert.ok(tokens.length > 0);
  });

  it('returns empty array for empty text or unknown language', () => {
    assert.deepEqual(tokenizeSyntaxLine('', 'js'), []);
    assert.deepEqual(tokenizeSyntaxLine('hello world', null), []);
    assert.deepEqual(tokenizeSyntaxLine('hello world', 'unknown'), []);
  });
});
