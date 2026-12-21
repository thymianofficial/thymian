import { randomUUID } from 'node:crypto';

import {
  createContextFromEmitter,
  createTestCaseExecution,
  createTestStep,
  createToolRun,
  erroredStatus,
  type ExecutionStatus,
  type FindingRecord,
  type HttpTestCase,
  type HttpTestCaseResult,
  type HttpTestCaseStep,
  type HttpTestResult,
  httpTestResultToRuleFindings,
  isCustomHttpTestCaseStep,
  isGroupedHttpTestCaseStep,
  isSingleHttpTestCaseStep,
  type Location,
  type Logger,
  NOT_APPLICABLE_EXECUTION_NAME,
  type ReportHttpTransaction,
  resolveLocationOrError,
  type Rule,
  ruleFindingToFindingRecord,
  type RuleFnResult,
  type RuleRunnerAdapter,
  rulesToRuleDescriptors,
  type RuleViolationGroupLocation,
  type RuleViolationLocation,
  runRules,
  type RunRulesResult,
  type SingleRuleConfiguration,
  type TestCaseExecution,
  type TestStep,
  ThymianBaseError,
  ThymianFormat,
  type ThymianPlugin,
  type ToolRun,
} from '@thymian/core';

import {
  HttpTestApiContext,
  type HttpTesterRuleDiagnostics,
  type RuleFnResultPlacement,
} from './http-test-api-context.js';

export {
  HttpTestApiContext,
  type HttpTesterCallDiagnostics,
  type HttpTesterRuleDiagnostics,
  type RuleFnResultPlacement,
} from './http-test-api-context.js';
export {
  NOT_APPLICABLE_EXECUTION_NAME,
  NOT_APPLICABLE_REASONS,
} from '@thymian/core';

/**
 * A step-level rule violation is kept so a failed step stays visible, but
 * WITHOUT a `ruleId` — rule attribution at step granularity is intentionally not
 * represented; the owning {@link TestCaseExecution}'s `ruleId` identifies the rule.
 */
function ruleViolationToStepFinding(
  violation: NonNullable<RuleFnResult['violation']>,
  rule: Rule,
): FindingRecord {
  const message = violation.message;
  return {
    id: randomUUID(),
    kind: 'rule-violation',
    title:
      message || (rule.meta.summary ?? rule.meta.description ?? rule.meta.name),
    ...(message
      ? { message: { text: message } }
      : rule.meta.explanation
        ? { message: { text: rule.meta.explanation } }
        : {}),
  } satisfies FindingRecord;
}

