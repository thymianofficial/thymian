import { Errors } from '@oclif/core';
import { describe, expect, it } from 'vitest';

import { deriveOutcome, passedFlags } from '../src/hooks/next-steps-hook.js';

function exitError(code: number): Error {
  try {
    Errors.exit(code);
  } catch (err) {
    return err as Error;
  }
  throw new Error('Errors.exit did not throw');
}

describe('deriveOutcome', () => {
  describe('for an evaluation', () => {
    it('is clean-run when the command ended without error and exit code', () => {
      expect(deriveOutcome(true, undefined, undefined)).toBe('clean-run');
    });

    it('is findings when the command exited 1', () => {
      expect(deriveOutcome(true, exitError(1), undefined)).toBe('findings');
    });

    it('is findings when the command set exit code 1 and returned', () => {
      expect(deriveOutcome(true, undefined, 1)).toBe('findings');
    });

    it('is tool-error when the command exited 2', () => {
      expect(deriveOutcome(true, exitError(2), undefined)).toBe('tool-error');
    });

    it('is tool-error when the command threw any other error', () => {
      expect(deriveOutcome(true, new Error('boom'), undefined)).toBe(
        'tool-error',
      );
    });

    it('is tool-error for a thrown error, whatever exit code it carries', () => {
      const err = new Errors.CLIError('boom', { exit: 1 });

      expect(deriveOutcome(true, err, undefined)).toBe('tool-error');
    });

    it('is clean-run when the command exited 0', () => {
      expect(deriveOutcome(true, exitError(0), undefined)).toBe('clean-run');
    });
  });

  describe('for any other command', () => {
    it('is succeeded when the command ended without error', () => {
      expect(deriveOutcome(false, undefined, undefined)).toBe('succeeded');
      expect(deriveOutcome(false, undefined, 0)).toBe('succeeded');
    });

    it('is failed when the command threw', () => {
      expect(deriveOutcome(false, new Error('boom'), undefined)).toBe('failed');
      expect(deriveOutcome(false, exitError(2), undefined)).toBe('failed');
    });

    it('is failed when the command set a non-zero exit code and returned', () => {
      expect(deriveOutcome(false, undefined, 1)).toBe('failed');
      expect(deriveOutcome(false, undefined, '1')).toBe('failed');
    });
  });
});

describe('passedFlags', () => {
  it('keeps only the flags the user passed, not those set from a default', () => {
    const flags = {
      spec: [{ type: 'openapi', location: './api.yaml' }],
      cwd: '/somewhere',
      debug: false,
      timeout: 30_000,
      config: undefined,
    };
    const metadata = {
      flags: {
        cwd: { setFromDefault: true },
        debug: { setFromDefault: true },
        timeout: { setFromDefault: true },
      },
    };

    expect(passedFlags(flags, metadata)).toEqual({
      spec: [{ type: 'openapi', location: './api.yaml' }],
    });
  });

  it('keeps a flag passed with the same value as its default', () => {
    expect(passedFlags({ cwd: '/here' }, { flags: { cwd: {} } })).toEqual({
      cwd: '/here',
    });
  });

  it('is empty when nothing was parsed', () => {
    expect(passedFlags(undefined, undefined)).toEqual({});
  });
});
