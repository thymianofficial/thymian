import {
  type HttpRequest,
  type HttpResponse,
  type RuleFnResult,
  type RuleViolationLocation,
  ThymianFormat,
} from '@thymian/core';
import { describe, expect, it } from 'vitest';

import requestBodyRule from '../src/rules/request-body-conforms-to-schema.rule.js';
import requestHeadersRule from '../src/rules/request-headers-conform-to-schema.rule.js';
import requestPathParametersRule from '../src/rules/request-path-parameters-conform-to-schema.rule.js';
import requestQueryParametersRule from '../src/rules/request-query-parameters-conform-to-schema.rule.js';
import responseBodyRule from '../src/rules/response-body-conforms-to-schema.rule.js';
import responseHeadersRule from '../src/rules/response-headers-conform-to-schema.rule.js';

// Minimal stand-in for AnalyzeContext — only the surface these guard branches touch.
type MinimalAnalyzeCtx = {
  format: { getThymianHttpTransactionById: (id: string) => unknown };
  validateHttpTransactions: (options: {
    appliesTo: unknown;
    violatedWhen: (
      req: unknown,
      res: unknown,
      location: RuleViolationLocation,
    ) => RuleFnResult[];
  }) => RuleFnResult[];
};

function makeCtx(
  location: RuleViolationLocation,
  txExists = false,
): MinimalAnalyzeCtx {
  return {
    format: {
      // Arrow function with fewer parameters is assignable — the id is not needed here.
      getThymianHttpTransactionById: () => (txExists ? {} : undefined),
    },
    // Invoke the validation function directly with the controlled location.
    // req/res are unused by both guard branches, so empty objects suffice.
    validateHttpTransactions: ({ violatedWhen }) =>
      violatedWhen({}, {}, location),
  };
}

const requestRules = [
  {
    ruleName: 'request-body-conforms-to-schema',
    ruleTitle: 'thymian/request-body-must-conform-to-schema',
    rule: requestBodyRule,
  },
  {
    ruleName: 'request-headers-conform-to-schema',
    ruleTitle: 'thymian/request-headers-must-conform-to-schema',
    rule: requestHeadersRule,
  },
  {
    ruleName: 'request-path-parameters-conform-to-schema',
    ruleTitle: 'thymian/request-path-parameters-must-conform-to-schema',
    rule: requestPathParametersRule,
  },
  {
    ruleName: 'request-query-parameters-conform-to-schema',
    ruleTitle: 'thymian/request-query-parameters-must-conform-to-schema',
    rule: requestQueryParametersRule,
  },
];

const responseRules = [
  {
    ruleName: 'response-body-conforms-to-schema',
    ruleTitle: 'thymian/response-body-must-conforms-to-schema',
    rule: responseBodyRule,
  },
  {
    ruleName: 'response-headers-conform-to-schema',
    ruleTitle: 'thymian/response-headers-must-conform-to-schema',
    rule: responseHeadersRule,
  },
];

const rules = [...requestRules, ...responseRules];

describe.each(rules)('rule-skip guards: $ruleName', ({ ruleTitle, rule }) => {
  // All rules in this table are analytics rules, so analyzeRule is always defined.
  // The runtime check below provides a clear failure message if that ever changes.
  function getAnalyzeRule() {
    const { analyzeRule } = rule;
    if (!analyzeRule) {
      throw new Error(`Expected ${ruleTitle} to have an analyzeRule function`);
    }
    return (ctx: MinimalAnalyzeCtx) => analyzeRule(ctx as never);
  }

  it('emits a rule-skip finding when the location is a string (no matching endpoint in API description)', async () => {
    const ctx = makeCtx('GET /users');

    const results = await getAnalyzeRule()(ctx);

    expect(results).toHaveLength(1);
    expect(results[0].findings).toHaveLength(1);
    expect(results[0].findings[0]).toMatchObject({
      kind: 'rule-skip',
      title: ruleTitle,
      message:
        'No matching endpoint found in corresponding API description document.',
    });
  });

  it('emits a rule-skip finding when no transaction is found for the given ID', async () => {
    const txId = 'tx-abc-1';
    const location: RuleViolationLocation = {
      elementType: 'edge',
      elementId: txId,
    };
    const ctx = makeCtx(location, false);

    const results = await getAnalyzeRule()(ctx);

    expect(results).toHaveLength(1);
    expect(results[0].findings).toHaveLength(1);
    expect(results[0].findings[0]).toMatchObject({
      kind: 'rule-skip',
      title: ruleTitle,
      message: `Can't find transaction with given ID ${txId} in Thymian format.`,
    });
  });
});

