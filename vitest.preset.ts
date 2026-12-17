import { defineConfig } from 'vitest/config';

// Shared by every vitest project in the CI test matrix, each merging it with
// `mergeConfig`. Startup (oclif config load, module import, sockets) is slow on
// Windows, so tests that take 1–3 s on Linux run past vitest's 5 s default
// there. Elsewhere the default stays, so a hanging test still fails fast.
export default defineConfig({
  test: {
    testTimeout: process.platform === 'win32' ? 20_000 : 5_000,
  },
});
