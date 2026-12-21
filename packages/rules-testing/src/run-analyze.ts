import { isDeepStrictEqual } from 'node:util';

import {
  type CapturedTrace,
  capturedTraceToString,
  type CapturedTransaction,
  httpTransactionToLabel,
  isDefaultResponse,
  NoopLogger,
  type RuleRunnerAdapter,
  runRules,
  type ThymianFormat,
} from '@thymian/core';
import {
  AnalyticsApiContext,
  SqliteHttpTransactionRepository,
} from '@thymian/plugin-http-analyzer';

import { recorded, type RecordedPair } from './recorded.js';
import {
  executionsElsewhere,
  executionsOn,
  listExecutions,
  reportedExecutions,
  type RuleTestExecution,
  type TransactionOf,
  transactionOfEdge,
} from './rule-test-execution.js';
import type { RuleUnderTest } from './rule-under-test.js';
import {
  type ApplicabilityCalls,
  applicableTransactions,
  observeApplicability,
  type StatedApplicability,
} from './stated-applicability.js';

const logger = new NoopLogger();

/**
 * The analyzer takes every Applicability as a filter expression, asked of the
 * recorded pair. Only a rule that reads whole traces states none.
 */
const applicabilityCalls: ApplicabilityCalls = {
  stating: new Set([
    'validateCommonHttpTransactions',
    'validateGroupedCommonHttpTransactions',
    'validateHttpTransactions',
    'validateCapturedHttpTransactions',
  ]),
  notStating: new Set(['validateCapturedHttpTraces']),
};

/**
 * What the analyzer said about one body of traffic: the executions it
 * reported, whether the rule applies to a transaction as recorded there, and
 * whether it applies to anything recorded there.
 */
type Analysis = {
  reported: RuleTestExecution[];
  isApplicable(transactionId: string): boolean;
  appliesToAnything: boolean;
};

/**
 * Runs a rule in `analytics` against the traffic: every transaction of the
 * format recorded once, conforming, unless traffic is handed in. A `default`
 * transaction declares no status to answer with, so it is not recorded. The
 * format recorded once is listed as in `static`.
 *
 * Handed-in traffic is listed per recording. A trace is one recording, of the
 * transaction its first hop matches. With two recordings or more, the rule
 * also runs on each recording alone, a trace as a whole. When their
 * executions together equal the whole run's, ignoring order, each recording's
 * place holds every execution of its own run, keeping its location. A
 * recording the rule reported nothing on is `passed` when the rule applied to
 * anything in its own run, else `notApplicable`. Recordings come in traffic
 * order, then the transactions no first hop matched, as `notApplicable`, then
 * the executions of recordings that match no transaction.
 *
 * A rule that compares recordings makes the runs alone differ. The whole run
 * is then placed by location: a recording's or hop's label goes to the place
 * of the transaction that recording matched (a matched recording wins a label
 * it shares with an unmatched one), an edge to its transaction's place, and
 * each recording of a transaction shows all that was reported on it.
 *
 * Throws, before anything runs, for a handed-in trace without hops.
 */
