import { BaseCliRunCommand } from '@thymian/common-cli';
import { Flags, ux } from '@thymian/common-cli/oclif';
import { stringify } from '@thymian/common-cli/yaml';

import type { ConfigShowPayload } from '../../payloads/config-show.js';

export default class ShowConfig extends BaseCliRunCommand<typeof ShowConfig> {
  static override description = 'Show the current Thymian configuration.';

  static override requiresSpecifications = false;

  static override flags = {
    yaml: Flags.boolean({
      default: false,
      allowNo: true,
      description: 'Output configuration in YAML format.',
    }),
  };

  public async run(): Promise<ConfigShowPayload> {
    if (this.flags.yaml) {
      this.log(stringify(this.thymianConfig));
    } else {
      this.log(
        ux.colorizeJson(this.thymianConfig, {
          pretty: true,
          theme: {
            brace: '#00FFFF',
            bracket: 'rgb(0, 255, 255)',
            colon: 'dim',
            comma: 'yellow',
            key: 'bold',
            string: 'green',
            number: 'blue',
            boolean: 'cyan',
            null: 'redBright',
          },
        }),
      );
    }

    return { config: this.thymianConfig };
  }
}
