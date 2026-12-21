import { isAbsolute, join } from 'node:path';

import {
  type CapturedTrace,
  type CapturedTransaction,
  createAnalyzeExecution,
  createToolRun,
  type EvaluatedRuleViolation,
  executionsFromRunRulesResult,
  type Logger,
  NOT_APPLICABLE_EXECUTION_NAME,
  type Rule,
  type RuleRunnerAdapter,
  type RulesConfiguration,
  rulesToRuleDescriptors,
  runRules,
  type RunRulesResult,
  runRulesResultToViolations,
  runsCompletedJudging,
  type SerializedThymianFormat,
  type SingleRuleConfiguration,
  ThymianFormat,
  type ThymianPlugin,
  type ToolRun,
} from '@thymian/core';

import {
  AnalyticsApiContext,
  type HttpAnalyzerRuleDiagnostics,
} from './analytics-api-context.js';
import { SqliteHttpTransactionRepository } from './db/sqlite-http-transaction-repository.js';

export { AnalyticsApiContext } from './analytics-api-context.js';
export type { HttpTransactionRepository } from './db/http-transaction-repository.js';
export { SqliteHttpTransactionRepository } from './db/sqlite-http-transaction-repository.js';

declare module '@thymian/core' {
  interface ThymianActions {
    'http-analyzer.lint-analytics': {
      event: {
        format?: SerializedThymianFormat;
        transactions?: CapturedTransaction[];
        traces?: CapturedTrace[];
        rules?: Rule[];
        rulesConfig?: RulesConfiguration;
      };
      response: {
        runs: ToolRun[];
        violations: EvaluatedRuleViolation[];
        valid: boolean;
      };
    };

    'http-analyzer.lint-analytics-batch': {
      event: {
        format?: SerializedThymianFormat;
        rules?: Rule[];
        rulesConfig?: RulesConfiguration;
      };
      response: {
        runs: ToolRun[];
        violations: EvaluatedRuleViolation[];
        valid: boolean;
      };
    };
  }

  interface ThymianEvents {
    'http-analyzer.transaction': CapturedTransaction;
    'http-analyzer.trace': CapturedTrace;
  }
}

export type HttpAnalyzerStorage =
  { type: 'memory' } | { type: 'sqlite'; path?: string };

export type HttpAnalyzerPluginOptions = {
  storage?: HttpAnalyzerStorage;
};

function createAnalyzerAdapter(
  logger: Logger,
  format: ThymianFormat,
  repository: SqliteHttpTransactionRepository,
): RuleRunnerAdapter<AnalyticsApiContext, HttpAnalyzerRuleDiagnostics> {
  return {
    errorName: 'AnalyzeLinterError',
    mode: 'analytics',
    getRuleFn: (rule: Rule) => rule.analyzeRule,
    createContext: (rule: Rule, options: SingleRuleConfiguration | undefined) =>
      new AnalyticsApiContext({
        repository,
        logger,
        format,
        roles: rule.meta.appliesTo,
        skippedOrigins: (options ?? {}).skipOrigins,
      }),
  };
}

function createRuns(
  pluginName: string,
  format: ThymianFormat,
  ruleResults: RunRulesResult<HttpAnalyzerRuleDiagnostics>,
  _transactions: CapturedTransaction[] = [],
  rules: Rule[] = [],
  thymianFormatVersion?: string,
): ToolRun[] {
  const executions = executionsFromRunRulesResult(
    ruleResults,
    rules,
    format,
    'analyze',
  );

  // A rule that applied to no recorded transaction is reported once, with the
  // reason the context recorded (ADR-0030). A result it still returned is
  // reported instead.
  for (const [ruleName, { diagnostics, ruleFnResult }] of Object.entries(
    ruleResults,
  )) {
    if (diagnostics?.notApplicable && ruleFnResult.length === 0) {
      executions.push(
        createAnalyzeExecution({
          location: { type: 'custom', value: NOT_APPLICABLE_EXECUTION_NAME },
          ruleId: ruleName,
          status: {
            kind: 'notApplicable',
            reason: diagnostics.notApplicable.reason,
          },
        }),
      );
    }
  }

  const ruleDescriptors = rulesToRuleDescriptors(rules, 'analytics');

  return [
    createToolRun({
      tool: { name: pluginName },
      runType: 'analyze',
      executions,
      rules: ruleDescriptors.length > 0 ? ruleDescriptors : undefined,
      // Reuse the hash carried by the serialized input format when present;
      // fall back to recomputation (e.g. when no format was supplied).
      thymianFormatVersion: thymianFormatVersion ?? format.toHash(),
    }),
  ];
}