function buildTestStep(
  step: HttpTestCaseStep,
  stepIndex: number,
  stepPlacements: RuleFnResultPlacement[],
  caseResults: readonly HttpTestCaseResult[],
  rule: Rule,
  location: Location,
): TestStep {
  // `stepPlacements` are the placements the caller has already grouped for this
  // step (by each placement's `stepIndex`, derived from the result's
  // `location.stepIdx`).

  // Build the step's transactions, keeping a map from a transaction's raw index
  // in `step.transactions` to its index in the (filtered) `httpTransactions`, so
  // a finding's `transactionIndex` can be re-based onto the exposed array.
  const httpTransactions: ReportHttpTransaction[] = [];
  const rawToExposedTxIndex = new Map<number, number>();
  step.transactions.forEach((t, rawIdx) => {
    if (t.request !== undefined && t.response !== undefined) {
      rawToExposedTxIndex.set(rawIdx, httpTransactions.length);
      httpTransactions.push({ request: t.request, response: t.response });
    }
  });

  const rebaseTransactionIndex = (finding: FindingRecord): FindingRecord => {
    if (finding.transactionIndex === undefined) {
      return finding;
    }
    const exposed = rawToExposedTxIndex.get(finding.transactionIndex);
    if (exposed === undefined) {
      const rest = { ...finding };
      delete rest.transactionIndex;
      return rest;
    }
    return { ...finding, transactionIndex: exposed };
  };

  // Detail findings come from two sources, both funneled through the shared
  // HttpTestCaseResult/RuleFinding → FindingRecord mappers so all mapping lives
  // in one place: rule-based validation results carried on `RuleFnResult.findings`,
  // and the case's raw `HttpTestCaseResult`s tied to this step by `location.stepIdx`.
  const detailRecords: FindingRecord[] = [];

  for (const { result } of stepPlacements) {
    for (const finding of result.findings) {
      const record = ruleFindingToFindingRecord(finding);
      if (record) {
        detailRecords.push(rebaseTransactionIndex(record));
      }
    }
  }

  const stepResults = caseResults.filter(
    (result) => result.location?.stepIdx === stepIndex,
  );
  for (const finding of httpTestResultToRuleFindings(stepResults)) {
    const record = ruleFindingToFindingRecord(finding);
    if (record) {
      detailRecords.push(rebaseTransactionIndex(record));
    }
  }

  // A violation with no failure detail still needs a visible marker; when detail
  // findings already convey the failure, don't add a duplicate generic marker —
  // UNLESS the violation carries its own message (a distinct rationale that the
  // detail records don't convey), in which case keep it so it isn't dropped.
  // Every violation-bearing placement is considered (not just the first), so a
  // step carrying multiple violations with distinct messages renders each; the
  // generic marker and identical messages are collapsed to one.
  const violations = stepPlacements
    .map(({ result }) => result.violation)
    .filter((v) => v !== undefined);
  const hasFailureDetail = detailRecords.some(
    (f) => f.kind === 'assertion-failure' || f.kind === 'rule-violation',
  );

  const findings: FindingRecord[] = [];
  const seenMessages = new Set<string>();
  let emittedGenericMarker = false;
  for (const violation of violations) {
    // Suppress a generic marker only when detail already conveys the failure
    // AND the violation adds no distinct rationale of its own.
    if (hasFailureDetail && violation.message === undefined) {
      continue;
    }
    if (violation.message === undefined) {
      // All message-less violations render the same generic marker (the rule's
      // summary); emit it at most once.
      if (emittedGenericMarker) {
        continue;
      }
      emittedGenericMarker = true;
    } else {
      // Distinct messages each render; identical messages collapse to one.
      if (seenMessages.has(violation.message)) {
        continue;
      }
      seenMessages.add(violation.message);
    }
    findings.push(ruleViolationToStepFinding(violation, rule));
  }
  findings.push(...detailRecords);

  return createTestStep({
    name: `Step ${stepIndex + 1}`,
    location,
    findings,
    httpTransactions:
      httpTransactions.length > 0 ? httpTransactions : undefined,
  });
}

function stepToLocation(step: HttpTestCaseStep): Location {
  if (isSingleHttpTestCaseStep(step)) {
    return {
      type: 'thymianFormat',
      elementType: 'edge',
      elementId: step.source.transactionId,
      pointer: '',
    };
  }
  if (isGroupedHttpTestCaseStep(step)) {
    return { type: 'custom', value: step.source.key };
  }
  if (isCustomHttpTestCaseStep(step)) {
    const src = step.source;
    const value =
      src === null || typeof src !== 'object'
        ? String(src)
        : JSON.stringify(src);
    return { type: 'custom', value };
  }
  return { type: 'custom', value: 'unknown' };
}

/** Signals gathered from a test case's rule results that drive its status. */
interface TestCaseSignals {
  /** A rule reported a violation somewhere in this case. */
  hasViolation: boolean;
  /** First violation message, if any. */
  violationReason?: string;
  /** A `rule-skip` finding was reported for this case. */
  hasRuleSkip: boolean;
  /** First rule-skip reason, if any. */
  ruleSkipReason?: string;
  /**
   * Set when the case ran and the live re-check of `appliesTo` rejected every
   * pair sent in it: why (ADR-0030).
   */
  notApplicableReason?: string;
  /** The error a result placed in this case carries: the rule broke (ADR-0034). */
  error?: Error;
}

/**
 * The error that ended a test case because the rule or the framework broke
 * while running it (ADR-0034), or `undefined` when nothing broke.
 */
function errorOfTestCase(testCase: HttpTestCase): Error | undefined {
  for (const result of testCase.results) {
    if (result.type === 'execution-error') {
      if (result.cause !== undefined) {
        return result.cause;
      }
      const error = new Error(result.message);
      error.name = result.error;
      return error;
    }
  }
  return undefined;
}

