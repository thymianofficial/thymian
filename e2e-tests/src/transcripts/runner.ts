import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

import pty from '@homebridge/node-pty-prebuilt-multiarch';

import { checkOutputInvariants } from '../output-invariants.js';
import { parseSgr, type Span, tokenise } from './colour.js';
import {
  type AnswerScript,
  type Mode,
  modeArgs,
  noAnswers,
  projectDir,
  type Scenario,
} from './scenario.js';
import {
  createTerminal,
  plainText,
  renderLines,
  screenLines,
  screenSize,
} from './screen.js';

/**
 * What a Scenario is replayed against: a display name for the Transcript's
 * command line, the command to spawn, the arguments that precede the
 * Scenario's own, and the environment to start from.
 */
export interface Binary {
  name: string;
  cmd: string;
  args: string[];
  env: Record<string, string>;
}

const replayTimeoutMs = 60_000;

/** Values a Transcript shows as placeholders, beyond the replay's own paths. */
const versions = [
  '0.0.0-PLACEHOLDER',
  JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'packages',
        'thymian',
        'package.json',
      ),
      'utf-8',
    ),
  ).version as string,
  process.env.THYMIAN_E2E_VERSION,
].filter((version): version is string => Boolean(version));

/**
 * Patterns for values that change on every replay. The Transcript shows the
 * placeholder; a new source of variance needs a new entry here, never a
 * wildcard in a Transcript.
 */
const variance: [RegExp, string][] = [
  // Report folder names: `<createdAt>-<id8>`.
  [/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}/g, '[REPORT_DIR]'],
  // The time a report was generated, to the minute.
  [/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/g, '[TIMESTAMP]'],
];

/**
 * Replay one Scenario in one Mode against `binary`, in TTY with one of its
 * Answer Scripts, and give back its Transcript text. Each replay starts from a fresh copy of the Scenario's
 * `project/` folder and its own home and XDG directories, so the user's own
 * setup cannot reach a Transcript. A replay whose output breaks an output
 * invariant fails, so no Transcript can record a broken contract.
 */
