import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // oclif writes command output through `console.log`; with vitest's
    // console interception on, `captureOutput` misses it.
    disableConsoleIntercept: true,
  },
});
