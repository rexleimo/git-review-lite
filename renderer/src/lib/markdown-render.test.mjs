import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInlineMarkdown,
  parseMarkdown,
  sanitizeImageUrl,
  sanitizeLinkUrl,
} from './markdown-render.js';

describe('sanitizeLinkUrl & sanitizeImageUrl', () => {
  it('allows safe link schemes and relative paths', () => {
    assert.equal(sanitizeLinkUrl('https://example.com/docs'), 'https://example.com/docs');
    assert.equal(sanitizeLinkUrl('http://localhost:3000/test'), 'http://localhost:3000/test');
    assert.equal(sanitizeLinkUrl('mailto:hi@example.com'), 'mailto:hi@example.com');
    assert.equal(sanitizeLinkUrl('#section-1'), '#section-1');
    assert.equal(sanitizeLinkUrl('./docs/guide.md'), './docs/guide.md');
    assert.equal(sanitizeLinkUrl('../README.md#install'), '../README.md#install');
    assert.equal(sanitizeLinkUrl('docs/api.md'), 'docs/api.md');
  });

  it('rejects javascript:, vbscript:, data:, file:, and protocol-relative links', () => {
    assert.equal(sanitizeLinkUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeLinkUrl('  JaVaScRiPt:alert(1)'), null);
    assert.equal(sanitizeLinkUrl('java\tscript:alert(1)'), null);
    assert.equal(sanitizeLinkUrl('vbscript:msgbox(1)'), null);
    assert.equal(sanitizeLinkUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(sanitizeLinkUrl('file:///etc/passwd'), null);
    assert.equal(sanitizeLinkUrl('//evil.example/x'), null);
  });

  it('allows only safe http(s) and relative image sources', () => {
    assert.equal(sanitizeImageUrl('https://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
    assert.equal(sanitizeImageUrl('./assets/shot.webp'), './assets/shot.webp');
    assert.equal(sanitizeImageUrl('images/demo.jpg'), 'images/demo.jpg');
    assert.equal(sanitizeImageUrl('data:image/svg+xml,<svg onload=alert(1)>'), null);
    assert.equal(sanitizeImageUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeImageUrl('vbscript:x'), null);
    assert.equal(sanitizeImageUrl('mailto:a@b.com'), null);
    assert.equal(sanitizeImageUrl('//evil.example/img.png'), null);
  });
});

describe('parseInlineMarkdown', () => {
  it('parses bold, italic, strikethrough, inline code, links, and images', () => {
    const tokens = parseInlineMarkdown(
      'Mix **bold**, *em*, ~~old~~, `code`, [site](https://example.com), and ![pic](./a.png).'
    );
    assert.ok(tokens.some((t) => t.type === 'strong' && t.children[0].value === 'bold'));
    assert.ok(tokens.some((t) => t.type === 'em' && t.children[0].value === 'em'));
    assert.ok(tokens.some((t) => t.type === 'del' && t.children[0].value === 'old'));
    assert.ok(tokens.some((t) => t.type === 'code' && t.value === 'code'));
    assert.ok(
      tokens.some(
        (t) =>
          t.type === 'link' &&
          t.href === 'https://example.com' &&
          t.children[0].value === 'site'
      )
    );
    assert.ok(
      tokens.some((t) => t.type === 'image' && t.src === './a.png' && t.alt === 'pic')
    );
  });

  it('does not treat underscores inside identifiers as italics', () => {
    const tokens = parseInlineMarkdown('call foo_bar_baz now');
    assert.deepEqual(tokens, [{ type: 'text', value: 'call foo_bar_baz now' }]);
  });

  it('supports multi-backtick code spans and balanced parentheses in links', () => {
    const codeToks = parseInlineMarkdown('Use ``a `b` c`` inline');
    assert.ok(codeToks.some((t) => t.type === 'code' && t.value === 'a `b` c'));

    const linkToks = parseInlineMarkdown(
      '[wiki](https://en.wikipedia.org/wiki/Markdown_(software))'
    );
    assert.equal(linkToks.length, 1);
    assert.equal(linkToks[0].type, 'link');
    assert.equal(linkToks[0].href, 'https://en.wikipedia.org/wiki/Markdown_(software)');
  });

  it('sanitizes XSS links and data images to harmless plain text', () => {
    const tokens = parseInlineMarkdown(
      '[bad](javascript:alert(1)) [data](data:text/html,hi) ![x](data:image/svg+xml,boom)'
    );
    assert.equal(tokens.filter((t) => t.type === 'link').length, 0);
    assert.equal(tokens.filter((t) => t.type === 'image').length, 0);
    const joined = tokens.map((t) => t.value || '').join('');
    assert.ok(joined.includes('bad'));
    assert.ok(joined.includes('data'));
    assert.ok(joined.includes('x'));
  });
});

describe('parseMarkdown', () => {
  it('parses headings (1-6), paragraphs, and horizontal rules', () => {
    const md = [
      '# Title 1',
      '## Title 2 ##',
      '###### Level 6',
      '',
      'First line',
      'second line.',
      '',
      '---',
    ].join('\n');
    const blocks = parseMarkdown(md);
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[0].level, 1);
    assert.equal(blocks[0].text, 'Title 1');
    assert.equal(blocks[1].type, 'heading');
    assert.equal(blocks[1].level, 2);
    assert.equal(blocks[1].text, 'Title 2');
    assert.equal(blocks[2].type, 'heading');
    assert.equal(blocks[2].level, 6);
    assert.equal(blocks[3].type, 'paragraph');
    assert.equal(blocks[3].tokens[0].value, 'First line second line.');
    assert.equal(blocks[4].type, 'hr');
  });

  it('parses fenced code blocks with language and preserves raw content', () => {
    const md = '```js\nconst x = "<script>";\nconsole.log(x);\n```';
    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 1);
    assert.deepEqual(blocks[0], {
      type: 'code',
      lang: 'js',
      code: 'const x = "<script>";\nconsole.log(x);',
    });
  });

  it('parses nested blockquotes', () => {
    const md = '> Outer quote\n> > Inner quote\n> \n> - item a';
    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'blockquote');
    assert.equal(blocks[0].blocks[0].type, 'paragraph');
    assert.equal(blocks[0].blocks[1].type, 'blockquote');
    assert.equal(blocks[0].blocks[2].type, 'list');
  });

  it('parses ordered, unordered, task, and nested lists', () => {
    const md = [
      '- [x] done item',
      '- [ ] pending item',
      '- normal item',
      '  - nested child',
      '',
      '1. first',
      '2. second',
    ].join('\n');
    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 2);

    const ul = blocks[0];
    assert.equal(ul.type, 'list');
    assert.equal(ul.ordered, false);
    assert.equal(ul.items.length, 3);
    assert.equal(ul.items[0].checked, true);
    assert.equal(ul.items[1].checked, false);
    assert.equal(ul.items[2].checked, null);
    assert.equal(ul.items[2].blocks?.[0]?.type, 'list');
    assert.equal(ul.items[2].blocks?.[0]?.items?.[0]?.tokens?.[0]?.value, 'nested child');

    const ol = blocks[1];
    assert.equal(ol.type, 'list');
    assert.equal(ol.ordered, true);
    assert.equal(ol.items.length, 2);
  });

  it('parses GFM tables with column alignments and escaped pipes', () => {
    const md = [
      '| Name | Count | Notes |',
      '| :--- | :---: | ---: |',
      '| alpha | 1 | a \\| b |',
      '| **beta** | 2 | ok |',
    ].join('\n');
    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 1);
    const tbl = blocks[0];
    assert.equal(tbl.type, 'table');
    assert.deepEqual(tbl.align, ['left', 'center', 'right']);
    assert.equal(tbl.headers.length, 3);
    assert.equal(tbl.rows.length, 2);
    assert.equal(tbl.rows[0][2][0].value, 'a | b');
    assert.equal(tbl.rows[1][0][0].type, 'strong');
  });

  it('handles empty input and CRLF line endings cleanly', () => {
    assert.deepEqual(parseMarkdown(''), []);
    assert.deepEqual(parseMarkdown(null), []);
    const blocks = parseMarkdown('# Hi\r\n\r\nParagraph');
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[1].type, 'paragraph');
  });
});