// An Undocumented Response reaches a rule as a node location on the matched
// request node (ADR-0027). These cases run the rules against a real format.
describe('undocumented response (node location on the request node)', () => {
  const format = new ThymianFormat();
  const [requestId, , transactionId] = format.addHttpTransaction(
    {
      type: 'http-request',
      host: 'api.example.com',
      port: 443,
      protocol: 'https',
      path: '/v2/clock/{id}',
      method: 'post',
      headers: {
        'x-api-key': { required: true, schema: { type: 'string' } },
      },
      queryParameters: {
        tz: { required: true, schema: { type: 'string' } },
      },
      cookies: {},
      pathParameters: {
        id: { required: true, schema: { type: 'integer' } },
      },
      mediaType: 'application/json',
      body: {
        type: 'object',
        required: ['time'],
        properties: { time: { type: 'string' } },
      },
    },
    {
      type: 'http-response',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
    },
    'test-source',
  );

  // Violates every request rule: no header, no query, a non-integer path
  // parameter and a body without `time`.
  const request: HttpRequest = {
    origin: 'https://api.example.com',
    path: '/v2/clock/abc',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  };
  const response: HttpResponse = {
    statusCode: 418,
    headers: { 'content-type': 'application/json' },
    body: '{}',
    trailers: {},
    duration: 0,
  };

  function run(
    rule: (typeof rules)[number]['rule'],
    location: RuleViolationLocation,
    recorded: HttpResponse = response,
  ) {
    const ctx = {
      format,
      validateHttpTransactions: ({
        violatedWhen,
      }: {
        violatedWhen: (
          req: HttpRequest,
          res: HttpResponse,
          location: RuleViolationLocation,
        ) => RuleFnResult[];
      }) => violatedWhen(request, recorded, location),
    };

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return rule.analyzeRule!(ctx as never) as Promise<RuleFnResult[]>;
  }

  const nodeLocation: RuleViolationLocation = {
    elementType: 'node',
    elementId: requestId,
  };

  it.each(requestRules)(
    '$ruleName reports the same as for a documented response',
    async ({ rule }) => {
      const documented = await run(rule, {
        elementType: 'edge',
        elementId: transactionId,
      });
      const undocumented = await run(rule, nodeLocation);

      expect(documented[0]?.violation).toBeDefined();
      expect(
        undocumented.map(({ violation, findings }) => ({
          violation,
          findings,
        })),
      ).toEqual(
        documented.map(({ violation, findings }) => ({ violation, findings })),
      );
      expect(undocumented[0]?.location).toEqual(nodeLocation);
    },
  );

  it.each(responseRules)(
    '$ruleName skips naming the undocumented response',
    async ({ rule, ruleTitle }) => {
      const results = await run(rule, nodeLocation);

      expect(results).toEqual([
        {
          location: nodeLocation,
          findings: [
            {
              kind: 'rule-skip',
              title: ruleTitle,
              message:
                'Skipped: the response 418 (application/json) is not documented in the API specification.',
            },
          ],
        },
      ]);
    },
  );

  it.each(responseRules)(
    '$ruleName skips naming an undocumented response without a content type',
    async ({ rule, ruleTitle }) => {
      const results = await run(rule, nodeLocation, {
        ...response,
        headers: {},
      });

      expect(results).toEqual([
        {
          location: nodeLocation,
          findings: [
            {
              kind: 'rule-skip',
              title: ruleTitle,
              message:
                'Skipped: the response 418 (none) is not documented in the API specification.',
            },
          ],
        },
      ]);
    },
  );

  it.each(rules)(
    '$ruleName skips when the node location names no request',
    async ({ rule, ruleTitle }) => {
      const results = await run(rule, {
        elementType: 'node',
        elementId: 'missing',
      });

      expect(results[0]?.findings).toEqual([
        {
          kind: 'rule-skip',
          title: ruleTitle,
          message:
            "Can't find request with given ID missing in Thymian format.",
        },
      ]);
    },
  );
});

