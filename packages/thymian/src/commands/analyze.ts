import {
  BaseCliRunCommand,
  createSeverityRuleFilter,
  handleWorkflowOutcome,
  mergeRuleSets,
  resolveRuleSeverity,
  toRuleSetInputs,
} from '@thymian/common-cli';
import { Flags } from '@thymian/common-cli/oclif';
import type {} from '@thymian/plugin-har';
import type {} from '@thymian/plugin-openapi';
import type {} from '@thymian/plugin-reporter';
import type {} from '@thymian/plugin-sampler';
import type {} from '@thymian/plugin-websocket-proxy';

import {
  type RunResultPayload,
  toRunResultPayload,
} from '../payloads/run-result.js';

export default class Analyze extends BaseCliRunCommand<typeof Analyze> {
  static override isEvaluation = true;

  static override description =
    'Analyze recorded API traffic against specifications and configured rule sets.';

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --traffic har:./traffic.har',
    '<%= config.bin %> <%= command.id %> --spec openapi:./openapi.yaml --traffic har:./traffic.har',
  ];

  static override flags = {
    ['validate-traffic-source']: Flags.boolean({
      default: false,
      allowNo: true,
      description:
        'Validate included traffic sources and fail on source-schema validation errors.',
    }),
  };

  static override requiresSpecifications = false;
  static override requiresTraffic = true;

  override async run(): Promise<RunResultPayload> {
    const specifications = this.thymianConfig.specifications ?? [];
    const traffic = this.thymianConfig.traffic ?? [];

    const { rules, ruleProfiles } = toRuleSetInputs(
      mergeRuleSets(this.thymianConfig.ruleSets, this.flags['rule-set']),
    );

    const ruleSeverity = resolveRuleSeverity(
      this.thymianConfig.ruleSeverity,
      this.flags['rule-severity'],
    );

    const outcome = await this.thymian.run(async () => {
      return await this.thymian.analyze({
        specification: specifications.length > 0 ? specifications : undefined,
        traffic,
        rules,
        ruleProfiles,
        rulesConfig: this.thymianConfig.rules,
        ruleFilter: createSeverityRuleFilter(ruleSeverity),
        validateSpecs: this.flags['validate-specs'],
        validateTrafficSource: this.flags['validate-traffic-source'],
      });
    });

    return toRunResultPayload(
      handleWorkflowOutcome(
        this,
        outcome,
        {},
        { sortReportsBy: this.flags['sort-reports-by'] },
      ),
    );
  }
}
