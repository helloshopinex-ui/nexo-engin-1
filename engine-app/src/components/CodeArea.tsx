import { useMemo, useRef } from 'react';

/**
 * A plain textarea with a highlighted `<pre>` underneath it.
 *
 * No editor library: the bundle already ships Babylon, and CodeMirror/Monaco
 * would add megabytes for what is a single-file HTML editor. The textarea holds
 * the caret, selection, undo stack and IME behaviour (all of which a hand-rolled
 * editor gets wrong), and the `<pre>` behind it only paints colour. Scroll
 * position, font metrics and padding are shared so the two layers line up
 * exactly, which is the one thing that makes this trick work.
 */
export function CodeArea({
  value,
  onChange,
  language = 'html',
  readOnly = false,
  ariaLabel,
  testId,
}: {
  value: string;
  onChange: (next: string) => void;
  language?: 'html' | 'css' | 'js' | 'json';
  readOnly?: boolean;
  ariaLabel: string;
  testId?: string;
}) {
  const preRef = useRef<HTMLPreElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const highlighted = useMemo(() => highlight(value, language), [value, language]);

  const syncScroll = () => {
    if (!preRef.current || !areaRef.current) return;
    preRef.current.scrollTop = areaRef.current.scrollTop;
    preRef.current.scrollLeft = areaRef.current.scrollLeft;
  };

  /** Tab indents instead of leaving the field (and Shift+Tab outdents). */
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const area = e.currentTarget;
    const { selectionStart: start, selectionEnd: end } = area;
    if (e.shiftKey) {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const slice = value.slice(lineStart, start);
      const remove = slice.endsWith('  ') ? 2 : slice.endsWith(' ') ? 1 : 0;
      if (!remove) return;
      const next = value.slice(0, start - remove) + value.slice(start);
      onChange(next);
      requestAnimationFrame(() => area.setSelectionRange(start - remove, end - remove));
      return;
    }
    const next = `${value.slice(0, start)}  ${value.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => area.setSelectionRange(start + 2, start + 2));
  };

  return (
    <div className="code-area" data-testid={testId}>
      <pre className="code-highlight" ref={preRef} aria-hidden="true" dangerouslySetInnerHTML={{ __html: highlighted }} />
      <textarea
        ref={areaRef}
        className="code-input"
        aria-label={ariaLabel}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        readOnly={readOnly}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={syncScroll}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

const ESCAPE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ESCAPE[c]);

/**
 * A small, token-based highlighter.
 *
 * It runs once per edit on the whole document, which is fine at the sizes this
 * editor is designed for (a single-file game, tens of KB). Tokens are produced
 * left-to-right so a string containing `<!--` cannot start a comment.
 */
export function highlight(source: string, language: 'html' | 'css' | 'js' | 'json'): string {
  if (language === 'html') return highlightHtml(source);
  if (language === 'json') {
    return escapeHtml(source)
      .replace(/("(?:\\.|[^"\\])*")(\s*:)?/g, (_m, str: string, colon?: string) =>
        colon ? `<span class="tok-key">${str}</span>${colon}` : `<span class="tok-str">${str}</span>`,
      )
      .replace(/\b(true|false|null)\b/g, '<span class="tok-lit">$1</span>')
      .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
  }
  return highlightCode(source, language);
}

function highlightHtml(source: string): string {
  let out = '';
  let i = 0;
  const lower = source.toLowerCase();
  while (i < source.length) {
    const comment = lower.indexOf('<!--', i);
    const tag = lower.indexOf('<', i);
    if (tag < 0 && comment < 0) {
      out += highlightText(source.slice(i));
      break;
    }
    const next = comment >= 0 && (tag < 0 || comment < tag) ? comment : tag;
    // Text before the next tag: CSS/JS are highlighted by their own tag context.
    out += highlightText(source.slice(i, next));
    i = next;
    if (comment === next) {
      const endComment = source.indexOf('-->', i);
      const stop = endComment < 0 ? source.length : endComment + 3;
      out += `<span class="tok-comment">${escapeHtml(source.slice(i, stop))}</span>`;
      i = stop;
      continue;
    }
    const endTag = source.indexOf('>', i);
    const stop = endTag < 0 ? source.length : endTag + 1;
    const raw = source.slice(i, stop);

    // <style> and <script> bodies are highlighted with their own grammar.
    const styleMatch = /^<style[^>]*>/i.exec(raw);
    const scriptMatch = /^<script[^>]*>/i.exec(raw);
    out += highlightTag(raw);
    i = stop;
    if (!/\/>$/.test(raw) && (styleMatch || scriptMatch)) {
      const closing = styleMatch ? '</style>' : '</script>';
      const closeAt = lower.indexOf(closing, i);
      const bodyEnd = closeAt < 0 ? source.length : closeAt;
      out += highlightCode(source.slice(i, bodyEnd), styleMatch ? 'css' : 'js');
      i = bodyEnd;
    }
  }
  return out;
}

function highlightTag(raw: string): string {
  const escaped = escapeHtml(raw);
  return escaped
    .replace(/^(&lt;\/?)([a-zA-Z0-9:-]+)/, '<span class="tok-punc">$1</span><span class="tok-tag">$2</span>')
    .replace(/([a-zA-Z-:]+)(=)(&quot;[^&]*?&quot;|'[^']*')/g, '<span class="tok-attr">$1</span><span class="tok-punc">$2</span><span class="tok-str">$3</span>');
}

function highlightText(text: string): string {
  return escapeHtml(text)
    .replace(/(&quot;[^&]*?&quot;)/g, '<span class="tok-str">$1</span>');
}

/**
 * CSS / JS / JSON tokeniser.
 *
 * It scans once instead of running regex passes over already-highlighted text.
 * The regex version rewrote the markup it had just produced — the keyword pass
 * matched the `class` inside `class="tok-comment"`, so a CSS comment came out as
 * `<span <span class="tok-kw">class</span>="tok-comment">`, i.e. broken HTML that
 * swallowed the rest of the line. Ordering is still the important part: comments
 * win over strings (an apostrophe inside a comment must not open a string),
 * templated strings may span lines, and keywords/numbers are only decorated while
 * inside code.
 */
function highlightCode(source: string, language: 'css' | 'js'): string {
  const keywords =
    language === 'css'
      ? null
      : /[A-Za-z_$][\w$]*/y;
  const numbers = /0[xX][0-9a-fA-F]+|\d*\.?\d+(?:[eE][+-]?\d+)?/y;
  const wordRe = /[A-Za-z_$][\w$-]*/y;
  const jsKeywords = new Set([
    'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'switch', 'case',
    'break', 'continue', 'new', 'class', 'extends', 'import', 'export', 'from', 'await', 'async',
    'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof', 'this', 'null', 'undefined',
    'true', 'false', 'do', 'in', 'of', 'delete', 'void', 'yield', 'super', 'static', 'get', 'set',
  ]);

  let out = '';
  let i = 0;
  const tick = (re: RegExp, at: number) => {
    re.lastIndex = at;
    const m = re.exec(source);
    return m ? m[0] : null;
  };

  while (i < source.length) {
    const rest = source.slice(i);

    // Comments first: `//`, `/* … */` (CSS too) and the `<!-- -->` HTML wrappers.
    if (rest.startsWith('//') && language === 'js') {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? source.length : end;
      out += `<span class="tok-com">${escapeHtml(source.slice(i, stop))}</span>`;
      i = stop;
      continue;
    }
    if (rest.startsWith('/*')) {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? source.length : end + 2;
      out += `<span class="tok-com">${escapeHtml(source.slice(i, stop))}</span>`;
      i = stop;
      continue;
    }

    // Strings: quoted on one line, backtick strings may span lines (templates).
    const quote = rest[0];
    if (quote === '"' || quote === "'" || quote === '`') {
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === '\\') {
          j += 2;
          continue;
        }
        if (source[j] === quote) break;
        if (quote !== '`' && source[j] === '\n') break;
        j += 1;
      }
      const stop = Math.min(source.length, source[j] === quote ? j + 1 : j);
      out += `<span class="tok-str">${escapeHtml(source.slice(i, stop))}</span>`;
      i = stop;
      continue;
    }

    // Numeric literals.
    const num = tick(numbers, i);
    if (num && /[0-9]/.test(quote)) {
      out += `<span class="tok-num">${escapeHtml(num)}</span>`;
      i += num.length;
      continue;
    }

    // Identifiers / keywords. In CSS the only words worth colouring are the
    // property names right before a colon and `@`-rules.
    const word = keywords ? tick(keywords, i) : tick(wordRe, i);
    if (word) {
      const after = source[i + word.length];
      if (language === 'js' && jsKeywords.has(word)) {
        out += `<span class="tok-kw">${escapeHtml(word)}</span>`;
      } else if (language === 'css' && /\s*:/.test(source.slice(i + word.length, i + word.length + 8)) && !after?.includes('(')) {
        out += `<span class="tok-attr">${escapeHtml(word)}</span>`;
      } else {
        out += escapeHtml(word);
      }
      i += word.length;
      continue;
    }

    // Anything else is a single character (punctuation, whitespace, symbols).
    out += escapeHtml(source[i]);
    i += 1;
  }
  return out;
}
