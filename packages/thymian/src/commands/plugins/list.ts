import { EOL } from 'node:os';

import { BaseCliRunCommand, wrap } from '@thymian/common-cli';
import { ux } from '@thymian/common-cli/oclif';

import type { PluginsListPayload } from '../../payloads/plugins-list.js';

export default class List extends BaseCliRunCommand<typeof List> {
  static override description = 'List all registered Thymian plugins.';

  static override requiresSpecifications = false;

  public async run(): Promise<PluginsListPayload> {
    return this.thymian.run(() => {
      this.log(
        this.thymian.plugins
          .map((plugin) =>
            wrap(ux.colorize(this.config?.theme?.topic, plugin.plugin.name)),
          )
          .join(EOL),
      );

      return {
        plugins: this.thymian.plugins.map(({ plugin }) => ({
          name: plugin.name,
        })),
      };
    });
  }
}
