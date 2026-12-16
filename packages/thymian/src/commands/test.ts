import {
  BaseCliRunCommand,
  createSeverityRuleFilter,
  handleWorkflowOutcome,
  mergeRuleSets,
  resolveRuleSeverity,
  toRuleSetInputs,
} from '@thymian/common-cli';
import { Flags } from '@thymian/common-cli/oclif';
import { type Report, ThymianBaseError } from '@thymian/core';
import type {} from '@thymian/plugin-openapi';
import type {} from '@thymian/plugin-reporter';
import {
  isServerUnavailableError,
  SERVER_UNAVAILABLE_ERROR_REF,
} from '@thymian/plugin-request-dispatcher';
import type {} from '@thymian/plugin-sampler';
import type {} from '@thymian/plugin-websocket-proxy';

import {
  type RunResultPayload,
  toRunResultPayload,
} from '../payloads/run-result.js';

export default class Test extends BaseCliRunCommand<typeof Test> {
  static override isEvaluation = true;

  static override description =
    'Test API specifications by running live requests against configured rule sets.';

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --spec openapi:./openapi.yaml',
    '<%= config.bin %> <%= command.id %> --rule-set @thymian/rules-rfc-9110',
    '<%= config.bin %> <%= command.id %> --target-url http://localhost:8080',
  ];

  static override flags = {
    ['target-url']: Flags.string({
      description:
        'Override the target URL for all test requests. When set, all requests are sent to this origin instead of the servers defined in the specification.',
    }),
  };

  override async run(): Promise<RunResultPayload> {
    const specifications = this.thymianConfig.specifications ?? [];

    const { rules, ruleProfiles } = toRuleSetInputs(
      mergeRuleSets(this.thymianConfig.ruleSets, this.flags['rule-set']),
    );

    const ruleSeverity = resolveRuleSeverity(
      this.thymianConfig.ruleSeverity,
      this.flags['rule-severity'],
    );

    const targetUrl = this.flags['target-url'] ?? this.thymianConfig.targetUrl;

    // A refused connection is a per-request `warn` inside the run (ADR-0024).
    // Only here, once the run is over, does it become the run's one error.
    const unreachable = new Set<string>();
    const subscription = this.thymian.emitter.onError(({ error }) => {
      if (isServerUnavailableError(error)) {
        unreachable.add(error.origin);
      }
    });

    let outcome: Report;

    try {
      outcome = await this.thymian.run(async () => {
        return await this.thymian.test({
          specification: specifications,
          rules,
          ruleProfiles,
          rulesConfig: this.thymianConfig.rules,
          ruleFilter: createSeverityRuleFilter(ruleSeverity),
          targetUrl,
          validateSpecs: this.flags['validate-specs'],
        });
      });
    } catch (error) {
      throw unreachable.size > 0 ? apiNotReachableError(unreachable) : error;
    } finally {
      subscription.unsubscribe();
    }

    if (unreachable.size > 0) {
      throw apiNotReachableError(unreachable);
    }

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

/**
 * The one error `test` ends with when requests to the API were refused,
 * in place of an error per rule or per Transaction.
 */
function apiNotReachableError(origins: Set<string>): ThymianBaseError {
  const urls = [...origins].join(', ');

  return new ThymianBaseError(`API at ${urls} is not reachable.`, {
    name: 'ServerUnavailableError',
    ref: SERVER_UNAVAILABLE_ERROR_REF,
    suggestions: [
      `Start the API at ${urls}, or point Thymian at the URL where it runs with --target-url <url>.`,
    ],
  });
}
