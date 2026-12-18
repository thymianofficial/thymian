import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ux } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseCliRunCommand } from '../src/base-cli-run-command.js';
import { ThymianBaseCommand } from '../src/thymian-base-command.js';

vi.mock('@oclif/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@oclif/core')>();
  return {
    ...actual,
    ux: {
      ...actual.ux,
      stderr: vi.fn(),
    },
  };
});

/**
 * Minimal harness that exposes the public `guidance()` method and the
 * protected `guidanceEnabled` property without requiring a full oclif
 * command bootstrap.
 */
function createGuidanceHarness(enabled: boolean) {
  // Use Object.create to get a real instance-like object that inherits
  // the guidance() method from BaseCliRunCommand's prototype, then set
  // the protected field directly.
  const harness = Object.create(BaseCliRunCommand.prototype) as InstanceType<
    typeof BaseCliRunCommand
  >;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (harness as any).guidanceEnabled = enabled;
  return harness;
}

describe('BaseCliRunCommand.guidance()', () => {
  beforeEach(() => {
    vi.mocked(ux.stderr).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes message to stderr when guidanceEnabled is true', () => {
    const harness = createGuidanceHarness(true);
    harness.guidance('test guidance message');

    expect(ux.stderr).toHaveBeenCalledTimes(1);
    expect(ux.stderr).toHaveBeenCalledWith('test guidance message');
  });

  it('is a no-op when guidanceEnabled is false', () => {
    const harness = createGuidanceHarness(false);
    harness.guidance('should not appear');

    expect(ux.stderr).not.toHaveBeenCalled();
  });

  it('passes the exact message string to ux.stderr', () => {
    const harness = createGuidanceHarness(true);
    const msg =
      '\n\u2139 Running Thymian on an existing API often surfaces many findings.';
    harness.guidance(msg);

    expect(ux.stderr).toHaveBeenCalledWith(msg);
  });

  it('can be called multiple times, each call writes to stderr', () => {
    const harness = createGuidanceHarness(true);
    harness.guidance('first');
    harness.guidance('second');

    expect(ux.stderr).toHaveBeenCalledTimes(2);
    expect(ux.stderr).toHaveBeenNthCalledWith(1, 'first');
    expect(ux.stderr).toHaveBeenNthCalledWith(2, 'second');
  });

  it('does not call ux.stderr even once when disabled, regardless of call count', () => {
    const harness = createGuidanceHarness(false);
    harness.guidance('a');
    harness.guidance('b');
    harness.guidance('c');

    expect(ux.stderr).not.toHaveBeenCalled();
  });
});

describe('the --guidance flag', () => {
  it.each([
    ['BaseCliRunCommand', BaseCliRunCommand.baseFlags.guidance],
    ['ThymianBaseCommand', ThymianBaseCommand.baseFlags.guidance],
  ])('%s has it, on by default, with --no-guidance', (_, flag) => {
    expect(flag).toMatchObject({
      type: 'boolean',
      allowNo: true,
      default: true,
    });
  });

  it('says that Guidance goes to stderr, is on by default, and how to turn it off', () => {
    const { description } = ThymianBaseCommand.baseFlags.guidance;

    expect(description).toContain('stderr');
    expect(description).toContain('Next Steps');
    expect(description).toContain('On by default');
    expect(description).toContain('--no-guidance');
    expect(description).not.toMatch(/hint/i);
  });
});

describe('Guidance on a run', () => {
  // Each run pays oclif's cold config load, which exceeds vitest's 5 s
  // default on the Windows CI runner.
  vi.setConfig({ testTimeout: 20_000 });

  const fixtureRoot = join(
    dirname(fileURLToPath(import.meta.url)),
    'fixtures',
    'repro',
  );
  const originalIsTTY = process.stderr.isTTY;

  class Guiding extends ThymianBaseCommand<typeof Guiding> {
    static override id = 'guiding';

    override async run(): Promise<void> {
      this.guidance('GUIDANCE');
    }
  }

  beforeEach(() => {
    vi.mocked(ux.stderr).mockClear();
  });

  afterEach(() => {
    process.stderr.isTTY = originalIsTTY;
  });

  it.each([true, false])(
    'is printed by default when stderr is a TTY: %s',
    async (isTTY) => {
      process.stderr.isTTY = isTTY;

      await Guiding.run(['--suppress-feedback'], fixtureRoot);

      expect(ux.stderr).toHaveBeenCalledWith('GUIDANCE');
    },
  );

  it('is not printed with --no-guidance', async () => {
    await Guiding.run(['--suppress-feedback', '--no-guidance'], fixtureRoot);

    expect(ux.stderr).not.toHaveBeenCalled();
  });
});
