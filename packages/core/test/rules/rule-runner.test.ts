import { describe, expect, it } from 'vitest';

import type {
  PartialBy,
  Rule,
  RuleFnResult,
  RuleRunnerAdapter,
  ThymianHttpRequest,
  ThymianHttpResponse,
} from '../../src/index.js';
import {
  ERRORED_EXECUTION_NAME,
  errorOfExecution,
  executionsFromRunRulesResult,
  locateOnGroup,
  NoopLogger,
  runRules,
  ThymianBaseError,
  ThymianFormat,
} from '../../src/index.js';
import { resolveViolationLocation } from '../../src/rules/rule-runner.js';

const minimalRequest: PartialBy<ThymianHttpRequest, 'label' | 'sourceName'> = {
  type: 'http-request',
  host: 'localhost',
  port: 80,
  protocol: 'http',
  path: '/test',
  method: 'get',
  headers: {},
  queryParameters: {},
  cookies: {},
  pathParameters: {},
  mediaType: '',
};

const minimalResponse: PartialBy<ThymianHttpResponse, 'label' | 'sourceName'> =
  {
    type: 'http-response',
    headers: {},
    mediaType: '',
    statusCode: 200,
  };

class TestRuleContext {
  constructor(private readonly diagnostics?: { detail: string }) {}

  getRuleExecutionDiagnostics(): { detail: string } | undefined {
    return this.diagnostics;
  }
}

type StubContextRuleFn = ReturnType<
  RuleRunnerAdapter<TestRuleContext, { detail: string }>['getRuleFn']
>;

// The rules under test never read their context, so the runner is driven with
// TestRuleContext, a stub that is deliberately not a TestContext or LintContext.
function withStubContext(
  ruleFn: Rule['testRule'] | Rule['lintRule'],
): StubContextRuleFn {
  return ruleFn as unknown as StubContextRuleFn;
}

describe('runRules', () => {
  it('should collect diagnostics by rule name', async () => {
    const diagnosticsByRuleName = {
      'rule-with-diagnostics': { detail: 'captured diagnostics' },
    };

    const rules: Rule[] = [
      {
        meta: {
          name: 'rule-with-diagnostics',
          type: ['test'],
          options: {
            type: 'object',
            properties: {},
            required: [],
            additionalProperties: false,
          },
          severity: 'warn',
        },
        testRule: () => [],
      },
      {
        meta: {
          name: 'rule-without-diagnostics',
          type: ['test'],
          options: {
            type: 'object',
            properties: {},
            required: [],
            additionalProperties: false,
          },
          severity: 'hint',
        },
        testRule: () => [],
      },
    ];

    const result = await runRules<TestRuleContext, { detail: string }>(
      new NoopLogger(),
      rules,
      new ThymianFormat(),
      {},
      {
        errorName: 'TestRuleRunnerError',
        mode: 'test',
        getRuleFn: (rule) => withStubContext(rule.testRule),
        createContext: (rule) =>
          new TestRuleContext(
            diagnosticsByRuleName[
              rule.meta.name as keyof typeof diagnosticsByRuleName
            ],
          ),
      },
    );

    expect(result['rule-with-diagnostics']?.diagnostics).toEqual({
      detail: 'captured diagnostics',
    });
    expect(result['rule-without-diagnostics']?.diagnostics).toBeUndefined();
  });

  it('does not run a rule in a mode its meta.type excludes, even if the mode function is present', async () => {
    // A profile (or user config) narrowed this rule's type to `test`, but the
    // now-unused `lintRule` function is still on the object. Dispatch must key
    // on meta.type, not function presence, so the static runner skips it.
    const narrowedRule: Rule = {
      meta: {
        name: 'narrowed-to-test',
        type: ['test'],
        options: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false,
        },
        severity: 'error',
      },
      lintRule: () => [],
      testRule: () => [],
    };

    const staticResult = await runRules<TestRuleContext>(
      new NoopLogger(),
      [narrowedRule],
      new ThymianFormat(),
      {},
      {
        errorName: 'TestRuleRunnerError',
        mode: 'static',
        getRuleFn: (rule) => withStubContext(rule.lintRule),
        createContext: () => new TestRuleContext(),
      },
    );

    expect(staticResult['narrowed-to-test']).toBeUndefined();

    const testResult = await runRules<TestRuleContext>(
      new NoopLogger(),
      [narrowedRule],
      new ThymianFormat(),
      {},
      {
        errorName: 'TestRuleRunnerError',
        mode: 'test',
        getRuleFn: (rule) => withStubContext(rule.testRule),
        createContext: () => new TestRuleContext(),
      },
    );

    expect(testResult['narrowed-to-test']).toBeDefined();
  });

  describe('a group location a rule returns', () => {
    const member = { elementType: 'edge' as const, elementId: 'get-users' };

    function ruleReturning(location: unknown): Rule {
      return {
        meta: {
          name: 'grouped-rule',
          type: ['test'],
          options: {
            type: 'object',
            properties: {},
            required: [],
            additionalProperties: false,
          },
          severity: 'error',
        },
        testRule: () => [
          {
            location: location as RuleFnResult['location'],
            violation: {},
            findings: [],
          },
        ],
      };
    }

    function run(rule: Rule, options?: { failFast?: boolean }) {
      return runRules<TestRuleContext>(
        new NoopLogger(),
        [rule],
        new ThymianFormat(),
        {},
        {
          errorName: 'TestRuleRunnerError',
          mode: 'test',
          getRuleFn: (rule) => withStubContext(rule.testRule),
          createContext: () => new TestRuleContext(),
        },
        options,
      );
    }

    function groupFromContext() {
      const [result] = locateOnGroup(
        [{ location: '/users', findings: [] }],
        '/users',
        [member],
      );

      if (typeof result?.location !== 'object') {
        throw new Error('locateOnGroup returned no group location');
      }

      return result.location;
    }

    it('keeps one a validation context made', async () => {
      const group = groupFromContext();

      const result = await run(ruleReturning(group));

      expect(result['grouped-rule']?.ruleFnResult[0]?.location).toBe(group);
    });

    it('reports the rule errored for one the rule made itself', async () => {
      const forged = { elementType: 'group', key: '/users', members: [member] };

      const result = await run(ruleReturning(forged));

      expect(result['grouped-rule']?.ruleFnResult).toEqual([
        {
          location: ERRORED_EXECUTION_NAME,
          findings: [],
          error: expect.objectContaining({
            name: 'InvalidRuleViolationLocationError',
          }),
        },
      ]);
    });

    it('reports the rule errored for a copy of one a validation context made', async () => {
      const group = groupFromContext();

      const result = await run(ruleReturning({ ...group }));

      expect(result['grouped-rule']?.ruleFnResult).toEqual([
        {
          location: ERRORED_EXECUTION_NAME,
          findings: [],
          error: expect.objectContaining({
            name: 'InvalidRuleViolationLocationError',
          }),
        },
      ]);
    });

    it('rejects one the rule made itself when failing fast', async () => {
      const forged = { elementType: 'group', key: '/users', members: [member] };

      const running = run(ruleReturning(forged), { failFast: true });

      await expect(running).rejects.toMatchObject({
        name: 'TestRuleRunnerError',
        cause: { name: 'InvalidRuleViolationLocationError' },
      });
    });
  });
});

