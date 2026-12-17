import type { CapturedTrace, Rule, ThymianFormat } from '@thymian/core';

import type { RecordedPair } from './recorded.js';
import type { RuleTestExecution } from './rule-test-execution.js';
import { ruleUnderTest } from './rule-under-test.js';
import { runAnalyze } from './run-analyze.js';
import { runLint } from './run-lint.js';
import { type Respond, runTest } from './run-test.js';

/**
 * One method per validation context a rule can declare.
 */
export type RuleTester = {
  /**
   * Runs the rule as `thymian lint` does and returns one execution per
   * transaction of the format, in the order the transactions were added,
   * followed by the executions the engine located anywhere else.
   *
   * Throws when the rule does not declare `static`.
   */
  runLint(format: ThymianFormat): Promise<RuleTestExecution[]>;
  /**
   * Runs the rule as `thymian test` does, without a network, and returns the
   * same list in the same order as `static`. Every request the tester builds
   * is answered in-process: as the format declares it, or by `respond`.
   *
   * Throws when the rule does not declare `test`.
   */
  runTest(
    format: ThymianFormat,
    configuration?: RunTestConfiguration,
  ): Promise<RuleTestExecution[]>;
  /**
   * Runs the rule as `thymian analyze` does, against traffic held in memory.
   * Without `traffic` that is every transaction of the format recorded once,
   * the request the format describes answered as the format declares it, and
   * the list is the same, in the same order, as for `static`.
   *
   * With `traffic` the list is one entry per recording, in traffic order, on
   * the transaction it matches; then the transactions that were never
   * recorded, as `notApplicable`; then the executions the engine located
   * anywhere else.
   *
   * Throws when the rule does not declare `analytics`, without `traffic`
   * when the request of a transaction cannot be built from the format, and
   * with `traffic` for a trace without hops.
   */
  runAnalyze(
    format: ThymianFormat,
    configuration?: RunAnalyzeConfiguration,
  ): Promise<RuleTestExecution[]>;
};

/**
 * The traffic a rule is tested against in `analytics`.
 */
export type RunAnalyzeConfiguration = {
  /**
   * The recordings the analyzer reads, in place of every transaction recorded
   * once, each a recorded pair or a trace.
   *
   * A recorded pair is one hop from a user agent to an origin server, with
   * nothing missing. `recorded(format, transactionId, overrides?)` gives the
   * conforming pair of a transaction.
   *
   * A trace is core's `CapturedTrace`, of any number of hops, stored as it is
   * with the role and the Capture Gaps each message carries in its `meta`. It
   * is one recording, of the transaction its first hop matches: what the rule
   * says about it in its own run, on its label, on any hop's label or on the
   * transaction a later hop matches, is listed in that place. An empty trace
   * throws.
   *
   * A transaction may be recorded several times, and each recording is judged
   * on its own; a trace is judged whole. A rule that compares recordings is
   * placed by location instead.
   */
  traffic?: (RecordedPair | CapturedTrace)[];
};

/**
 * The server a rule is tested against in `test`.
 */
export type RunTestConfiguration = {
  /**
   * Decides what the server answers to a request. It is given the id of the
   * transaction the request is aimed at, the conforming response of that
   * transaction and the request that was sent. Without it the server answers
   * every request with the conforming response.
   *
   * An answer with another status than the transaction declares makes the
   * transaction `skipped`: the tester does not ask the rule about it.
   */
  respond?: Respond;
};

/**
 * How the rule is configured for the run.
 */
export type RuleTesterConfiguration<
  Options extends Record<PropertyKey, unknown> = Record<PropertyKey, unknown>,
> = {
  /**
   * The rule's options, handed to the rule function as the `options` of the
   * rule's entry in a config are. Call `createRuleTester` once per configuration to
   * test. `createRuleTester` throws when the rule's options schema does not accept
   * them.
   */
  options?: Options;
};

/**
 * Tests a rule through the real engine of a validation context it declares.
 *
 * The rule runs whatever severity it ships with, `off` included, and a
 * `failed` execution carries the severity the rule declares.
 *
 * @example
 * ```typescript
 * const format = createThymianFormat();
 * const launchCreated = addTransaction(
 *   format,
 *   createPostRequest({ path: '/launches' }),
 *   createCreatedResponse(),
 * );
 *
 * expect(await createRuleTester(createdResponsesHaveLocation).runLint(format)).toMatchObject([
 *   { location: { elementId: launchCreated }, status: 'failed' },
 * ]);
 * ```
 */
export function createRuleTester<Options extends Record<PropertyKey, unknown>>(
  rule: Rule<Options>,
  { options }: RuleTesterConfiguration<Options> = {},
): RuleTester {
  // A rule's options type is fixed by its own schema; the engines take rules
  // of any options type the same way.
  const anyRule = rule as unknown as Rule;
  const underTest = ruleUnderTest(anyRule, options);

  return {
    async runLint(format) {
      assertDeclares(anyRule, 'runLint', 'static');
      return runLint(underTest, format);
    },
    async runTest(format, { respond } = {}) {
      assertDeclares(anyRule, 'runTest', 'test');
      return runTest(underTest, format, respond);
    },
    async runAnalyze(format, { traffic } = {}) {
      assertDeclares(anyRule, 'runAnalyze', 'analytics');
      return runAnalyze(underTest, format, traffic);
    },
  };
}

function assertDeclares(
  rule: Rule,
  method: keyof RuleTester,
  context: 'static' | 'test' | 'analytics',
): void {
  if (!rule.meta.type.includes(context)) {
    throw new Error(
      `${method} runs a rule in "${context}", and rule "${rule.meta.name}" does not declare it. It declares: ${rule.meta.type.join(', ')}.`,
    );
  }
}
