import { describe, expect, it } from 'vitest';
import { highlight } from '../components/CodeArea';
import { buildRunDocument } from '../state/htmlGameStore';
import { gameEntryDocument } from '../export/webExporter';

/**
 * The three pure pieces of the "upload an HTML game" feature. The browser suite
 * (`qa/suiteHtml.mjs`) proves the wiring; these pin the behaviour that is easy to
 * break silently — where the bridge lands, how a fragment is wrapped, and how the
 * source is tokenised before it is shown.
 */
describe('buildRunDocument', () => {
  const game = `<!doctype html>\n<html><head><title>Beach</title></head><body><canvas id="sea"></canvas></body></html>`;

  it('injects the console bridge as the first thing in <head>', () => {
    const out = buildRunDocument(game);
    const bridge = out.indexOf('__nexo');
    expect(bridge).toBeGreaterThan(0);
    expect(bridge).toBeLessThan(out.indexOf('<title>'));
    expect(out.indexOf('__nexo')).toBeLessThan(out.indexOf('<canvas'));
    // The game itself is untouched.
    expect(out).toContain('<canvas id="sea"></canvas>');
    expect(out).toContain('<title>Beach</title>');
  });

  it('exposes the host API and forwards console levels + errors', () => {
    const out = buildRunDocument(game);
    expect(out).toContain('window.NexoHost');
    // The bridge sends `console:<level>`; the panel maps log/warn/error from it.
    expect(out).toContain("send('console:' + level");
    expect(out).toContain("'log','warn','error'");
    expect(out).toContain("addEventListener('error'");
    expect(out).toContain('unhandledrejection');
  });

  it('handles a fragment with no <head> or <html>', () => {
    const out = buildRunDocument('<div id="app">hi</div><script>console.log(1)</script>');
    expect(out.startsWith('<!doctype html>')).toBe(true);
    expect(out.indexOf('__nexo')).toBeLessThan(out.indexOf('<div id="app">'));
    expect(out).toContain('<div id="app">hi</div>');
  });

  it('handles a document with <html> but no <head>', () => {
    const out = buildRunDocument('<html><body><p>x</p></body></html>');
    expect(out).toMatch(/<head>[\s\S]*__nexo[\s\S]*<\/head>/);
    expect(out.indexOf('__nexo')).toBeLessThan(out.indexOf('<p>x</p>'));
  });

  it('never loses the game when the source is a bare fragment', () => {
    const out = buildRunDocument('console.log("only a script")');
    expect(out).toContain('console.log("only a script")');
  });
});

describe('gameEntryDocument (export)', () => {
  it('keeps the uploaded source intact and drops a banner inside <html>', () => {
    const source = '<!doctype html><html><head><title>Sea</title></head><body><canvas></canvas></body></html>';
    const out = gameEntryDocument({ name: 'sea.html', source }, 'Sea');
    expect(out).toContain('<title>Sea</title>');
    expect(out).toContain('<canvas></canvas>');
    expect(out).toContain('sea.html');
    expect(out).toContain('exported from Nexo Engine');
  });

  it('wraps a fragment so the file is still a valid page', () => {
    const out = gameEntryDocument({ name: 'frag.html', source: '<canvas id="c"></canvas>' }, 'Frag & Co');
    expect(out.startsWith('<!doctype html>')).toBe(true);
    expect(out).toContain('<canvas id="c"></canvas>');
    expect(out).toContain('Frag &amp; Co'); // the title is escaped
  });
});

describe('highlight', () => {
  const spanCount = (html: string) => (html.match(/<span class="tok-/g) ?? []).length;

  it('tokenises markup, strings and comments without breaking the text', () => {
    const html = highlight('<p class="a">hi // not a comment</p><!-- real -->', 'html');
    expect(html).toContain('tok-com');
    expect(html).toContain('tok-str');
    expect(spanCount(html)).toBeGreaterThan(2);
  });

  it('keeps a comment that contains a quote from leaking into a string token', () => {
    const js = highlight('// it\'s fine\nconst a = "x";', 'js');
    // The apostrophe inside the comment must not open a string.
    expect(js).toContain('tok-com');
    expect(js.indexOf('tok-com')).toBeLessThan(js.indexOf('tok-str'));
  });

  it('escapes the source so it is safe to set as innerHTML', () => {
    const html = highlight('<script>alert(1)</script>', 'html');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;');
  });

  it('never drops characters (highlighting is lossless)', () => {
    const cases: Array<[string, 'html' | 'css' | 'js' | 'json']> = [
      ['<!doctype html><html><body id="x">héllo</body></html>', 'html'],
      ['body { color: #fff; /* note */ }', 'css'],
      ['const s = `tpl ${1 + 2}`; // done', 'js'],
      ['{"a": 1, "b": [true, null]}', 'json'],
    ];
    for (const [source, language] of cases) {
      const text = highlight(source, language)
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&');
      expect(text).toBe(source);
    }
  });
});