/**
 * Map a test case to an {@link ExecutionStatus}. The execution status reflects
 * whether the *rule* found something, NOT the raw HTTP test-case outcome:
 * - a rule violation ⇒ `failed` (the only path to `failed`). An assertion
 *   failure is one, and so is a hook's fail verdict, which core records as an
 *   assertion failure (ADR-0031);
 * - otherwise a case the rule or the framework broke in ⇒ `errored`, with the
 *   error's name and message (ADR-0034): a `.transactions()` callback or an
 *   `expectForTransaction` that threw something other than an assertion, or a
 *   step `singleStepForTransaction` could not resolve. It must not blame the
 *   API under test;
 * - otherwise a `rule-skip` signal, a skipped case, or a case the pipeline
 *   failed without an assertion failure ⇒ `skipped`;
 * - otherwise a case whose every pair the live re-check of `appliesTo`
 *   rejected ⇒ `notApplicable`, with the reason it recorded (ADR-0030);
 * - otherwise ⇒ `passed`.
 */
function computeTestCaseStatus(
  testCase: HttpTestCase,
  signals: TestCaseSignals,
): ExecutionStatus {
  const durationMilliseconds =
    testCase.end !== undefined ? testCase.end - testCase.start : undefined;

  if (signals.hasViolation) {
    // A violation placed from an assertion failure carries no message of its
    // own; the reason the pipeline failed the case with (the assertion's or the
    // hook's message) is the one to show.
    const reason = signals.violationReason ?? testCase.reason;

    return {
      kind: 'failed',
      ...(reason ? { reason } : {}),
      ...(durationMilliseconds !== undefined ? { durationMilliseconds } : {}),
    };
  }

  const error = signals.error ?? errorOfTestCase(testCase);
  if (error !== undefined) {
    return erroredStatus(error);
  }

  if (signals.hasRuleSkip) {
    return {
      kind: 'skipped',
      ...(signals.ruleSkipReason ? { reason: signals.ruleSkipReason } : {}),
    };
  }

  if (testCase.status === 'skipped' || testCase.status === 'failed') {
    return {
      kind: 'skipped',
      ...(testCase.reason ? { reason: testCase.reason } : {}),
    };
  }

  if (signals.notApplicableReason !== undefined) {
    return { kind: 'notApplicable', reason: signals.notApplicableReason };
  }

  return {
    kind: 'passed',
    ...(durationMilliseconds !== undefined ? { durationMilliseconds } : {}),
  };
}

/**
 * Combine the placements the context recorded with placements synthesized for
 * rule results that reference an executed transaction but weren't placed.
 *
 * A rule may collect violations from a `.transactions()` inspection callback and
 * return them directly (rather than failing the test case), so the context never
 * records a placement for them. Each such result still carries the transaction's
 * edge id, so we match it back to the test case/step that ran that transaction —
 * letting it render on the right step instead of falling through to the unplaced
 * fallback.
 */
function resolvePlacements(
  testResult: HttpTestResult,
  contextPlacements: RuleFnResultPlacement[],
  ruleFnResult: RuleFnResult<
    RuleViolationLocation | RuleViolationGroupLocation
  >[],
  alreadyConsumed: ReadonlySet<
    RuleFnResult<RuleViolationLocation | RuleViolationGroupLocation>
  >,
  allPlacedResults: ReadonlySet<
    RuleFnResult<RuleViolationLocation | RuleViolationGroupLocation>
  >,
): RuleFnResultPlacement[] {
  // Tie-break: an unplaced result carries only an edge id (no step index), so
  // when the same `source.transactionId` runs in more than one step/case we
  // cannot tell which occurrence it belongs to. We attach it to the FIRST test
  // case that ran the edge, and within that case to the LAST step that ran it.
  // A replayed step (see replay-previous-step.operator) reuses the previous
  // step's source, and the replay is the probe a rule reports on — so the last
  // occurrence is the request that actually failed.
  // Known exception: `server-may-send-content-length-for-head-response` replays
  // a HEAD as GET on the same edge but reports on the HEAD, so its violation
  // renders under the GET step. Its message names both lengths, so nothing is
  // lost.
  const positionByEdgeId = new Map<
    string,
    { testCaseIndex: number; stepIndex: number }
  >();
  testResult.cases.forEach((testCase, testCaseIndex) => {
    testCase.steps.forEach((step, stepIndex) => {
      for (const transaction of step.transactions) {
        const id = transaction.source?.transactionId;
        if (id === undefined) {
          continue;
        }
        const recorded = positionByEdgeId.get(id);
        if (
          recorded === undefined ||
          recorded.testCaseIndex === testCaseIndex
        ) {
          positionByEdgeId.set(id, { testCaseIndex, stepIndex });
        }
      }
    });
  });

  // `allPlacedResults` spans EVERY diagnostics entry, not just this one: a
  // result placed by another `ctx.httpTest()`/`ctx.validate*()` call must never
  // be synthesized into a different entry that merely ran the same edge id, or
  // one failure double-reports and flips a passing case from another call.
  const synthesized: RuleFnResultPlacement[] = [];
  for (const result of ruleFnResult) {
    if (allPlacedResults.has(result) || alreadyConsumed.has(result)) {
      continue;
    }
    const { location } = result;
    const edgeId =
      typeof location !== 'string' && location.elementType === 'edge'
        ? location.elementId
        : undefined;
    const position =
      edgeId !== undefined ? positionByEdgeId.get(edgeId) : undefined;
    if (position !== undefined) {
      synthesized.push({ result, ...position });
    }
  }

  return [...contextPlacements, ...synthesized];
}