export async function replay(
  scenario: Scenario,
  mode: Mode,
  binary: Binary,
  script: AnswerScript = noAnswers,
): Promise<string> {
  const base = mkdtempSync(join(tmpdir(), 'thymian-transcript-'));
  try {
    const root = join(base, 'root');
    const home = join(base, 'home');
    mkdirSync(root);
    mkdirSync(home);
    if (existsSync(projectDir(scenario))) {
      cpSync(projectDir(scenario), root, { recursive: true });
    }

    const normalise = normaliser(root, home);
    const before = readTree(root);
    const result = await (
      mode === 'tty'
        ? spawnTty(binary, scenario, script, root, home)
        : spawnPiped(binary, scenario, root, home, mode)
    ).catch((error: unknown) => {
      throw error instanceof Error
        ? new Error(normalise(error.message), { cause: error })
        : error;
    });
    const after = readTree(root);

    assertInvariants(scenario, mode, result, normalise);
    return normalise(
      formatTranscript(
        [binary.name, ...modeArgs(scenario, mode)].join(' '),
        mode,
        result,
        before,
        after,
      ),
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

/** What a replay wrote: the rendered screen in a terminal, else both streams. */
type SpawnResult =
  | { screen: string; exitCode: number }
  | { stdout: string; stderr: string; exitCode: number };

/** Variables of the replaying machine that change how a command colours. */
const inheritedVariance = new Set([
  'FORCE_COLOR',
  'NO_COLOR',
  'CI',
  'TERM',
  'COLORTERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
]);

function childEnv(
  binary: Binary,
  scenario: Scenario,
  home: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(binary.env)) {
    // Colour is never forced either way, and no THYMIAN_* setting of the
    // machine running the replay reaches the child. What the terminal is and
    // how many colours it has is the Mode's alone: the pseudo-terminal's in
    // TTY, none in a pipe, so the developer's own terminal cannot leak in.
    if (inheritedVariance.has(key) || key.startsWith('THYMIAN_')) {
      continue;
    }
    env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    THYMIAN_FEEDBACK: 'never',
    ...scenario.env,
  };
}

/** How long an Answer Script waits for each prompt before the replay fails. */
const promptTimeoutMs = 10_000;
/**
 * How long the screen must stay unchanged before it is recorded or the next
 * key is sent, so a prompt is recorded whole and each key lands on the
 * prompt's settled state.
 */
const quietMs = 100;
/** A command that never falls quiet is recorded after this long anyway. */
const settleCapMs = 2_000;

/** What each key name of an Answer Script sends; anything else is literal text. */
const keySequences: Record<string, string> = {
  '⏎': '\r',
  space: ' ',
  '↑': '\x1b[A',
  '↓': '\x1b[B',
};

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The TTY Mode: a real pseudo-terminal of a fixed size, its output rendered
 * the way a terminal shows it. Interactivity stays decided by the command's
 * own `isTTY`; nothing tells it that it is being replayed.
 *
 * The Answer Script is driven step by step: wait until the step's prompt
 * shows in the lines rendered since the previous prompt, record those lines
 * and a `⟶ keys: …` line, send the keys. The previous prompt's lines are
 * recorded again in the next step, as its answer rewrote them. Once the
 * command ends, the rest of the screen is recorded.
 */
async function spawnTty(
  binary: Binary,
  scenario: Scenario,
  script: AnswerScript,
  root: string,
  home: string,
): Promise<SpawnResult> {
  const terminal = createTerminal();
  const child = pty.spawn(
    binary.cmd,
    [...binary.args, ...modeArgs(scenario, 'tty')],
    {
      name: 'xterm-256color',
      ...screenSize,
      cwd: root,
      env: { ...childEnv(binary, scenario, home), TERM: 'xterm-256color' },
    },
  );

  let lastOutput = Date.now();
  let exitCode: number | undefined;
  child.onData((data) => {
    lastOutput = Date.now();
    terminal.write(data);
  });
  // node-pty reports the exit only once the terminal's output is drained.
  const exited = new Promise<number>((done) =>
    child.onExit(({ exitCode: code }) => {
      exitCode = code;
      done(code);
    }),
  );
  // The screen, once everything written so far is parsed.
  const lines = () =>
    new Promise<Span[][]>((done) =>
      terminal.write('', () => done(screenLines(terminal))),
    );
  const settle = async (since: number) => {
    const cap = since + settleCapMs;
    while (
      exitCode === undefined &&
      Date.now() < cap &&
      Date.now() - Math.max(lastOutput, since) < quietMs
    ) {
      await sleep(10);
    }
  };
  const fail = async (problem: string): Promise<never> => {
    const soFar = renderLines(await lines());
    throw new Error(
      `Scenario ${scenario.name} (${ttyLabel(script)}): ${problem}` +
        `\n\nscreen so far:\n${soFar}`,
    );
  };

  // The first line the next step's prompt may show on.
  let mark = 0;
  try {
    const recorded: string[] = [];
    for (const step of script.steps) {
      const shownAt = await waitForPrompt(step.prompt);
      recorded.push(renderLines((await lines()).slice(mark)));
      recorded.push(`⟶ keys: ${step.keys}\n`);
      mark = shownAt;
      for (const key of step.keys.split(' ')) {
        const sent = Date.now();
        child.write(keySequences[key] ?? key);
        await settle(sent);
      }
    }

    let timer: NodeJS.Timeout | undefined;
    const exitCode = await Promise.race([
      exited,
      new Promise<void>((timedOut) => {
        timer = setTimeout(timedOut, replayTimeoutMs);
      }).then(() => fail(`did not end within ${replayTimeoutMs} ms.`)),
    ]).finally(() => clearTimeout(timer));
    recorded.push(renderLines((await lines()).slice(mark)));
    return { screen: recorded.join(''), exitCode };
  } finally {
    if (exitCode === undefined) {
      child.kill();
    }
    terminal.dispose();
  }

  /** The index of the first line from `mark` on that shows `prompt`. */
  async function waitForPrompt(prompt: string): Promise<number> {
    const deadline = Date.now() + promptTimeoutMs;
    for (;;) {
      const ended = exitCode !== undefined;
      const screen = await lines();
      const at = screen.findIndex(
        (line, i) => i >= mark && plainText(line).includes(prompt),
      );
      if (at !== -1) {
        // Recorded once the prompt is drawn whole.
        await settle(Date.now());
        return at;
      }
      if (ended) {
        return fail(`ended before the prompt '${prompt}' was shown.`);
      }
      if (Date.now() >= deadline) {
        return fail(
          `the prompt '${prompt}' was not shown within ${promptTimeoutMs} ms.`,
        );
      }
      await sleep(20);
    }
  }
}

function ttyLabel(script: AnswerScript): string {
  return script.name ? `tty.${script.name}` : 'tty';
}

/** The pipe Mode: stdin closed and empty, stdout and stderr kept apart. */
function spawnPiped(
  binary: Binary,
  scenario: Scenario,
  root: string,
  home: string,
  mode: Mode,
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      binary.cmd,
      [...binary.args, ...modeArgs(scenario, mode)],
      {
        cwd: root,
        env: childEnv(binary, scenario, home),
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: replayTimeoutMs,
      },
    );
    child.stdin.end();

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));

    child.on('error', reject);
    child.on('close', (code, signal) => {
      const out = Buffer.concat(stdout).toString('utf-8');
      const err = Buffer.concat(stderr).toString('utf-8');
      if (code === null) {
        reject(
          new Error(
            `Scenario ${scenario.name} (${mode}) was ended by ${signal ?? 'a signal'}` +
              ` after at most ${replayTimeoutMs} ms.\n\nstdout:\n${out}\nstderr:\n${err}`,
          ),
        );
        return;
      }
      resolve({ stdout: out, stderr: err, exitCode: code });
    });
  });
}

