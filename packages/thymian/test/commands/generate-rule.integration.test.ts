import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { captureOutput } from '@oclif/test';
import { ajv } from '@thymian/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

// The command gathers RuleMeta through interactive prompts before it ever
// reaches the write step under test. Mock the prompt module so the integration
// tests drive it deterministically; the extension behavior is about the write
// step, not the prompt flow.
vi.mock('@thymian/common-cli/prompts', () => ({
  input: vi.fn(),
  select: vi.fn(),
  checkbox: vi.fn(),
}));

import { checkbox, input, select } from '@thymian/common-cli/prompts';

import GenerateRule, {
  resolveRuleOutputPath,
} from '../../src/commands/generate/rule.js';
import type { GenerateRulePayload } from '../../src/payloads/generate-rule.js';
import { loadOclifConfig } from '../support/oclif-config.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

/**
 * Prime the mocked prompts with a minimal valid answer set: name "my-rule",
 * severity "error", a single "lint" (static) rule type, and empty
 * url/description/summary/appliesTo. `--url ''` is always passed so the url
 * prompt is skipped (empty string is not nullish), keeping `input` call order
 * fixed: name, description, summary.
 */
function primePrompts(): void {
  vi.mocked(input)
    .mockResolvedValueOnce('my-rule') // name
    .mockResolvedValue(''); // description, summary
  vi.mocked(select).mockResolvedValue('error');
  vi.mocked(checkbox)
    .mockResolvedValueOnce(['static']) // rule types (required, non-empty)
    .mockResolvedValue([]); // appliesTo
}

const payloadSchema: unknown = JSON.parse(
  readFileSync(
    new URL('../../schemas/generate-rule.schema.json', import.meta.url),
    'utf-8',
  ),
);

/** stdout as exactly one JSON document, printed the one way it is printed. */
function document<T>(stdout: string): T {
  const parsed: unknown = JSON.parse(stdout);

  expect(stdout).toBe(`${JSON.stringify(parsed, null, 2)}\n`);

  return parsed as T;
}

/** stdout as the payload, valid against the JSON Schema the package ships. */
function payload(stdout: string): GenerateRulePayload {
  const parsed = document<GenerateRulePayload>(stdout);

  expect(
    ajv.validate(payloadSchema as object, parsed),
    ajv.errorsText(ajv.errors),
  ).toBe(true);

  return parsed;
}

type ErrorDocument = {
  error: { name: string; message: string; suggestions?: string[] };
};

/** The exit code a run ends with: thrown, or set under --json. */
function exitCode(error: Error | undefined): number {
  const thrown = (error as { oclif?: { exit?: number } } | undefined)?.oclif
    ?.exit;

  return thrown ?? Number(process.exitCode ?? 0);
}

function expectNoPrompt(): void {
  expect(vi.mocked(input)).not.toHaveBeenCalled();
  expect(vi.mocked(select)).not.toHaveBeenCalled();
  expect(vi.mocked(checkbox)).not.toHaveBeenCalled();
}

/** Every input as a flag: a lint rule with every optional input given. */
const ALL_FLAGS = [
  '--name',
  'my-rule',
  '--severity',
  'warn',
  '--type',
  'lint',
  '--type',
  'test',
  '--url',
  'https://example.com/rule',
  '--description',
  'A description.',
  '--summary',
  'A summary.',
  '--applies-to',
  'client',
  '--applies-to',
  'origin server',
];

const oclifConfig = await loadOclifConfig();