// exported for testing
export function createRuns(
  pluginName: string,
  ruleResults: RunRulesResult<HttpTesterRuleDiagnostics>,
  rules: Rule[] = [],
  thymianFormat: ThymianFormat,
  logger: Logger,
  thymianFormatVersion?: string,
): ToolRun[] {
  const ruleMap = new Map(rules.map((r) => [r.meta.name, r]));
  const executions: TestCaseExecution[] = [];

  for (const [ruleName, { ruleFnResult, diagnostics }] of Object.entries(
    ruleResults,
  )) {
    const rule = ruleMap.get(ruleName);
    if (!rule) {
      continue;
    }

    const consumedResults = new Set<
      RuleFnResult<RuleViolationLocation | RuleViolationGroupLocation>
    >();

    if (diagnostics) {
      // Every result placed by ANY diagnostics entry, computed once. Guards
      // synthesis against cross-entry leaks (see resolvePlacements).
      const allPlacedResults = new Set(
        diagnostics.calls.flatMap((d) => d.placements).map((p) => p.result),
      );
      for (const {
        testResult,
        placements,
        rejectedCases = [],
      } of diagnostics.calls) {
        const resolvedPlacements = resolvePlacements(
          testResult,
          placements,
          ruleFnResult,
          consumedResults,
          allPlacedResults,
        );
        testResult.cases.forEach((testCase, testCaseIndex) => {
          const casePlacements = resolvedPlacements.filter(
            (p) => p.testCaseIndex === testCaseIndex,
          );

          // Case-level placements (no step index) no longer become findings —
          // the case outcome lives on `status`. Accumulate violation/rule-skip
          // signals across every placement (case- and step-level) to derive it.
          const signals: TestCaseSignals = {
            hasViolation: false,
            hasRuleSkip: false,
            notApplicableReason: rejectedCases.find(
              (rejected) => rejected.testCaseIndex === testCaseIndex,
            )?.reason,
          };
          for (const { result } of casePlacements) {
            consumedResults.add(result);
            if (result.error !== undefined) {
              signals.error ??= result.error;
            }
            if (result.violation !== undefined) {
              signals.hasViolation = true;
              if (signals.violationReason === undefined) {
                signals.violationReason = result.violation.message;
              }
            }
            for (const finding of result.findings) {
              if (finding.kind === 'rule-skip') {
                signals.hasRuleSkip = true;
                if (signals.ruleSkipReason === undefined) {
                  signals.ruleSkipReason = finding.reason ?? finding.message;
                }
              }
            }
          }

          // Group the case's placements by step once, so each step reads its
          // own slice instead of re-scanning all case placements per step.
          const placementsByStep = new Map<number, RuleFnResultPlacement[]>();
          for (const placement of casePlacements) {
            if (placement.stepIndex === undefined) {
              continue; // case-level placement — not tied to a step
            }
            const list = placementsByStep.get(placement.stepIndex);
            if (list) {
              list.push(placement);
            } else {
              placementsByStep.set(placement.stepIndex, [placement]);
            }
          }

          const steps = testCase.steps.map((step, stepIndex) =>
            buildTestStep(
              step,
              stepIndex,
              placementsByStep.get(stepIndex) ?? [],
              testCase.results,
              rule,
              stepToLocation(step),
            ),
          );

          executions.push(
            createTestCaseExecution({
              name: testCase.name,
              ruleId: ruleName,
              status: computeTestCaseStatus(testCase, signals),
              steps,
            }),
          );
        });
      }
    }

    // A rule whose applicability accepted nothing is reported once, on an
    // empty case, with the reason the context recorded (ADR-0030). A result
    // it still returned is surfaced by the fallback below instead.
    if (diagnostics?.notApplicable && ruleFnResult.length === 0) {
      executions.push(
        createTestCaseExecution({
          name: NOT_APPLICABLE_EXECUTION_NAME,
          ruleId: ruleName,
          status: {
            kind: 'notApplicable',
            reason: diagnostics.notApplicable.reason,
          },
          steps: [],
        }),
      );
    }

    // Fallback: a result that could not be attached to any executed test
    // case/step (it references no known transaction, e.g. a rule reporting at a
    // non-edge location). Emit a standalone test case (folding any diagnostic
    // text into the reason) and warn, so the result is still surfaced.
    for (const result of ruleFnResult) {
      if (consumedResults.has(result)) {
        continue;
      }

      const resolvedLocation = resolveLocationOrError(
        result.location,
        thymianFormat,
        ruleName,
      );
      const error =
        'error' in resolvedLocation ? resolvedLocation.error : result.error;

      const reasonParts: string[] = [];
      if (result.violation?.message) {
        reasonParts.push(result.violation.message);
      }
      for (const finding of result.findings) {
        if (finding.title) {
          reasonParts.push(finding.title);
        }
      }
      const reason = reasonParts.join('; ') || undefined;

      // A rule that broke ⇒ errored; a violation ⇒ failed; anything else
      // couldn't be placed/executed ⇒ skipped.
      const status: ExecutionStatus =
        error !== undefined
          ? erroredStatus(error)
          : result.violation !== undefined
            ? { kind: 'failed', ...(reason ? { reason } : {}) }
            : { kind: 'skipped', ...(reason ? { reason } : {}) };

      // A rule that broke outside any test case is expected here, not a
      // result that lost its place.
      if (status.kind !== 'errored') {
        logger.warn(
          `${pluginName}: rule "${ruleName}" produced an unplaced result at ${resolvedLocation.heading}; emitting a ${status.kind} test case.`,
        );
      }

      executions.push(
        createTestCaseExecution({
          name: resolvedLocation.heading,
          ruleId: ruleName,
          status,
          steps: [],
        }),
      );
    }
  }

  const ruleDescriptors = rulesToRuleDescriptors(rules, 'test');

  return [
    createToolRun({
      tool: { name: pluginName },
      runType: 'test',
      executions,
      rules: ruleDescriptors.length > 0 ? ruleDescriptors : undefined,
      // Reuse the hash carried by the serialized input format when provided,
      // instead of recomputing it here.
      thymianFormatVersion: thymianFormatVersion ?? thymianFormat.toHash(),
    }),
  ];
}