function assertInvariants(
  scenario: Scenario,
  mode: Mode,
  result: SpawnResult,
  normalise: (text: string) => string,
): void {
  const [stdout, stderr] =
    'screen' in result ? [result.screen, ''] : [result.stdout, result.stderr];
  const violations = checkOutputInvariants(
    mode,
    stdout,
    stderr,
    result.exitCode,
  );
  if (violations.length === 0) {
    return;
  }
  const list = violations
    .map(
      ({ invariant, source, message }) =>
        `- violates the output invariant ${invariant} (${source}): ${message}`,
    )
    .join('\n');
  throw new Error(
    normalise(
      `Scenario ${scenario.name} (${mode}):\n${list}\n\n` +
        `exit: ${result.exitCode}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
    ),
  );
}

/** Every file below `dir`, by slash-separated relative path. */
function readTree(dir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const entry of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files.set(relative(dir, path).split(sep).join('/'), readFileSync(path));
    }
  }
  return files;
}

function formatTranscript(
  command: string,
  mode: Mode,
  result: SpawnResult,
  before: Map<string, Buffer>,
  after: Map<string, Buffer>,
): string {
  const sections = [section('command', `${command}\n`)];
  if ('screen' in result) {
    sections.push(section('screen', result.screen));
  } else {
    sections.push(
      // Under --json stdout is one JSON document, which the invariants
      // already hold free of escape codes: it stays raw, so it reads as JSON.
      section(
        'stdout',
        mode === 'json'
          ? result.stdout.replace(/\r\n/g, '\n')
          : withTokens(result.stdout),
      ),
      section('stderr', withTokens(result.stderr)),
    );
  }
  sections.push(section(`exit: ${result.exitCode}`, ''));

  for (const path of [...after.keys()].sort()) {
    const content = after.get(path) as Buffer;
    const previous = before.get(path);
    if (previous === undefined || !previous.equals(content)) {
      sections.push(section(`file: ${path}`, fileContent(content)));
    }
  }
  for (const path of [...before.keys()].sort()) {
    if (!after.has(path)) {
      sections.push(section(`deleted: ${path}`, ''));
    }
  }

  return sections.join('');
}

/** A stream's SGR sequences as colour tokens, as the TTY Mode shows them. */
function withTokens(stream: string): string {
  return tokenise(parseSgr(stream.replace(/\r\n/g, '\n')));
}

function section(header: string, content: string): string {
  const body =
    content === '' || content.endsWith('\n') ? content : `${content}\n`;
  return `-- ${header} --\n${body}`;
}

function fileContent(content: Buffer): string {
  return content.includes(0)
    ? `[binary, ${content.length} bytes]\n`
    : content.toString('utf-8');
}

/**
 * Replaces everything that differs between machines and replays. Paths are
 * replaced as given and as resolved, since macOS reports the temp folder both
 * as `/var/…` and `/private/var/…`.
 */
function normaliser(root: string, home: string): (text: string) => string {
  const literals: [string, string][] = [
    ...[root, realpathSync(root)].map((p): [string, string] => [p, '[ROOT]']),
    ...[home, realpathSync(home)].map((p): [string, string] => [p, '[HOME]']),
    ...versions.map((v): [string, string] => [v, '[VERSION]']),
  ];
  // Longest first, so `/private/var/…` is replaced before `/var/…`.
  literals.sort(([a], [b]) => b.length - a.length);

  return (text) => {
    let result = text.replace(/\r\n/g, '\n');
    for (const [value, placeholder] of literals) {
      result = result.split(value).join(placeholder);
    }
    for (const [pattern, placeholder] of variance) {
      result = result.replace(pattern, placeholder);
    }
    return result;
  };
}
