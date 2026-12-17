import { BaseCliRunCommand, ThymianBaseCommand } from '@thymian/common-cli';

import { START } from '../journey/journey.js';
import { factContextOf, flagsOfLoaded } from '../journey/oclif-context.js';
import { queryNextSteps } from '../journey/query.js';
import { renderNextList, resolveNextList } from '../journey/render.js';
import type { NextPayload } from '../payloads/next.js';

/**
 * `thymian next`: the Next Steps from Start, for a project where no command
 * has just run. A utility command, not a Step: it loads no config and starts
 * no Thymian, so a config that does not load still gets an answer.
 */
export default class Next extends ThymianBaseCommand<typeof Next> {
  static override summary = 'List what to do next with Thymian here.';

  static override description =
    "Checks this project's config, API description, traffic, target API and sampler hooks, and lists the Next Steps that apply, grouped by phase. It only lists: it never runs a step, never prompts and never calls the API, and it always exits 0.";

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --config ci.thymian.yaml',
    '<%= config.bin %> <%= command.id %> --json',
  ];

  // As on the run commands, so they parse the same and carry over as passed.
  static override flags = {
    cwd: BaseCliRunCommand.baseFlags.cwd,
    config: BaseCliRunCommand.baseFlags.config,
    spec: BaseCliRunCommand.baseFlags.spec,
  };

  /** It reads the error record to name the failed command: never overwrite it. */
  protected override shouldWriteErrorRecord(): boolean {
    return false;
  }

  override async run(): Promise<NextPayload> {
    const flags = this.passedFlags;
    const nextSteps = await queryNextSteps({
      source: START,
      loadedCommandIds: this.config.commandIDs,
      facts: factContextOf(this.config, flags),
    });

    const failedCommand = nextSteps.some(({ to }) => to === 'feedback')
      ? await this.failedCommand()
      : undefined;

    const payload = resolveNextList(nextSteps, {
      flags,
      flagsOf: flagsOfLoaded(this.config),
      failedCommand,
    });

    this.log(renderNextList(payload));

    return payload;
  }

  /**
   * The id of the command the error record names. Undefined if the record
   * cannot be read, or names none: the writer's fallback is not an id.
   */
  private async failedCommand(): Promise<string | undefined> {
    const commandName = (await this.errorCache?.read())?.commandName;

    return commandName && /^[\w:-]+$/.test(commandName)
      ? commandName
      : undefined;
  }
}