export function createHttpTesterPlugin(
  pluginName = '@thymian/plugin-http-tester',
): ThymianPlugin {
  return {
    name: pluginName,
    version: '0.x',
    actions: {
      listensOn: ['core.test'],
    },
    async plugin(emitter, logger) {
      emitter.onAction(
        'core.test',
        async ({ format, rules = [], rulesConfig = {}, targetUrl }, ctx) => {
          const thymianFormat = ThymianFormat.import(format);
          let normalizedOrigin: string | undefined;

          if (targetUrl != null) {
            try {
              const url = new URL(targetUrl);
              normalizedOrigin = url.origin;
            } catch (error) {
              throw new ThymianBaseError(
                `Invalid value for --target-url / config key "targetUrl" ("${targetUrl}"): ${(error as Error).message}`,
                {
                  suggestions: [
                    'Provide a valid URL including the protocol (e.g., "http://localhost:3000").',
                  ],
                },
              );
            }
          }

          const context = createContextFromEmitter(
            thymianFormat,
            logger,
            emitter,
            normalizedOrigin,
          );

          const adapter: RuleRunnerAdapter<
            HttpTestApiContext,
            HttpTesterRuleDiagnostics
          > = {
            errorName: 'TestLinterError',
            mode: 'test',
            getRuleFn: (rule) => rule.testRule,
            createContext: (
              rule: Rule,
              options: SingleRuleConfiguration | undefined,
            ) =>
              new HttpTestApiContext(
                rule.meta.name,
                context,
                (options ?? {}).skipOrigins,
              ),
          };

          const ruleResults = await runRules(
            logger,
            rules,
            thymianFormat,
            rulesConfig,
            adapter,
          );

          ctx.reply(
            createRuns(
              pluginName,
              ruleResults,
              rules,
              thymianFormat,
              logger,
              format.attributes.hash,
            ),
          );
        },
      );
    },
  };
}

export const httpTesterPlugin = createHttpTesterPlugin();

export default httpTesterPlugin;
