import { join, relative } from 'node:path';

import { BaseCliRunCommand, oclif } from '@thymian/common-cli';

const { ux } = oclif;

export default class Init extends BaseCliRunCommand<typeof Init> {
  static override enableJsonFlag = true;

  static override description =
    'Set up the sampler for editor support: generate the committed type surface and scaffold a tsconfig.';

  static override examples = ['<%= config.bin %> <%= command.id %>'];

  override async run(): Promise<unknown> {
    return this.thymian.run(async (emitter) => {
      await this.thymian.loadFormat(
        {
          inputs: this.thymianConfig.specifications ?? [],
          validateSpecs: this.flags['validate-specs'],
        },
        // The sampler builds its catalog on `core.format`, and the type surface
        // is generated from that catalog.
        { emitFormat: true },
      );

      const result = await emitter.emitAction(
        'sampler.init',
        {},
        { strategy: 'first' },
      );

      // Silent under --json: `this.log` prints nothing there.
      const root = relative(this.flags.cwd, result.root) || result.root;

      // `result.generated` names files inside the surface directory, so the
      // segment has to be put back: without it the command reports a path that
      // does not exist.
      for (const file of result.generated) {
        this.log(
          `${ux.colorize('green', 'created')} ${join(root, 'generated', file)}`,
        );
      }

      if (result.tsconfig === 'written') {
        this.log(
          `${ux.colorize('green', 'created')} ${join(root, 'tsconfig.json')}`,
        );
      }

      // On stderr, so it is still shown under --json, where the payload
      // carries the entry as data.
      ux.stderr();
      ux.stderr('One thing left, which only you can do:');
      ux.stderr();
      ux.stderr(
        `  Add ${JSON.stringify(result.rootExclude)} to the "exclude" list of your project's own tsconfig.json.`,
      );
      ux.stderr(
        '  Without it your project compiles the hooks with its own settings, and the sampler tsconfig — the one that knows where `@thymian/hooks` lives — never governs them.',
      );

      return result;
    });
  }
}
