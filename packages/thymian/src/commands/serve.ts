import { BaseCliRunCommand, jsonFlag, wrap } from '@thymian/common-cli';
import { ThymianBaseError } from '@thymian/core';

export default class Serve extends BaseCliRunCommand<typeof Serve> {
  static override description = `Run Thymian in serve mode.

It runs until it is stopped and produces zero or more Reports, so it has no --json. To read its Reports as data, connect through the websocket proxy, or write each Report to a file with --formatter json.`;
  static override examples = ['<%= config.bin %> <%= command.id %>'];
  static override requiresSpecifications = false;

  /**
   * `--json` stays a known flag, so `serve --json` reaches `init` and ends in
   * an Error Document, but it is hidden: help lists only what serve supports.
   */
  static override baseFlags: typeof BaseCliRunCommand.baseFlags = {
    ...BaseCliRunCommand.baseFlags,
    json: { ...jsonFlag(), hidden: true },
  };

  /**
   * `--json` is refused before anything is loaded or started, so the run ends
   * in an Error Document rather than a session that never ends.
   */
  override async init(): Promise<void> {
    if (this.jsonEnabled()) {
      throw new ThymianBaseError(
        'serve has no --json: it runs until it is stopped and produces zero or more Reports, not one JSON document.',
        {
          name: 'JsonNotSupportedError',
          suggestions: [
            'Connect through the websocket proxy (@thymian/plugin-websocket-proxy) to receive Reports while the session runs.',
            'Or run serve with --formatter json to write each Report to a Report File.',
          ],
        },
      );
    }

    await super.init();
  }

  override async run(): Promise<void> {
    const close = async (code = 0) => {
      this.debug('Closing Thymian.');

      await this.thymian.close();

      process.exit(code);
    };

    process.on('SIGINT', close);

    this.thymian.emitter.on('core.exit', async ({ code }) => {
      await this.thymian.close();

      await close(code);
    });

    const quit = 'q';

    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on('data', async (data) => {
      if (data.toString() === quit) {
        await close(0);
      }
    });

    await this.thymian.ready();

    this.log(wrap(`Thymian is now in "serve" mode. Press "${quit}" to exit.`));
  }
}