export async function runAnalyze(
  underTest: RuleUnderTest,
  format: ThymianFormat,
  handedIn?: (RecordedPair | CapturedTrace)[],
): Promise<RuleTestExecution[]> {
  handedIn?.forEach((entry, index) => {
    if (Array.isArray(entry) && entry.length === 0) {
      throw new Error(
        `Cannot analyze traffic entry ${index}: a trace needs at least one hop.`,
      );
    }
  });

  const transactions = format.getThymianHttpTransactions();
  const traffic = (
    handedIn ??
    transactions
      .filter(({ thymianRes }) => !isDefaultResponse(thymianRes))
      .map(({ transactionId }) => recorded(format, transactionId))
  ).map(asTrace);
  // Per recording, in traffic order: the id of the transaction each hop
  // matches. A recording is of the transaction its first hop matches.
  const hopsMatched = traffic.map((trace) =>
    trace.map((hop) => matchedTransaction(format, hop)),
  );
  const matched = hopsMatched.map(([first]) => first);
  // The analyzer locates what a rule returns about a recording on its label,
  // or on the label of one of its hops: such an execution is about the
  // transaction the recording matched.
  const transactionOfLabel = transactionOfEachLabel(
    traffic.flatMap((trace, index) =>
      labelsOf(trace).map((label) => ({
        label,
        transactionId: matched[index],
      })),
    ),
  );
  const transactionOf: TransactionOf = (location) =>
    typeof location === 'string'
      ? transactionOfLabel.get(location)
      : transactionOfEdge(location);

  const whole = await analyze(underTest, format, traffic);

  // The format recorded once is listed as the format is, as in `static`. A
  // transaction whose recording the format cannot tell from another's has no
  // recording of its own, and the rule was not asked about it there.
  if (handedIn === undefined) {
    return listExecutions(
      format,
      whole.reported,
      (transactionId) =>
        matched.includes(transactionId) && whole.isApplicable(transactionId),
      transactionOf,
    );
  }

  const byId = new Map(
    transactions.map((transaction) => [transaction.transactionId, transaction]),
  );
  // Per recording, in traffic order: the transaction whose place it takes.
  const places = matched.map((transactionId) =>
    transactionId === undefined ? undefined : byId.get(transactionId),
  );
  const unrecorded = transactions.filter(
    ({ transactionId }) => !matched.includes(transactionId),
  );

  // The analyzer locates an execution on a transaction or a label, not on the
  // recording. Which recording an execution is about is therefore asked of
  // each recording alone, a trace as a whole.
  const analysesAlone: Analysis[] = [];
  if (traffic.length < 2) {
    analysesAlone.push(whole);
  } else {
    for (const trace of traffic) {
      analysesAlone.push(await analyze(underTest, format, [trace]));
    }
  }

  if (
    sameExecutions(
      analysesAlone.flatMap(({ reported }) => reported),
      whole.reported,
    )
  ) {
    return [
      ...places.flatMap((transaction, index) => {
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const { reported, appliesToAnything } = analysesAlone[index]!;
        if (transaction === undefined) {
          return [];
        }

        return reported.length > 0
          ? reported
          : executionsOn(
              transaction,
              [],
              appliesToAnything ? 'passed' : 'notApplicable',
            );
      }),
      ...unrecorded.flatMap((transaction) =>
        executionsOn(transaction, [], 'notApplicable'),
      ),
      ...places.flatMap((transaction, index) =>
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        transaction === undefined ? analysesAlone[index]!.reported : [],
      ),
    ];
  }

  // A rule that compares recordings with each other says something else
  // about one of them alone. What it reported with all of them present is
  // then placed by location, and stands for every recording of a transaction.
  return [
    ...places.flatMap((transaction, index) =>
      transaction === undefined
        ? []
        : executionsOn(
            transaction,
            whole.reported,
            // The whole run applies the rule to every recording at once, so
            // what it applied to is asked of the transactions this
            // recording's hops matched, not of the run as a whole.
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            hopsMatched[index]!.some(
              (transactionId) =>
                transactionId !== undefined &&
                whole.isApplicable(transactionId),
            )
              ? 'passed'
              : 'notApplicable',
            transactionOf,
          ),
    ),
    ...unrecorded.flatMap((transaction) =>
      executionsOn(transaction, whole.reported, 'notApplicable', transactionOf),
    ),
    ...executionsElsewhere(transactions, whole.reported, transactionOf),
  ];
}

/**
 * Whether two runs reported the same executions, in any order.
 */
function sameExecutions(
  some: RuleTestExecution[],
  others: RuleTestExecution[],
): boolean {
  const unmatched = [...others];

  return (
    some.length === others.length &&
    some.every((execution) => {
      const at = unmatched.findIndex((other) =>
        isDeepStrictEqual(execution, other),
      );
      if (at === -1) {
        return false;
      }
      unmatched.splice(at, 1);
      return true;
    })
  );
}

/**
 * The analyzer's own context evaluates the rule against the traffic, held in
 * memory, with the format present, and core's rule runner and report builder
 * turn what it returns into executions, as they do for `thymian analyze`.
 *
 * Each trace is stored as it is, with the role and the Capture Gaps each of its
 * messages carries.
 */