describe('generate rule — resolveRuleOutputPath (unit)', () => {
  describe('default (ESM/TypeScript) mode', () => {
    it('no extension defaults to .ts', () => {
      expect(resolveRuleOutputPath('my-rule', false)).toEqual({
        ok: true,
        output: 'my-rule.ts',
      });
    });

    it.each(['.ts', '.js', '.mjs'])(
      'keeps a loadable ESM extension %s unchanged',
      (ext) => {
        expect(resolveRuleOutputPath(`my-rule${ext}`, false)).toEqual({
          ok: true,
          output: `my-rule${ext}`,
        });
      },
    );

    it.each(['.mts', '.cts'])('declines %s (both modes)', (ext) => {
      const result = resolveRuleOutputPath(`my-rule${ext}`, false);
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.reason).toContain('use .ts instead');
    });

    it('declines .d.ts (both modes) — extname alone would see it as .ts', () => {
      const result = resolveRuleOutputPath('my-rule.d.ts', false);
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.reason).toContain(
        'declaration file',
      );
    });

    it('declines .cjs in default mode (ESM export default cannot live in .cjs)', () => {
      const result = resolveRuleOutputPath('my-rule.cjs', false);
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.reason).toContain('--cjs');
    });

    it('declines an out-of-set extension', () => {
      const result = resolveRuleOutputPath('my-rule.txt', false);
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.reason).toContain(
        'expected one of .ts, .js, .mjs',
      );
    });
  });

  describe('--cjs mode', () => {
    it('no extension appends .cjs', () => {
      expect(resolveRuleOutputPath('my-rule', true)).toEqual({
        ok: true,
        output: 'my-rule.cjs',
      });
    });

    it('keeps an explicit .cjs unchanged', () => {
      expect(resolveRuleOutputPath('my-rule.cjs', true)).toEqual({
        ok: true,
        output: 'my-rule.cjs',
      });
    });

    it.each(['.js', '.ts', '.mjs'])(
      'declines a non-.cjs extension %s under --cjs',
      (ext) => {
        const result = resolveRuleOutputPath(`my-rule${ext}`, true);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.reason).toContain(
          'must be written to a .cjs file',
        );
      },
    );

    it.each(['.mts', '.cts'])('declines %s under --cjs too', (ext) => {
      const result = resolveRuleOutputPath(`my-rule${ext}`, true);
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.reason).toContain('use .ts instead');
    });

    it('declines .d.ts under --cjs too', () => {
      const result = resolveRuleOutputPath('my-rule.d.ts', true);
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.reason).toContain(
        'declaration file',
      );
    });
  });
});