describe('runRules with a rule that breaks', () => {
  function lintRule(name: string, ruleFn: Rule['lintRule']): Rule {
    return {
      meta: {
        name,
        type: ['static'],
        options: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false,
        },
        severity: 'error',
      },
      lintRule: ruleFn,
    };
  }

  const working = lintRule('working', () => [
    { location: 'somewhere', violation: { message: 'found' }, findings: [] },
  ]);
  const broken = lintRule('broken', () => {
    throw new TypeError('cannot read properties of undefined');
  });
  const alsoWorking = lintRule('also-working', () => [
    { location: 'elsewhere', findings: [] },
  ]);

  function run(
    rules: Rule[],
    options?: { failFast?: boolean },
    createContext: () => TestRuleContext = () => new TestRuleContext(),
  ) {
    return runRules<TestRuleContext>(
      new NoopLogger(),
      rules,
      new ThymianFormat(),
      {},
      {
        errorName: 'StaticLinterError',
        mode: 'static',
        getRuleFn: (rule) => withStubContext(rule.lintRule),
        createContext,
      },
      options,
    );
  }

  async function executionsOf(
    rules: Rule[],
    createContext?: () => TestRuleContext,
  ) {
    const format = new ThymianFormat();
    const result = await run(rules, undefined, createContext);
    return executionsFromRunRulesResult(result, rules, format, 'lint');
  }

  it('reports the results of every other rule and the broken one errored, outside any transaction', async () => {
    const executions = await executionsOf([working, broken, alsoWorking]);

    expect(executions).toEqual([
      expect.objectContaining({
        ruleId: 'working',
        status: { kind: 'failed', reason: 'found' },
      }),
      {
        kind: 'lint',
        ruleId: 'broken',
        location: { type: 'custom', value: ERRORED_EXECUTION_NAME },
        status: {
          kind: 'errored',
          name: 'TypeError',
          message: 'cannot read properties of undefined',
        },
        findings: [],
      },
      expect.objectContaining({
        ruleId: 'also-working',
        status: { kind: 'passed' },
      }),
    ]);
  });

  it('keeps the error with its stack for the error record, out of the report', async () => {
    const [execution] = await executionsOf([broken]);

    expect(execution).toBeDefined();
    expect(errorOfExecution(execution!)).toMatchObject({
      name: 'TypeError',
      stack: expect.stringContaining('cannot read properties of undefined'),
    });
    expect(JSON.stringify(execution)).not.toContain('stack');
  });

  it('reports a rule whose context cannot be created errored', async () => {
    const executions = await executionsOf([working], () => {
      throw new Error('no context for you');
    });

    expect(executions).toEqual([
      expect.objectContaining({
        ruleId: 'working',
        status: {
          kind: 'errored',
          name: 'Error',
          message: 'no context for you',
        },
      }),
    ]);
  });

  it('reports a thrown non-error errored too', async () => {
    const executions = await executionsOf([
      lintRule('throws-a-string', () => {
        throw 'plain string';
      }),
    ]);

    expect(executions[0]?.status).toEqual({
      kind: 'errored',
      name: 'Error',
      message: 'plain string',
    });
  });

  it('still ends the run on duplicate rule names, before any rule runs', async () => {
    let ran = false;
    const spy = lintRule('working', () => {
      ran = true;
      return [];
    });

    await expect(run([working, spy])).rejects.toMatchObject({
      name: 'DuplicateRuleNamesError',
    });
    expect(ran).toBe(false);
  });

  it('rejects on the first broken rule when failing fast', async () => {
    await expect(
      run([working, broken, alsoWorking], { failFast: true }),
    ).rejects.toMatchObject({
      name: 'StaticLinterError',
      message: expect.stringContaining('Error running rule broken'),
      cause: { name: 'TypeError' },
    });
  });

  it('rejects on an error a context recorded for one transaction when failing fast', async () => {
    const contextRecorded = lintRule('context-recorded', () => [
      {
        location: 'somewhere',
        findings: [],
        error: new RangeError('bad range'),
      },
    ]);

    await expect(
      run([contextRecorded], { failFast: true }),
    ).rejects.toMatchObject({
      name: 'StaticLinterError',
      cause: { name: 'RangeError', message: 'bad range' },
    });
  });
});

