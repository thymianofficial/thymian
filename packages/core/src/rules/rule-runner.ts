import type {
  ThymianHttpRequest,
  ThymianHttpResponse,
} from '../format/index.js';
import { isEdgeType, isNodeType, ThymianFormat } from '../format/index.js';
import type { Logger } from '../logger/logger.js';
import type { Location } from '../report/index.js';
import { ThymianBaseError } from '../thymian.error.js';
import {
  thymianHttpTransactionToString,
  thymianRequestToString,
  thymianResponseToString,
} from '../utils.js';
import type { Rule } from './rule.js';
import type {
  RulesConfiguration,
  SingleRuleConfiguration,
} from './rule-configuration.js';
import type { ExecutableRuleType } from './rule-execution-invariant.js';
import type { RuleSeverity } from './rule-severity.js';
import { isRuleSeverityLevel } from './rule-severity.js';
import {
  ERRORED_EXECUTION_NAME,
  erroredRuleFnResult,
  type EvaluatedRuleViolation,
  isGroupLocationMadeByContext,
  isRuleViolationGroupLocation,
  type RuleFnResult,
  type RuleViolationGroupLocation,
  type RuleViolationLocation,
} from './rule-violation.js';

export function findDuplicates<T>(elements: T[]): T[] {
  return elements.filter(
    (element, index) => elements.indexOf(element) !== index,
  );
}