describe('generate rule (integration)', () => {
  let exitSpy: MockInstance<typeof vi.spyOn>;
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = join(__dirname, '__tmp_generate_rule__');
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true });
    }
    mkdirSync(tmpDir, { recursive: true });
  });

  afterAll(() => {
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true });
    }
  });

  beforeEach(() => {
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as () => never);
    primePrompts();
  });

  afterEach(() => {
    exitSpy.mockRestore();
    vi.clearAllMocks();
    process.exitCode = undefined;
  });

  it('default --output with no extension writes a .ts file', async () => {
    const testDir = join(tmpDir, 'default-no-ext');
    mkdirSync(testDir, { recursive: true });

    const { stderr } = await captureOutput(async () => {
      await GenerateRule.run(
        ['--cwd', testDir, '--url', '', '--output', 'foo'],
        oclifConfig,
      );
    });

    expect(stderr).toContain('Rule written to');
    expect(existsSync(join(testDir, 'foo.ts'))).toBe(true);
    expect(existsSync(join(testDir, 'foo'))).toBe(false);

    const written = await readFile(join(testDir, 'foo.ts'), 'utf-8');
    expect(written).toContain('export default');
  });

  it('default --output .mts declines with a framed error and writes nothing', async () => {
    const testDir = join(tmpDir, 'default-mts');
    mkdirSync(testDir, { recursive: true });

    const { error } = await captureOutput(async () => {
      await GenerateRule.run(
        ['--cwd', testDir, '--url', '', '--output', 'foo.mts'],
        oclifConfig,
      );
    });

    expect(error).toBeDefined();
    expect(error!.message).toContain('use .ts instead');
    expect(existsSync(join(testDir, 'foo.mts'))).toBe(false);
  });

  it('--cjs --output with no extension writes foo.cjs (not foo / foo.js)', async () => {
    const testDir = join(tmpDir, 'cjs-no-ext');
    mkdirSync(testDir, { recursive: true });

    const { stderr } = await captureOutput(async () => {
      await GenerateRule.run(
        ['--cwd', testDir, '--cjs', '--url', '', '--output', 'foo'],
        oclifConfig,
      );
    });

    expect(stderr).toContain('Rule written to');
    expect(existsSync(join(testDir, 'foo.cjs'))).toBe(true);
    expect(existsSync(join(testDir, 'foo'))).toBe(false);
    expect(existsSync(join(testDir, 'foo.js'))).toBe(false);

    const written = await readFile(join(testDir, 'foo.cjs'), 'utf-8');
    expect(written).toContain('require');
    expect(written).toContain('module.exports');
  });

  it('--cjs --output foo.cjs is written as-is', async () => {
    const testDir = join(tmpDir, 'cjs-explicit');
    mkdirSync(testDir, { recursive: true });

    await captureOutput(async () => {
      await GenerateRule.run(
        ['--cwd', testDir, '--cjs', '--url', '', '--output', 'foo.cjs'],
        oclifConfig,
      );
    });

    expect(existsSync(join(testDir, 'foo.cjs'))).toBe(true);
  });

  it('--cjs --output foo.js declines and writes nothing', async () => {
    const testDir = join(tmpDir, 'cjs-js');
    mkdirSync(testDir, { recursive: true });

    const { error } = await captureOutput(async () => {
      await GenerateRule.run(
        ['--cwd', testDir, '--cjs', '--url', '', '--output', 'foo.js'],
        oclifConfig,
      );
    });

    expect(error).toBeDefined();
    expect(error!.message).toContain('must be written to a .cjs file');
    expect(existsSync(join(testDir, 'foo.js'))).toBe(false);
    expect(existsSync(join(testDir, 'foo.cjs'))).toBe(false);
  });

  it('no --output prints the ESM template to stdout and writes no file', async () => {
    const testDir = join(tmpDir, 'stdout-esm');
    mkdirSync(testDir, { recursive: true });

    const { stdout } = await captureOutput(async () => {
      await GenerateRule.run(['--cwd', testDir, '--url', ''], oclifConfig);
    });

    expect(stdout).toContain("import { httpRule } from '@thymian/core'");
    expect(stdout).toContain('export default');
    expect(stdout).not.toContain('Rule written to');
  });

  it('no --output with --cjs prints the CommonJS template to stdout', async () => {
    const testDir = join(tmpDir, 'stdout-cjs');
    mkdirSync(testDir, { recursive: true });

    const { stdout } = await captureOutput(async () => {
      await GenerateRule.run(
        ['--cwd', testDir, '--cjs', '--url', ''],
        oclifConfig,
      );
    });

    expect(stdout).toContain("const { httpRule } = require('@thymian/core')");
    expect(stdout).toContain('module.exports');
    expect(stdout).not.toContain('Rule written to');
  });

  it('picking informational prompts for a reason and emits it on .type()', async () => {
    const testDir = join(tmpDir, 'informational-reason');
    mkdirSync(testDir, { recursive: true });

    vi.mocked(input)
      .mockReset()
      .mockResolvedValueOnce('my-rule') // name
      .mockResolvedValueOnce('') // description
      .mockResolvedValueOnce('') // summary
      .mockResolvedValueOnce('A definition no message can violate.'); // note
    vi.mocked(select)
      .mockReset()
      .mockResolvedValueOnce('error') // severity
      .mockResolvedValueOnce('nothing-to-check'); // reason
    vi.mocked(checkbox)
      .mockReset()
      .mockResolvedValueOnce(['informational']) // rule types
      .mockResolvedValue([]); // appliesTo

    const { stdout } = await captureOutput(async () => {
      await GenerateRule.run(['--cwd', testDir, '--url', ''], oclifConfig);
    });

    expect(stdout).toContain(
      ".type('informational', 'nothing-to-check', 'A definition no message can violate.')",
    );
    expect(stdout).not.toContain('.rule((context, options, logger)');
  });

  it('picking tool-limitation also prompts for an issue reference', async () => {
    const testDir = join(tmpDir, 'informational-tool-limitation');
    mkdirSync(testDir, { recursive: true });

    vi.mocked(input)
      .mockReset()
      .mockResolvedValueOnce('my-rule') // name
      .mockResolvedValueOnce('') // description
      .mockResolvedValueOnce('') // summary
      .mockResolvedValueOnce('#123') // issue
      .mockResolvedValueOnce('Cannot send this yet.'); // note
    vi.mocked(select)
      .mockReset()
      .mockResolvedValueOnce('error') // severity
      .mockResolvedValueOnce('tool-limitation'); // reason
    vi.mocked(checkbox)
      .mockReset()
      .mockResolvedValueOnce(['informational']) // rule types
      .mockResolvedValue([]); // appliesTo

    const { stdout } = await captureOutput(async () => {
      await GenerateRule.run(['--cwd', testDir, '--url', ''], oclifConfig);
    });

    expect(stdout).toContain(
      ".type('informational', 'tool-limitation', '#123', 'Cannot send this yet.')",
    );
  });
  describe('driven by flags', () => {
    it('asks nothing when every input is a flag', async () => {
      const testDir = join(tmpDir, 'flags-all');
      mkdirSync(testDir, { recursive: true });

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(['--cwd', testDir, ...ALL_FLAGS], oclifConfig),
      );

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(stdout).toContain("httpRule('my-rule')");
      expect(stdout).toContain(".severity('warn')");
      expect(stdout).toContain(".type('static', 'test')");
      expect(stdout).toContain(".url('https://example.com/rule')");
      expect(stdout).toContain(".description('A description.')");
      expect(stdout).toContain(".summary('A summary.')");
      expect(stdout).toContain(".appliesTo('client', 'origin server')");
    });

    it("leaves the optional inputs out with ''", async () => {
      const testDir = join(tmpDir, 'flags-empty-optional');
      mkdirSync(testDir, { recursive: true });

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(
          [
            '--cwd',
            testDir,
            '--prefix',
            'org/',
            '--name',
            'my-rule',
            '--severity',
            'error',
            '--type',
            'lint',
            '--url',
            '',
            '--description',
            '',
            '--summary',
            '',
            '--applies-to',
            '',
          ],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(stdout).toContain("httpRule('org/my-rule')");
      expect(stdout).not.toContain('.url(');
      expect(stdout).not.toContain('.description(');
      expect(stdout).not.toContain('.appliesTo(');
    });

    it('drives an informational tool-limitation rule', async () => {
      const testDir = join(tmpDir, 'flags-informational');
      mkdirSync(testDir, { recursive: true });

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(
          [
            '--cwd',
            testDir,
            '--name',
            'my-rule',
            '--severity',
            'hint',
            '--type',
            'informational',
            '--reason',
            'tool-limitation',
            '--issue',
            '#123',
            '--note',
            'Cannot send this yet.',
            '--url',
            '',
            '--description',
            '',
            '--summary',
            '',
            '--applies-to',
            '',
          ],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(stdout).toContain(
        ".type('informational', 'tool-limitation', '#123', 'Cannot send this yet.')",
      );
    });

    it('still asks for the inputs no flag gives', async () => {
      const testDir = join(tmpDir, 'flags-partial');
      mkdirSync(testDir, { recursive: true });
      vi.mocked(input).mockReset().mockResolvedValue('');

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(
          ['--cwd', testDir, '--name', 'my-rule', '--type', 'lint'],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(0);
      expect(vi.mocked(select)).toHaveBeenCalledOnce(); // severity
      expect(vi.mocked(input)).toHaveBeenCalledTimes(3); // url, description, summary
      expect(vi.mocked(checkbox)).toHaveBeenCalledOnce(); // appliesTo
      expect(stdout).toContain("httpRule('my-rule')");
    });

    it('refuses informational combined with another --type', async () => {
      const testDir = join(tmpDir, 'flags-informational-mixed');
      mkdirSync(testDir, { recursive: true });

      const { error } = await captureOutput(() =>
        GenerateRule.run(
          ['--cwd', testDir, '--type', 'informational', '--type', 'lint'],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(2);
      expect(error?.message).toContain("'informational' cannot be combined");
      expectNoPrompt();
    });

    it('refuses --reason, --issue or --note on a non-informational rule', async () => {
      const testDir = join(tmpDir, 'flags-inapplicable');
      mkdirSync(testDir, { recursive: true });

      const { error } = await captureOutput(() =>
        GenerateRule.run(
          ['--cwd', testDir, ...ALL_FLAGS, '--note', 'n', '--output', 'foo'],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(2);
      expect(error?.message).toContain(
        '--note only applies to an informational rule',
      );
      expect(existsSync(join(testDir, 'foo.ts'))).toBe(false);
    });

    it('refuses --issue with a reason other than tool-limitation', async () => {
      const testDir = join(tmpDir, 'flags-issue-inapplicable');
      mkdirSync(testDir, { recursive: true });

      const { error } = await captureOutput(() =>
        GenerateRule.run(
          [
            '--cwd',
            testDir,
            '--name',
            'my-rule',
            '--severity',
            'hint',
            '--type',
            'informational',
            '--reason',
            'nothing-to-check',
            '--issue',
            '#1',
            '--note',
            'n',
          ],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(2);
      expect(error?.message).toContain(
        '--issue only applies to the tool-limitation reason',
      );
    });

    it('refuses an unknown --applies-to role', async () => {
      const testDir = join(tmpDir, 'flags-applies-to-unknown');
      mkdirSync(testDir, { recursive: true });

      const { error } = await captureOutput(() =>
        GenerateRule.run(
          ['--cwd', testDir, ...ALL_FLAGS, '--applies-to', 'nobody'],
          oclifConfig,
        ),
      );

      expect(error?.message).toContain('--applies-to=nobody');
      expectNoPrompt();
    });
  });

  describe('--json', () => {
    it('prints the rule and its source, and writes nothing without --output', async () => {
      const testDir = join(tmpDir, 'json-stdout');
      mkdirSync(testDir, { recursive: true });

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(
          ['--cwd', testDir, ...ALL_FLAGS, '--json'],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      const result = payload(stdout);
      expect(result.rule).toEqual({
        name: 'my-rule',
        severity: 'warn',
        type: ['static', 'test'],
        url: 'https://example.com/rule',
        description: 'A description.',
        summary: 'A summary.',
        appliesTo: ['client', 'origin server'],
      });
      expect(result.source).toContain("httpRule('my-rule')");
      expect(result.wrote).toBeUndefined();
      expect(result.changed).toBeUndefined();
    });

    it('leaves the optional inputs out when their flags are absent', async () => {
      const testDir = join(tmpDir, 'json-required-only');
      mkdirSync(testDir, { recursive: true });

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(
          [
            '--cwd',
            testDir,
            '--name',
            'my-rule',
            '--severity',
            'hint',
            '--type',
            'informational',
            '--reason',
            'nothing-to-check',
            '--note',
            'A definition no message can violate.',
            '--json',
          ],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(0);
      expectNoPrompt();
      expect(payload(stdout).rule).toEqual({
        name: 'my-rule',
        severity: 'hint',
        type: ['informational'],
        impossibility: {
          reason: 'nothing-to-check',
          note: 'A definition no message can violate.',
        },
      });
    });

    it('lists the rule file it wrote, with the note on stderr', async () => {
      const testDir = join(tmpDir, 'json-wrote');
      mkdirSync(testDir, { recursive: true });

      const { error, stdout, stderr } = await captureOutput(() =>
        GenerateRule.run(
          ['--cwd', testDir, ...ALL_FLAGS, '--output', 'foo', '--json'],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(0);
      const result = payload(stdout);
      expect(result.wrote).toEqual([join(testDir, 'foo.ts')]);
      expect(result.changed).toBeUndefined();
      expect(readFileSync(join(testDir, 'foo.ts'), 'utf-8')).toBe(
        result.source,
      );
      expect(stderr).toContain('Rule written to foo.ts');
    });

    it('lists an overwritten rule file as changed', async () => {
      const testDir = join(tmpDir, 'json-changed');
      mkdirSync(testDir, { recursive: true });
      writeFileSync(join(testDir, 'foo.ts'), '// old\n');

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(
          ['--cwd', testDir, ...ALL_FLAGS, '--output', 'foo.ts', '--json'],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(0);
      const result = payload(stdout);
      expect(result.changed).toEqual([join(testDir, 'foo.ts')]);
      expect(result.wrote).toBeUndefined();
    });

    it('prints the same payload with --no-guidance', async () => {
      const testDir = join(tmpDir, 'json-guidance');
      mkdirSync(testDir, { recursive: true });
      const argv = ['--cwd', testDir, ...ALL_FLAGS, '--json'];

      const guided = await captureOutput(() =>
        GenerateRule.run(argv, oclifConfig),
      );
      const unguided = await captureOutput(() =>
        GenerateRule.run([...argv, '--no-guidance'], oclifConfig),
      );

      expect(unguided.stdout).toBe(guided.stdout);
    });

    it('ends in one Error Document naming every missing flag', async () => {
      const testDir = join(tmpDir, 'json-missing');
      mkdirSync(testDir, { recursive: true });

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(
          ['--cwd', testDir, '--output', 'foo', '--json'],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(2);
      expectNoPrompt();
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.name).toBe('MissingInputError');
      expect(doc.message).toContain('--name, --severity, --type');
      expect(doc.suggestions).toHaveLength(3);
      expect(existsSync(join(testDir, 'foo.ts'))).toBe(false);
    });

    it('names the flags an informational tool-limitation rule needs', async () => {
      const testDir = join(tmpDir, 'json-missing-informational');
      mkdirSync(testDir, { recursive: true });

      const { error, stdout } = await captureOutput(() =>
        GenerateRule.run(
          [
            '--cwd',
            testDir,
            '--name',
            'my-rule',
            '--severity',
            'hint',
            '--type',
            'informational',
            '--reason',
            'tool-limitation',
            '--json',
          ],
          oclifConfig,
        ),
      );

      expect(exitCode(error)).toBe(2);
      expectNoPrompt();
      const { error: doc } = document<ErrorDocument>(stdout);
      expect(doc.name).toBe('MissingInputError');
      expect(doc.message).toContain('--issue, --note');
      expect(doc.message).not.toContain('--reason');
    });
  });
});