export function createHttpAnalyzerPlugin(
  pluginName = '@thymian/plugin-http-analyzer',
): ThymianPlugin<HttpAnalyzerPluginOptions> {
  return {
    name: pluginName,
    version: '0.x',
    options: {
      type: 'object',
      nullable: true,
      properties: {
        storage: {
          type: 'object',
          required: ['type'],
          nullable: true,
          oneOf: [
            {
              type: 'object',
              properties: {
                type: { const: 'memory' },
              },
              required: ['type'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: {
                type: { const: 'sqlite' },
                path: { type: 'string' },
              },
              required: ['type'],
              additionalProperties: false,
            },
          ],
        },
      },
      additionalProperties: false,
    },
    actions: {
      listensOn: ['core.analyze'],
    },
    events: {
      listensOn: ['http-analyzer.transaction'],
    },
    async plugin(emitter, logger, options) {
      let location = ':memory:';

      if (options.storage?.type === 'sqlite') {
        const filePath = options.storage.path;
        location = filePath
          ? isAbsolute(filePath)
            ? filePath
            : join(options.cwd, filePath)
          : join(options.cwd, '.thymian', 'db', `${Date.now().toString()}.db`);
      }

      const initializedRepository = new SqliteHttpTransactionRepository(
        location,
        logger.child(`${pluginName}:HttpTransactionRepository`),
      );
      await initializedRepository.init();

      emitter.onAction('core.close', async (_, ctx) => {
        await initializedRepository.close();
        ctx.reply();
      });

      emitter.on('http-analyzer.transaction', (transaction) => {
        initializedRepository.insertHttpTransaction(transaction);
      });

      emitter.onAction(
        'core.analyze',
        async ({ format, rules = [], rulesConfig = {}, traffic }, ctx) => {
          const thymianFormat = format
            ? ThymianFormat.import(format)
            : new ThymianFormat();

          const repo = new SqliteHttpTransactionRepository(
            ':memory:',
            logger.child(`${pluginName}:HttpTransactionRepository`),
          );
          await repo.init();

          for (const trace of traffic.traces ?? []) {
            repo.insertHttpTrace(trace);
          }

          for (const transaction of traffic.transactions ?? []) {
            repo.insertHttpTransaction(transaction);
          }

          const ruleResults = await runRules(
            logger,
            rules,
            thymianFormat,
            rulesConfig,
            createAnalyzerAdapter(logger, thymianFormat, repo),
          );

          await repo.close();

          ctx.reply(
            createRuns(
              pluginName,
              thymianFormat,
              ruleResults,
              traffic.transactions ?? [],
              rules,
              format?.attributes.hash,
            ),
          );
        },
      );

      emitter.onAction(
        'http-analyzer.lint-analytics-batch',
        async ({ format, rules = [], rulesConfig = {} }, ctx) => {
          const thymianFormat = format
            ? ThymianFormat.import(format)
            : new ThymianFormat();

          const ruleResults = await runRules(
            logger,
            rules,
            thymianFormat,
            rulesConfig,
            createAnalyzerAdapter(logger, thymianFormat, initializedRepository),
          );
          const violations = runRulesResultToViolations(ruleResults, rules);

          const runs = createRuns(
            pluginName,
            thymianFormat,
            ruleResults,
            [],
            rules,
            format?.attributes.hash,
          );

          ctx.reply({
            runs,
            violations,
            // A run in which a rule broke is never valid (ADR-0034).
            valid: violations.length === 0 && runsCompletedJudging(runs),
          });
        },
      );

      emitter.onAction(
        'http-analyzer.lint-analytics',
        async (
          { format, traces, transactions, rules = [], rulesConfig = {} },
          ctx,
        ) => {
          const repo = new SqliteHttpTransactionRepository(
            ':memory:',
            logger.child(`${pluginName}:HttpTransactionRepository`),
          );
          await repo.init();

          for (const trace of traces ?? []) {
            repo.insertHttpTrace(trace);
          }

          for (const transaction of transactions ?? []) {
            repo.insertHttpTransaction(transaction);
          }

          const thymianFormat = format
            ? ThymianFormat.import(format)
            : new ThymianFormat();

          const ruleResults = await runRules(
            logger,
            rules,
            thymianFormat,
            rulesConfig,
            createAnalyzerAdapter(logger, thymianFormat, repo),
          );
          const violations = runRulesResultToViolations(ruleResults, rules);

          await repo.close();

          const runs = createRuns(
            pluginName,
            thymianFormat,
            ruleResults,
            transactions ?? [],
            rules,
            format?.attributes.hash,
          );

          ctx.reply({
            runs,
            violations,
            // A run in which a rule broke is never valid (ADR-0034).
            valid: violations.length === 0 && runsCompletedJudging(runs),
          });
        },
      );
    },
  };
}

export const httpAnalyzerPlugin = createHttpAnalyzerPlugin();

export default httpAnalyzerPlugin;