async function analyze(
  underTest: RuleUnderTest,
  format: ThymianFormat,
  traffic: CapturedTrace[],
): Promise<Analysis> {
  const { rule, rulesConfig } = underTest;
  const repository = new SqliteHttpTransactionRepository(':memory:', logger);

  try {
    await repository.init();

    for (const trace of traffic) {
      repository.insertHttpTrace(trace);
    }

    const analyzerContext = () =>
      new AnalyticsApiContext({
        repository,
        logger,
        format,
        roles: rule.meta.appliesTo,
      });

    let stated: () => StatedApplicability = () => undefined;

    const adapter: RuleRunnerAdapter<AnalyticsApiContext> = {
      errorName: 'AnalyzeLinterError',
      mode: 'analytics',
      getRuleFn: (rule) => rule.analyzeRule,
      createContext: () => {
        const observed = observeApplicability(
          analyzerContext(),
          applicabilityCalls,
        );
        stated = observed.stated;
        return observed.context;
      },
    };

    // A rule that breaks is the bug under test: it rejects (ADR-0034).
    const result = await runRules(
      logger,
      [rule],
      format,
      rulesConfig,
      adapter,
      {
        failFast: true,
      },
    );
    const applicable = applicableTransactions(stated(), analyzerContext());

    return {
      reported: reportedExecutions(result, underTest, format, 'analyze'),
      isApplicable: (transactionId) => applicable?.has(transactionId) ?? true,
      appliesToAnything: applicable === undefined || applicable.size > 0,
    };
  } finally {
    await repository.close();
  }
}

/**
 * A handed-in entry as the analyzer stores it. A recorded pair is recorded as
 * traffic read from a HAR file is by default, a user agent talking to an
 * origin server.
 *
 * Each hop of a trace is copied, so that a trace holding one hop twice is not
 * taken for a trace of one hop: core labels a trace by comparing its first
 * and its last hop by identity, and the analyzer reads back distinct objects.
 */
function asTrace(entry: RecordedPair | CapturedTrace): CapturedTrace {
  if (Array.isArray(entry)) {
    return entry.map((hop) => ({ ...hop }));
  }

  return [
    {
      request: { data: entry.request, meta: { role: 'user-agent' } },
      response: { data: entry.response, meta: { role: 'origin server' } },
    },
  ];
}

/**
 * The labels the analyzer locates an execution about the trace on: the
 * trace's own, from `validateCapturedHttpTraces`, and each hop's, from
 * `validateCapturedHttpTransactions`.
 */
function labelsOf(trace: CapturedTrace): string[] {
  return [
    ...new Set([
      capturedTraceToString(trace),
      ...trace.map(({ request, response }) =>
        httpTransactionToLabel(request.data, response.data),
      ),
    ]),
  ];
}

/**
 * The transaction each label is about: what the analyzer locates on the
 * label of a recording, or of one of its hops, is about the transaction that
 * recording matched. A recording that matched no transaction names none, and
 * leaves a label another recording shares to that one. The label does not
 * name the request's media type, so recordings of two transactions can share
 * one; such a label is about neither.
 */
function transactionOfEachLabel(
  recordings: { label: string; transactionId: string | undefined }[],
): Map<string, string | undefined> {
  const byLabel = new Map<string, string | undefined>();

  // `undefined` stands for a label shared by recordings of two transactions.
  for (const { label, transactionId } of recordings) {
    if (transactionId === undefined) {
      continue;
    }

    byLabel.set(
      label,
      byLabel.has(label) && byLabel.get(label) !== transactionId
        ? undefined
        : transactionId,
    );
  }

  return byLabel;
}

/**
 * The id of the transaction the analyzer recognises in a hop. None when it
 * matches no transaction or more than one, or cannot be asked of the format
 * at all, as for an origin that is no URL.
 */
function matchedTransaction(
  format: ThymianFormat,
  { request, response }: CapturedTransaction,
): string | undefined {
  try {
    return format.matchTransaction(request.data, response.data)?.[0];
  } catch {
    return undefined;
  }
}
