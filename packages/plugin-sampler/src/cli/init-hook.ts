import { join, relative, resolve } from 'node:path';

import {
  type InitSuggestion,
  prompts,
  type ThymianInitHook,
} from '@thymian/common-cli';
import type { ThymianActions } from '@thymian/core';

import { samplePlugin } from '../index.js';

type SamplerInitResult = ThymianActions['sampler.init']['response'];

/** The config Thymian finds on its own, without `--config`. */
const DEFAULT_CONFIG = 'thymian.config.yaml';

const SAMPLER_INIT_WHY = 'shape the requests thymian test sends';

/**
 * Answers `thymian.init`: once the config is written, offers to run
 * `thymian sampler init` against it, defaulting to yes. Without a TTY it asks
 * nothing and suggests the command instead, as it does when the offer is
 * declined.
 */
const hook: ThymianInitHook = async ({ config }) => ({
  async afterWrite({ cwd, interactive, configPaths }) {
    // With one config per spec, the sampler surface is shared by all of
    // them, so it is set up once, from the first.
    const configPath = configPaths[0] ?? DEFAULT_CONFIG;
    const suggestion: InitSuggestion = {
      kind: 'command',
      command:
        configPath === DEFAULT_CONFIG
          ? 'thymian sampler init'
          : `thymian sampler init --config ${configPath}`,
      why: SAMPLER_INIT_WHY,
    };

    const accepted =
      interactive &&
      (await prompts.runPrompts(
        () =>
          prompts.confirm({
            message: `Run thymian sampler init now, to ${SAMPLER_INIT_WHY}?`,
            default: true,
          }),
        { interactive, plugin: samplePlugin.name },
      ));
    if (!accepted) {
      return { suggestions: [suggestion], filesWritten: [] };
    }

    // The command's own Next Steps and feedback tip are left to init's end.
    const result = await config.runCommand<SamplerInitResult>('sampler:init', [
      '--cwd',
      cwd,
      '--config',
      resolve(cwd, configPath),
      '--no-guidance',
      '--suppress-feedback',
    ]);

    return { suggestions: [], filesWritten: writtenFiles(cwd, result) };
  },
});

export default hook;

/** The files `sampler init` wrote, relative to cwd. */
function writtenFiles(cwd: string, result: SamplerInitResult): string[] {
  const files = result.generated.map((file) =>
    join(result.root, 'generated', file),
  );
  if (result.tsconfig === 'written') {
    files.push(join(result.root, 'tsconfig.json'));
  }

  return files.map((file) => relative(cwd, file));
}
