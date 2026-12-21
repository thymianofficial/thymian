import { defineConfig } from 'vitest/config';

// Transcripts replay against the workspace build by default (`local`), which
// needs only `nx build thymian`. Set THYMIAN_E2E_MODE=global to replay against
// the installed package; only then is the Verdaccio global setup started.
const installationMode = process.env.THYMIAN_E2E_MODE ?? 'local';

if (process.env.CI && process.env.THYMIAN_TRANSCRIPTS_UPDATE === '1') {
  throw new Error('Transcripts are never rewritten with CI set.');
}

export default defineConfig({
  test: {
    include: ['src/transcripts/**/*.test.ts'],
    globalSetup: installationMode === 'global' ? 'src/global.setup.ts' : [],
    // Longer than the runner's own 60 s replay timeout, so its message shows.
    testTimeout: 90_000,
    teardownTimeout: 10000,
    reporters: ['verbose'],
    env: {
      THYMIAN_E2E_MODE: installationMode,
    },
  },
});