// An Undocumented Request reaches a rule as a node location on the first
// request node of its method and path (ADR-0027, amended 2026-11-30).
describe('undocumented request (node location on the first request node)', () => {
  const format = new ThymianFormat();
  const [requestId, , transactionId] = format.addHttpTransaction(
    {
      type: 'http-request',
      host: 'api.example.com',
      port: 443,
      protocol: 'https',
      path: '/v2/clock/{id}',
      method: 'post',
      headers: {
        'x-api-key': { required: true, schema: { type: 'string' } },
      },
      queryParameters: {
        tz: { required: true, schema: { type: 'string' } },
      },
      cookies: {},
      pathParameters: {
        id: { required: true, schema: { type: 'integer' } },
      },
      mediaType: 'application/json',
      bodyRequired: true,
      body: { type: 'object', properties: { time: { type: 'string' } } },
    },
    {
      type: 'http-response',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
    },
    'test-source',
  );

  // Violates every parameter rule: no header, no query and a non-integer path
  // parameter; its media type matches no request node.
  const request: HttpRequest = {
    origin: 'https://api.example.com',
    path: '/v2/clock/abc',
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'noon',
  };
  const response: HttpResponse = {
    statusCode: 200,
    headers: { 'content-type': 'application/json' },
    body: '{}',
    trailers: {},
    duration: 0,
  };
  const nodeLocation: RuleViolationLocation = {
    elementType: 'node',
    elementId: requestId,
    label: 'POST /v2/clock/abc (text/plain)',
  };

  function run(
    rule: (typeof rules)[number]['rule'],
    location: RuleViolationLocation,
    recorded: HttpRequest = request,
  ) {
    const ctx = {
      format,
      validateHttpTransactions: ({
        violatedWhen,
      }: {
        violatedWhen: (
          req: HttpRequest,
          res: HttpResponse,
          location: RuleViolationLocation,
        ) => RuleFnResult[];
      }) => violatedWhen(recorded, response, location),
    };

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return rule.analyzeRule!(ctx as never) as Promise<RuleFnResult[]>;
  }

  const parameterRules = requestRules.filter(
    ({ rule }) => rule !== requestBodyRule,
  );

  it.each(parameterRules)(
    '$ruleName validates against the request node',
    async ({ rule }) => {
      const documented = await run(rule, {
        elementType: 'edge',
        elementId: transactionId,
      });
      const undocumented = await run(rule, nodeLocation);

      expect(documented[0]?.violation).toBeDefined();
      expect(
        undocumented.map(({ violation, findings }) => ({
          violation,
          findings,
        })),
      ).toEqual(
        documented.map(({ violation, findings }) => ({ violation, findings })),
      );
      expect(undocumented[0]?.location).toEqual(nodeLocation);
    },
  );

  it.each([
    ...requestRules.filter(({ rule }) => rule === requestBodyRule),
    ...responseRules,
  ])(
    '$ruleName skips naming the undocumented request',
    async ({ rule, ruleTitle }) => {
      expect(await run(rule, nodeLocation)).toEqual([
        {
          location: nodeLocation,
          findings: [
            {
              kind: 'rule-skip',
              title: ruleTitle,
              message:
                'Skipped: the request media type text/plain is not documented for POST /v2/clock/{id}.',
            },
          ],
        },
      ]);
    },
  );

  it.each([
    ...requestRules.filter(({ rule }) => rule === requestBodyRule),
    ...responseRules,
  ])(
    '$ruleName skips naming a request without a Content-Type as (none)',
    async ({ rule }) => {
      for (const headers of [{}, { 'content-type': '  ' }]) {
        const results = await run(rule, nodeLocation, { ...request, headers });

        expect(results[0]?.findings[0]?.message).toBe(
          'Skipped: the request media type (none) is not documented for POST /v2/clock/{id}.',
        );
      }
    },
  );

  it.each([
    ...requestRules.filter(({ rule }) => rule === requestBodyRule),
    ...responseRules,
  ])(
    '$ruleName skips naming the Media Type of a Content-Type with parameters',
    async ({ rule }) => {
      const results = await run(rule, nodeLocation, {
        ...request,
        headers: { 'content-type': 'Text/Plain; charset=utf-8' },
      });

      expect(results[0]?.findings[0]?.message).toBe(
        'Skipped: the request media type text/plain is not documented for POST /v2/clock/{id}.',
      );
    },
  );
});