export function resolveViolationLocation(
  location: RuleViolationLocation | RuleViolationGroupLocation,
  format: ThymianFormat,
  ruleName: string,
): { heading: string; location: Location } {
  // A report shows a group by its key, as it did when the key was all a
  // grouped rule could return. The members stay with the rule result.
  if (isRuleViolationGroupLocation(location)) {
    return {
      heading: location.key,
      location: { type: 'custom', value: location.key },
    };
  }

  if (typeof location === 'string') {
    return {
      heading: location,
      location: { type: 'custom', value: location },
    };
  }

  if (location.elementType === 'node') {
    const node = format.getNode(location.elementId);

    if (!node) {
      throw new ThymianBaseError(
        `Invalid rule violation location for rule ${ruleName}.`,
        {
          name: 'InvalidRuleViolationLocationError',
          ref: 'https://thymian.dev/references/errors/invalid-rule-violation-location-error/',
        },
      );
    }

    let heading = location.label ?? '';

    if (isNodeType(node, 'http-request')) {
      heading = heading || thymianRequestToString(node);
    } else if (isNodeType(node, 'http-response')) {
      heading = heading || thymianResponseToString(node);
    }

    return {
      heading,
      location: {
        type: 'thymianFormat',
        elementType: 'node',
        elementId: location.elementId,
        pointer: location.pointer ?? '',
      },
    };
  }

  if (!format.graph.hasEdge(location.elementId)) {
    throw new ThymianBaseError(
      `Invalid rule violation location for rule ${ruleName}.`,
      {
        name: 'InvalidRuleViolationLocationError',
        ref: 'https://thymian.dev/references/errors/invalid-rule-violation-location-error/',
      },
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const edge = format.getEdge(location.elementId)!;

  let heading: string;

  if (isEdgeType(edge, 'http-transaction')) {
    const [edgeSource, edgeTarget] = format.graph.extremities(
      location.elementId,
    );
    const req = format.getNode<ThymianHttpRequest>(edgeSource);
    const res = format.getNode<ThymianHttpResponse>(edgeTarget);

    if (!req || !res) {
      throw new ThymianBaseError(
        `Invalid rule violation location for rule ${ruleName}.`,
        {
          name: 'InvalidRuleViolationLocationError',
          ref: 'https://thymian.dev/references/errors/invalid-rule-violation-location-error/',
        },
      );
    }

    heading = location.label ?? thymianHttpTransactionToString(req, res);
  } else {
    heading = location.label ?? edge.label;
  }

  return {
    heading,
    location: {
      type: 'thymianFormat',
      elementType: 'edge',
      elementId: location.elementId,
      pointer: location.pointer ?? '',
    },
  };
}

export function isRuleEnabled(rule: Rule): boolean {
  return (
    rule.meta.severity !== 'off' &&
    !(rule.meta.type.length === 1 && rule.meta.type[0] === 'informational')
  );
}

// `meta.type` is the authority for whether a rule runs in a given execution
// mode. Dispatching on the mere presence of an execution function is not
// enough: a profile (or user `rules:{}` config) can narrow a rule's type — e.g.
// drop `static` — while the now-unused function property stays on the rule, so
// only a type check makes that narrowing actually stop execution. The load-time
// execution invariant guarantees a declared executable type has its function,
// so this never skips a rule that legitimately should run.
export function ruleRunsInMode(rule: Rule, mode: ExecutableRuleType): boolean {
  return isRuleEnabled(rule) && rule.meta.type.includes(mode);
}

export interface RuleExecutionDiagnosticsProvider<TDiagnostics = unknown> {
  getRuleExecutionDiagnostics(): TDiagnostics | undefined;
}

export type RunRulesResult<TDiagnostics = unknown> = Record<
  string,
  {
    diagnostics: TDiagnostics | undefined;
    ruleFnResult: RuleFnResult<
      RuleViolationLocation | RuleViolationGroupLocation
    >[];
  }
>;

export type RuleRunnerAdapter<
  Context extends RuleExecutionDiagnosticsProvider<TDiagnostics>,
  TDiagnostics = unknown,
> = {
  errorName: string;
  mode: 'static' | 'analytics' | 'test';
  getRuleFn(rule: Rule):
    | ((
        context: Context,
        options: Record<PropertyKey, unknown> & {
          mode: 'static' | 'analytics' | 'test';
        },
        logger: Logger,
      ) =>
        | RuleFnResult<RuleViolationLocation | RuleViolationGroupLocation>[]
        | Promise<
            RuleFnResult<RuleViolationLocation | RuleViolationGroupLocation>[]
          >)
    | undefined;
  createContext(
    rule: Rule,
    options: SingleRuleConfiguration | undefined,
  ): Context;
};

export function runRulesResultToViolations<TDiagnostics>(
  result: RunRulesResult<TDiagnostics>,
  rules: Rule[],
): EvaluatedRuleViolation[] {
  const ruleMap = new Map(rules.map((r) => [r.meta.name, r]));
  const violations: EvaluatedRuleViolation[] = [];

  for (const [ruleName, { ruleFnResult }] of Object.entries(result)) {
    const rule = ruleMap.get(ruleName);
    if (!rule) {
      continue;
    }

    for (const entry of ruleFnResult) {
      if (entry.violation === undefined) {
        continue;
      }
      violations.push({
        ruleName,
        severity: rule.meta.severity as Exclude<RuleSeverity, 'off'>,
        location: entry.location,
        message:
          entry.violation.message ||
          (rule.meta.summary ?? rule.meta.description ?? rule.meta.name),
      });
    }
  }

  return violations;
}

export type RunRulesOptions = {
  /**
   * End the run on the first rule that breaks, by rejecting with the
   * adapter's `errorName`, instead of reporting it `errored` and going on
   * (ADR-0034). For a caller to whom a broken rule is the bug under test,
   * such as `@thymian/rules-testing`. Defaults to `false`.
   */
  failFast?: boolean;
};

// What the context of a rule that broke recorded before it broke, if it can
// still say. Asking must not break the run in turn.
function diagnosticsOf<TDiagnostics>(
  context: RuleExecutionDiagnosticsProvider<TDiagnostics> | undefined,
): TDiagnostics | undefined {
  try {
    return context?.getRuleExecutionDiagnostics();
  } catch {
    return undefined;
  }
}

/**
 * Runs every rule that runs in the adapter's mode, in order.
 *
 * A rule that breaks does not end the run (ADR-0034): whatever it throws —
 * from its function, its context's creation, or a location it may not make —
 * becomes one result carrying the error, at {@link ERRORED_EXECUTION_NAME},
 * and the next rule runs. The validation contexts catch what breaks while
 * judging one transaction themselves, at that transaction. Only duplicate rule
 * names end the run, before any rule runs. With `failFast`, the first error,
 * thrown or recorded by a context, rejects the run instead.
 */
export async function runRules<
  Context extends RuleExecutionDiagnosticsProvider<TDiagnostics>,
  TDiagnostics = unknown,
>(
  logger: Logger,
  rules: Rule[],
  format: ThymianFormat,
  rulesConfig: RulesConfiguration,
  adapter: RuleRunnerAdapter<Context, TDiagnostics>,
  { failFast = false }: RunRulesOptions = {},
): Promise<RunRulesResult<TDiagnostics>> {
  const duplicateRuleNames = findDuplicates(rules.map((r) => r.meta.name));

  if (duplicateRuleNames.length > 0) {
    throw new ThymianBaseError(
      `Duplicate rule names found: ${duplicateRuleNames.join(', ')}`,
      {
        name: 'DuplicateRuleNamesError',
        ref: 'https://thymian.dev/references/errors/duplicate-rule-names-error/',
      },
    );
  }

  const filteredRules = rules.filter((rule) =>
    ruleRunsInMode(rule, adapter.mode),
  );
  const result: RunRulesResult<TDiagnostics> = {};

  for (const rule of filteredRules) {
    const options = isRuleSeverityLevel(rulesConfig[rule.meta.name])
      ? {}
      : (rulesConfig[rule.meta.name] as SingleRuleConfiguration | undefined);

    let context: Context | undefined;

    try {
      const ruleFn = adapter.getRuleFn(rule);

      if (!ruleFn) {
        continue;
      }

      context = adapter.createContext(rule, options);

      const ruleFnResult = await ruleFn(
        context,
        {
          ...((options ?? {}).options ?? {}),
          mode: adapter.mode,
        },
        logger.child(rule.meta.name),
      );

      // Only a validation context makes a group location; one a rule made
      // itself, or copied, names members nothing vouches for.
      for (const { location } of ruleFnResult) {
        if (
          isRuleViolationGroupLocation(location) &&
          !isGroupLocationMadeByContext(location)
        ) {
          throw new ThymianBaseError(
            `Invalid rule violation location for rule ${rule.meta.name}: a rule cannot make a group location.`,
            {
              name: 'InvalidRuleViolationLocationError',
              ref: 'https://thymian.dev/references/errors/invalid-rule-violation-location-error/',
            },
          );
        }
      }

      if (failFast) {
        const recorded = ruleFnResult.find(({ error }) => error !== undefined);
        if (recorded?.error) {
          throw recorded.error;
        }
      }

      const diagnostics = context.getRuleExecutionDiagnostics();

      result[rule.meta.name] = { diagnostics, ruleFnResult };
    } catch (e) {
      if (failFast) {
        throw new ThymianBaseError(
          `Error running rule ${rule.meta.name}: ${e instanceof ThymianBaseError ? e.message : e}`,
          {
            name: adapter.errorName,
            cause: e,
          },
        );
      }

      const errored = erroredRuleFnResult(ERRORED_EXECUTION_NAME, e);
      logger.debug(
        `Rule ${rule.meta.name} broke: ${errored.error?.stack ?? errored.error?.message}`,
      );

      result[rule.meta.name] = {
        diagnostics: diagnosticsOf(context),
        ruleFnResult: [errored],
      };
    }
  }

  return result;
}
