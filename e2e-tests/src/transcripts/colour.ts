/**
 * Colour as readable tokens, the same in every Mode. A span of text in one
 * style opens with one token naming every attribute it carries and closes
 * with `[/]`, e.g. `[bold red]Error[/]`:
 *
 * - the 16 named colours: `black`, `red`, `green`, `yellow`, `blue`,
 *   `magenta`, `cyan`, `white` and their `bright-` variants;
 * - `bold`, `dim`, `italic`, `underline`, `blink`, `inverse`, `hidden`,
 *   `strikethrough`, `overline`;
 * - `fg:<n>` for the 256-colour palette, `fg:#rrggbb` for true colour;
 * - the same with `bg:` for the background, `bg:red` for a named one.
 *
 * A literal `[` is written as `[[`, so a token and a placeholder such as
 * `[ROOT]` can never be mistaken for output. The one exception is stdout under
 * `--json`: it is one JSON document and stays raw. A span never crosses a line
 * break: it closes at the end of a line and opens again on the next.
 */

export interface Style {
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  blink?: boolean;
  inverse?: boolean;
  hidden?: boolean;
  strikethrough?: boolean;
  overline?: boolean;
  /** A colour token without its `fg:`/`bg:` prefix: a name, `<n>` or `#rrggbb`. */
  fg?: string;
  bg?: string;
}

export interface Span {
  style: Style;
  text: string;
}

const namedColours = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
];

/** A palette colour: by name for the 16 named ones, by number above them. */
export function paletteColour(index: number): string {
  if (index < 8) {
    return namedColours[index] as string;
  }
  if (index < 16) {
    return `bright-${namedColours[index - 8] as string}`;
  }
  return String(index);
}

export function rgbColour(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

export const flags = [
  'bold',
  'dim',
  'italic',
  'underline',
  'blink',
  'inverse',
  'hidden',
  'strikethrough',
  'overline',
] as const;

export type Flag = (typeof flags)[number];

function token(style: Style): string {
  const parts: string[] = flags.filter((flag) => style[flag]);
  if (style.fg !== undefined) {
    parts.push(/^[a-z]/.test(style.fg) ? style.fg : `fg:${style.fg}`);
  }
  if (style.bg !== undefined) {
    parts.push(`bg:${style.bg}`);
  }
  return parts.join(' ');
}

/** The spans as text with colour tokens. */
export function tokenise(spans: Iterable<Span>): string {
  let result = '';
  for (const { style, text } of spans) {
    const open = token(style);
    result += text
      .split('\n')
      .map((line) => {
        const escaped = line.replaceAll('[', '[[');
        return open === '' || line === '' ? escaped : `[${open}]${escaped}[/]`;
      })
      .join('\n');
  }
  return result;
}

/**
 * Text with SGR escape sequences as it would read on a terminal, as spans of
 * one style each. Every other escape sequence stays in the text, and an SGR
 * code without a token throws, so nothing a command writes is hidden.
 */
export function parseSgr(text: string): Span[] {
  const spans: Span[] = [];
  let style: Style = {};
  let last = 0;
  // eslint-disable-next-line no-control-regex -- ESC starts every SGR sequence
  for (const match of text.matchAll(/\x1b\[([0-9;:]*)m/g)) {
    if (match.index > last) {
      spans.push({ style, text: text.slice(last, match.index) });
    }
    style = applySgr(style, match[1] ?? '');
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    spans.push({ style, text: text.slice(last) });
  }
  return spans;
}

function applySgr(current: Style, params: string): Style {
  const style = { ...current };
  const codes = (params === '' ? '0' : params)
    .split(/[;:]/)
    .map((code) => Number(code || '0'));

  const malformed = (): never => {
    throw new Error(`Malformed SGR sequence: \\x1b[${params}m`);
  };
  for (let code = codes.shift(); code !== undefined; code = codes.shift()) {
    if (code === 0) {
      for (const key of Object.keys(style)) {
        delete style[key as keyof Style];
      }
    } else if (code === 1) {
      style.bold = true;
    } else if (code === 2) {
      style.dim = true;
    } else if (code === 3) {
      style.italic = true;
    } else if (code === 4) {
      style.underline = true;
    } else if (code === 5) {
      style.blink = true;
    } else if (code === 7) {
      style.inverse = true;
    } else if (code === 8) {
      style.hidden = true;
    } else if (code === 9) {
      style.strikethrough = true;
    } else if (code === 53) {
      style.overline = true;
    } else if (code === 25) {
      delete style.blink;
    } else if (code === 28) {
      delete style.hidden;
    } else if (code === 55) {
      delete style.overline;
    } else if (code === 22) {
      delete style.bold;
      delete style.dim;
    } else if (code === 23) {
      delete style.italic;
    } else if (code === 24) {
      delete style.underline;
    } else if (code === 27) {
      delete style.inverse;
    } else if (code === 29) {
      delete style.strikethrough;
    } else if (code >= 30 && code <= 37) {
      style.fg = paletteColour(code - 30);
    } else if (code >= 90 && code <= 97) {
      style.fg = paletteColour(code - 90 + 8);
    } else if (code >= 40 && code <= 47) {
      style.bg = paletteColour(code - 40);
    } else if (code >= 100 && code <= 107) {
      style.bg = paletteColour(code - 100 + 8);
    } else if (code === 39) {
      delete style.fg;
    } else if (code === 49) {
      delete style.bg;
    } else if (code === 38 || code === 48) {
      const key = code === 38 ? 'fg' : 'bg';
      const model = codes.shift();
      if (model === 5) {
        style[key] = paletteColour(codes.shift() ?? malformed());
      } else if (model === 2) {
        const [r, g, b] = codes.splice(0, 3);
        style[key] = rgbColour(
          r ?? malformed(),
          g ?? malformed(),
          b ?? malformed(),
        );
      } else {
        malformed();
      }
    } else {
      throw new Error(
        `SGR code ${code} has no colour token: \\x1b[${params}m. Add one in colour.ts.`,
      );
    }
  }
  return style;
}
