import { captureOutput } from '@oclif/test';
import { describe, expect, it } from 'vitest';

import hook from '../../src/hooks/feedback.js';

describe('thymian.feedback hook', () => {
  it('writes the tip to stderr, not stdout', async () => {
    const { stdout, stderr } = await captureOutput(() => hook());

    expect(stdout).toBe('');
    expect(stderr).toContain('thymian feedback');
  });
});
