import xterm, {
  type IBufferCell,
  type IBufferLine,
  type Terminal,
} from '@xterm/headless';

import {
  type Flag,
  flags,
  paletteColour,
  rgbColour,
  type Run,
  type Style,
  tokenise,
} from './colour.js';

/** The size of the pseudo-terminal every TTY replay runs in. */
export const screenSize = { cols: 80, rows: 30 } as const;

/**
 * A headless terminal of the TTY Mode's size that keeps every line a command
 * writes, so a long session is recorded whole rather than its last screen.
 */
export function createTerminal(): Terminal {
  return new xterm.Terminal({
    ...screenSize,
    scrollback: 100_000,
    allowProposedApi: true,
  });
}

/**
 * The terminal's whole buffer as a user sees it, with colour tokens: a line
 * the terminal soft-wrapped is joined back into one, a line break the command
 * wrote stays, trailing spaces and trailing empty lines are dropped.
 */
export function renderScreen(terminal: Terminal): string {
  const buffer = terminal.buffer.active;
  const lines: Run[][] = [];
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    if (!line) {
      continue;
    }
    const runs = lineRuns(line, terminal.cols);
    const previous = lines.at(-1);
    if (line.isWrapped && previous) {
      previous.push(...runs);
    } else {
      lines.push(runs);
    }
  }

  const rendered = lines.map((runs) => tokenise(runs).replace(/ +$/, ''));
  while (rendered.at(-1) === '') {
    rendered.pop();
  }
  return rendered.map((line) => `${line}\n`).join('');
}

function lineRuns(line: IBufferLine, cols: number): Run[] {
  const runs: Run[] = [];
  let key = '';
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x);
    // The second half of a wide character has no width of its own.
    if (!cell || cell.getWidth() === 0) {
      continue;
    }
    const style = cellStyle(cell);
    const text = cell.getChars() || ' ';
    const cellKey = JSON.stringify(style);
    const previous = runs.at(-1);
    if (previous && cellKey === key) {
      previous.text += text;
    } else {
      runs.push({ style, text });
      key = cellKey;
    }
  }
  return runs;
}

function cellStyle(cell: IBufferCell): Style {
  const style: Style = {};
  const set: Record<Flag, number> = {
    bold: cell.isBold(),
    dim: cell.isDim(),
    italic: cell.isItalic(),
    underline: cell.isUnderline(),
    blink: cell.isBlink(),
    inverse: cell.isInverse(),
    hidden: cell.isInvisible(),
    strikethrough: cell.isStrikethrough(),
    overline: cell.isOverline(),
  };
  for (const flag of flags) {
    if (set[flag]) {
      style[flag] = true;
    }
  }

  if (cell.isFgPalette()) {
    style.fg = paletteColour(cell.getFgColor());
  } else if (cell.isFgRGB()) {
    style.fg = rgb(cell.getFgColor());
  }
  if (cell.isBgPalette()) {
    style.bg = paletteColour(cell.getBgColor());
  } else if (cell.isBgRGB()) {
    style.bg = rgb(cell.getBgColor());
  }
  return style;
}

function rgb(colour: number): string {
  return rgbColour((colour >> 16) & 0xff, (colour >> 8) & 0xff, colour & 0xff);
}