describe('resolveViolationLocation', () => {
  it('returns custom location for a string', () => {
    const format = new ThymianFormat();
    const result = resolveViolationLocation('GET /test', format, 'my-rule');
    expect(result).toEqual({
      heading: 'GET /test',
      location: { type: 'custom', value: 'GET /test' },
    });
  });

  it('shows a group by its key, as a custom location, even a copy of one', () => {
    const format = new ThymianFormat();
    const [located] = locateOnGroup(
      [{ location: 'https://localhost/test', findings: [] }],
      'https://localhost/test',
      [{ elementType: 'edge', elementId: 'not-looked-up' }],
    );
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const copy = structuredClone(located!.location);

    const result = resolveViolationLocation(copy, format, 'my-rule');

    expect(result).toEqual({
      heading: 'https://localhost/test',
      location: { type: 'custom', value: 'https://localhost/test' },
    });
  });

  it('returns thymianFormat edge location for an http-transaction edge', () => {
    const format = new ThymianFormat();
    const [, , transactionId] = format.addHttpTransaction(
      minimalRequest,
      minimalResponse,
      'test-source',
    );

    const result = resolveViolationLocation(
      { elementType: 'edge', elementId: transactionId },
      format,
      'my-rule',
    );

    expect(result.location).toMatchObject({
      type: 'thymianFormat',
      elementType: 'edge',
      elementId: transactionId,
    });
    expect(result.heading).toBeTruthy();
  });

  it('returns thymianFormat edge location for a non-http-transaction edge, using edge label as heading', () => {
    const format = new ThymianFormat();
    const [, resId] = format.addHttpTransaction(
      minimalRequest,
      minimalResponse,
      'test-source',
    );
    // Add a second request node so we can create an http-link
    const req2Id = format.addRequest({
      ...minimalRequest,
      path: '/other',
      sourceName: 'test-source',
    });
    const linkId = format.addHttpLink(resId, req2Id, {
      sourceName: 'test-source',
    });

    const result = resolveViolationLocation(
      { elementType: 'edge', elementId: linkId },
      format,
      'my-rule',
    );

    expect(result.location).toMatchObject({
      type: 'thymianFormat',
      elementType: 'edge',
      elementId: linkId,
    });
    expect(result.heading).toBe(format.getEdge(linkId)!.label);
    expect(result.heading).not.toBe(linkId);
  });

  it('throws when the edge does not exist in the format', () => {
    const format = new ThymianFormat();
    expect(() =>
      resolveViolationLocation(
        { elementType: 'edge', elementId: 'nonexistent' },
        format,
        'my-rule',
      ),
    ).toThrow(ThymianBaseError);
  });

  it('does not return file type for a node even when sourceLocation has a path', () => {
    const format = new ThymianFormat();
    const reqId = format.addRequest({
      ...minimalRequest,
      sourceName: 'test-source',
      sourceLocation: {
        path: '/some/spec.yaml',
        position: { line: 5, column: 0, offset: 0 },
      },
    });

    const result = resolveViolationLocation(
      { elementType: 'node', elementId: reqId },
      format,
      'my-rule',
    );

    expect(result.location).toMatchObject({
      type: 'thymianFormat',
      elementType: 'node',
      elementId: reqId,
    });
  });

  it('does not return file type for an http-transaction edge even when sourceLocation has a path', () => {
    const format = new ThymianFormat();
    const [, , transactionId] = format.addHttpTransaction(
      {
        ...minimalRequest,
        sourceLocation: {
          path: '/some/file.yaml',
          position: { line: 1, column: 0, offset: 0 },
        },
      },
      minimalResponse,
      'test-source',
    );

    const result = resolveViolationLocation(
      { elementType: 'edge', elementId: transactionId },
      format,
      'my-rule',
    );

    expect(result.location.type).toBe('thymianFormat');
  });
});