// A request without a body or Content-Type, sent where the body is required,
// is a missing body, not an Undocumented Request (ADR-0027).
describe('a required request body that was not sent', () => {
  const format = new ThymianFormat();
  const [, , transactionId] = format.addHttpTransaction(
    {
      type: 'http-request',
      host: 'api.example.com',
      port: 443,
      protocol: 'https',
      path: '/v2/clock',
      method: 'post',
      headers: {},
      queryParameters: {},
      cookies: {},
      pathParameters: {},
      mediaType: 'application/json',
      bodyRequired: true,
      body: { type: 'object' },
    },
    {
      type: 'http-response',
      headers: {},
      mediaType: 'application/json',
      statusCode: 200,
    },
    'test-source',
  );

  it('is reported by the request-body rule', async () => {
    const location: RuleViolationLocation = {
      elementType: 'edge',
      elementId: transactionId,
    };
    const request: HttpRequest = {
      origin: 'https://api.example.com',
      path: '/v2/clock',
      method: 'POST',
      headers: {},
    };
    const response: HttpResponse = {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      trailers: {},
      duration: 0,
    };

    expect(format.resolveTransaction(request, response)).toMatchObject({
      kind: 'matched',
      transactionId,
    });

    const results = (await requestBodyRule.analyzeRule?.({
      format,
      validateHttpTransactions: ({
        violatedWhen,
      }: {
        violatedWhen: (
          req: HttpRequest,
          res: HttpResponse,
          location: RuleViolationLocation,
        ) => RuleFnResult[];
      }) => violatedWhen(request, response, location),
    } as never)) as RuleFnResult[];

    expect(results[0]?.violation).toBeDefined();
    expect(results[0]?.findings).toEqual([
      expect.objectContaining({
        title: 'Request body is required but not provided.',
      }),
    ]);
  });
});

// #826: a request body Thymian cannot validate is reported as skipped, not as
// a pass with an informational note.
describe('a request body Thymian cannot validate', () => {
  const format = new ThymianFormat();
  const [, , transactionId] = format.addHttpTransaction(
    {
      type: 'http-request',
      host: 'api.example.com',
      port: 443,
      protocol: 'https',
      path: '/uploads',
      method: 'post',
      headers: {},
      queryParameters: {},
      cookies: {},
      pathParameters: {},
      mediaType: 'multipart/form-data',
      body: { type: 'object', properties: { file: { type: 'string' } } },
    },
    {
      type: 'http-response',
      headers: {},
      mediaType: '',
      statusCode: 201,
    },
    'test-source',
  );

  it('skips, naming the media type and Thymian as the limit', async () => {
    const location: RuleViolationLocation = {
      elementType: 'edge',
      elementId: transactionId,
    };

    const results = (await requestBodyRule.analyzeRule?.({
      format,
      validateHttpTransactions: ({
        violatedWhen,
      }: {
        violatedWhen: (
          req: HttpRequest,
          res: HttpResponse,
          location: RuleViolationLocation,
        ) => RuleFnResult[];
      }) =>
        violatedWhen(
          {
            origin: 'https://api.example.com',
            path: '/uploads',
            method: 'POST',
            headers: { 'content-type': 'multipart/form-data; boundary=b' },
            body: '--b--',
          },
          { statusCode: 201, headers: {}, trailers: {}, duration: 0 },
          location,
        ),
    } as never)) as RuleFnResult[];

    expect(results).toEqual([
      {
        location,
        findings: [
          expect.objectContaining({
            kind: 'rule-skip',
            message:
              'Skipped: Thymian cannot validate multipart/form-data request bodies yet.',
          }),
        ],
      },
    ]);
    expect(results[0]?.violation).toBeUndefined();
  });
});

// #832: a response body Thymian cannot validate is reported as skipped, not as
// a pass with an informational note.
describe('a response body Thymian cannot validate', () => {
  const format = new ThymianFormat();
  const [, , transactionId] = format.addHttpTransaction(
    {
      type: 'http-request',
      host: 'api.example.com',
      port: 443,
      protocol: 'https',
      path: '/page',
      method: 'get',
      headers: {},
      queryParameters: {},
      cookies: {},
      pathParameters: {},
      mediaType: '',
    },
    {
      type: 'http-response',
      headers: {},
      mediaType: 'text/html',
      statusCode: 200,
    },
    'test-source',
  );

  it('skips, naming the media type and Thymian as the limit', async () => {
    const location: RuleViolationLocation = {
      elementType: 'edge',
      elementId: transactionId,
    };

    const results = (await responseBodyRule.analyzeRule?.({
      format,
      validateHttpTransactions: ({
        violatedWhen,
      }: {
        violatedWhen: (
          req: HttpRequest,
          res: HttpResponse,
          location: RuleViolationLocation,
        ) => RuleFnResult[];
      }) =>
        violatedWhen(
          {
            origin: 'https://api.example.com',
            path: '/page',
            method: 'GET',
            headers: {},
          },
          {
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
            body: '<html></html>',
            trailers: {},
            duration: 0,
          },
          location,
        ),
    } as never)) as RuleFnResult[];

    expect(results).toEqual([
      {
        location,
        findings: [
          expect.objectContaining({
            kind: 'rule-skip',
            message:
              'Skipped: Thymian cannot validate text/html response bodies yet.',
          }),
        ],
      },
    ]);
    expect(results[0]?.violation).toBeUndefined();
  });
});
