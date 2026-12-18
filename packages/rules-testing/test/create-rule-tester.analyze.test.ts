import { readFile } from 'node:fs/promises';
import { Socket } from 'node:net';

import {
  type CapturedTransaction,
  type HttpParticipantRole,
  type HttpRequest,
  type HttpResponse,
  httpRule,
  method,
  not,
  requestHeader,
  responseHeader,
  statusCode,
} from '@thymian/core';
import {
  addTransaction,
  createBadRequestResponse,
  createCreatedResponse,
  createGetRequest,
  createHttpResponse,
  createObjectSchema,
  createOkResponse,
  createOptionalParameter,
  createPostRequest,
  createRequiredParameter,
  createStringSchema,
  createThymianFormat,
} from '@thymian/core-testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRuleTester, recorded, type RecordedPair } from '../src/index.js';
import { createdResponsesHaveLocation } from './rules/created-responses-have-location.js';

vi.mock('node:fs/promises', { spy: true });

/** One hop of a trace: the pair, each message sent by the role named. */
function hop(
  { request, response }: RecordedPair,
  requestRole: HttpParticipantRole,
  responseRole: HttpParticipantRole,
): CapturedTransaction {
  return {
    request: { data: request, meta: { role: requestRole } },
    response: { data: response, meta: { role: responseRole } },
  };
}

/** Runs a rule that flags nothing and returns the pairs the analyzer read. */
async function recordedPairsOf(
  format: ReturnType<typeof createThymianFormat>,
): Promise<{ request: HttpRequest; response: HttpResponse }[]> {
  const pairs: { request: HttpRequest; response: HttpResponse }[] = [];
  const readsEverything = httpRule('test/reads-every-recorded-pair')
    .severity('error')
    .type('analytics')
    .rule((ctx) =>
      // No recording has status 0, so this reads every pair.
      ctx.validateCapturedHttpTransactions(not(statusCode(0)), (pair) => {
        pairs.push({
          request: pair.request.data,
          response: pair.response.data,
        });
        return [];
      }),
    )
    .done();

  await createRuleTester(readsEverything).runAnalyze(format);

  return pairs;
}

describe('createRuleTester(rule).runAnalyze(format)', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('lists every transaction in the order it was added, located as in static', async () => {
    const format = createThymianFormat();
    const astronautCreated = addTransaction(
      format,
      createPostRequest({ path: '/astronauts' }),
      createCreatedResponse(),
    );
    const launchesListed = addTransaction(
      format,
      createGetRequest({ path: '/launches' }),
      createOkResponse(),
    );
    const launchCreated = addTransaction(
      format,
      createPostRequest({ path: '/launches' }),
      createCreatedResponse({
        headers: { location: createRequiredParameter() },
      }),
    );
    const ruleTester = createRuleTester(createdResponsesHaveLocation);

    const executions = await ruleTester.runAnalyze(format);

    expect(executions.map(({ location }) => location)).toMatchObject([
      {
        elementType: 'edge',
        elementId: astronautCreated,
        label: expect.stringContaining('/astronauts'),
      },
      {
        elementType: 'edge',
        elementId: launchesListed,
        label: expect.stringContaining('/launches'),
      },
      {
        elementType: 'edge',
        elementId: launchCreated,
        label: expect.stringContaining('/launches'),
      },
    ]);
    expect(executions.map(({ status }) => status)).toEqual(
      (await ruleTester.runLint(format)).map(({ status }) => status),
    );
    expect(executions.every(({ findings }) => Array.isArray(findings))).toBe(
      true,
    );
  });

  it('gives a failed execution the message the rule built and the severity the rule declares, on the transaction', async () => {
    const rule = httpRule('test/builds-its-message')
      .severity('hint')
      .type('analytics')
      .rule((ctx) =>
        ctx.validateCommonHttpTransactions({
          appliesTo: statusCode(201),
          violatedWhen: (_req, res, location) => [
            {
              location,
              violation: { message: `${res.statusCode} without a Location` },
              findings: [],
            },
          ],
        }),
      )
      .done();
    const format = createThymianFormat();
    const astronautCreated = addTransaction(
      format,
      createPostRequest({ path: '/astronauts' }),
      createCreatedResponse(),
    );

    const executions = await createRuleTester(rule).runAnalyze(format);

    expect(executions).toMatchObject([
      {
        location: { elementType: 'edge', elementId: astronautCreated },
        status: 'failed',
        severity: 'hint',
        message: '201 without a Location',
      },
    ]);
    expect(executions).toHaveLength(1);
  });

  it('throws when the rule does not declare analytics', async () => {
    const rule = httpRule('test/static-only')
      .severity('error')
      .type('static')
      .rule(() => [])
      .done();

    await expect(
      createRuleTester(rule).runAnalyze(createThymianFormat()),
    ).rejects.toThrow(
      'runAnalyze runs a rule in "analytics", and rule "test/static-only" does not declare it. It declares: static.',
    );
  });

  it('reads no traffic from disk and sends nothing over the network', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const connected = vi.spyOn(Socket.prototype, 'connect');
    const format = createThymianFormat();
    addTransaction(
      format,
      createPostRequest({ path: '/astronauts' }),
      createCreatedResponse(),
    );

    await createRuleTester(createdResponsesHaveLocation).runAnalyze(format);

    // The one file the analyzer reads is its own table definitions.
    expect(
      vi.mocked(readFile).mock.calls.map(([path]) => String(path)),
    ).toEqual([expect.stringMatching(/init\.sql$/)]);
    expect(fetched).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
  });

  describe('the traffic', () => {
    it('is every transaction recorded once, answered as the format declares', async () => {
      const format = createThymianFormat();
      addTransaction(
        format,
        createGetRequest({
          path: '/launches/{id}',
          pathParameters: {
            id: createRequiredParameter({
              schema: createStringSchema({ examples: ['apollo-11'] }),
            }),
          },
        }),
        createOkResponse({
          mediaType: 'application/json',
          headers: { etag: createOptionalParameter() },
          schema: createObjectSchema({}, { examples: [{ name: 'Apollo 11' }] }),
        }),
      );
      addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse({
          headers: {
            location: createRequiredParameter({
              schema: createStringSchema({ examples: ['/astronauts/7'] }),
            }),
          },
        }),
      );

      const pairs = await recordedPairsOf(format);

      expect(pairs).toMatchObject([
        {
          request: { method: 'GET', path: '/launches/apollo-11' },
          response: {
            statusCode: 200,
            headers: {
              etag: expect.any(String),
              'content-type': 'application/json',
            },
            body: '{"name":"Apollo 11"}',
          },
        },
        {
          request: { method: 'POST', path: '/astronauts' },
          response: {
            statusCode: 201,
            headers: { location: '/astronauts/7' },
          },
        },
      ]);
      expect(pairs).toHaveLength(2);
    });

    it('leaves a default transaction unrecorded, since it declares no status to answer with', async () => {
      const format = createThymianFormat();
      const request = createGetRequest({ path: '/launches' });
      addTransaction(format, request, createOkResponse());
      addTransaction(
        format,
        request,
        createHttpResponse({ statusCode: 'default' }),
      );

      const pairs = await recordedPairsOf(format);

      expect(pairs).toMatchObject([{ response: { statusCode: 200 } }]);
      expect(pairs).toHaveLength(1);
    });

    it('records a request that matches its transaction when the format declares a request body', async () => {
      const format = createThymianFormat();
      const astronautCreated = addTransaction(
        format,
        createPostRequest({
          path: '/astronauts',
          mediaType: 'application/json',
          body: createObjectSchema({}, { examples: [{ name: 'Sally Ride' }] }),
        }),
        createCreatedResponse(),
      );

      const [pair] = await recordedPairsOf(format);
      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format);

      expect(pair?.request).toMatchObject({
        headers: { 'content-type': 'application/json' },
        body: '{"name":"Sally Ride"}',
      });
      expect(executions).toMatchObject([
        { location: { elementId: astronautCreated }, status: 'failed' },
      ]);
      expect(executions).toHaveLength(1);
    });

    it('is seen by a rule that speaks about one participant', async () => {
      const rule = httpRule('test/speaks-about-servers')
        .severity('error')
        .type('analytics')
        .appliesTo('server')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: statusCode(201),
            violatedWhen: not(responseHeader('location')),
          }),
        )
        .done();
      const format = createThymianFormat();
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );

      expect(await createRuleTester(rule).runAnalyze(format)).toMatchObject([
        { location: { elementId: astronautCreated }, status: 'failed' },
      ]);
    });

    it('leaves transactions the format cannot tell apart in a recording without one: the execution keeps its label', async () => {
      const format = createThymianFormat();
      const createAstronaut = createPostRequest({ path: '/astronauts' });
      const createdBare = addTransaction(
        format,
        createAstronaut,
        createCreatedResponse(),
      );
      const createdWithLocation = addTransaction(
        format,
        createAstronaut,
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format);

      expect(executions).toMatchObject([
        { location: { elementId: createdBare }, status: 'notApplicable' },
        {
          location: { elementId: createdWithLocation },
          status: 'notApplicable',
        },
        { location: expect.stringContaining('/astronauts'), status: 'failed' },
      ]);
      expect(executions).toHaveLength(3);
    });

    it('keeps the order of the format for a transaction that has no recording of its own', async () => {
      const format = createThymianFormat();
      const createAstronaut = createPostRequest({ path: '/astronauts' });
      const createdBare = addTransaction(
        format,
        createAstronaut,
        createCreatedResponse(),
      );
      const createdWithLocation = addTransaction(
        format,
        createAstronaut,
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format);

      expect(
        executions
          .filter(({ location }) => typeof location !== 'string')
          .map(({ location }) => location),
      ).toMatchObject([
        { elementId: createdBare },
        { elementId: createdWithLocation },
        { elementId: launchesListed },
      ]);
    });

    it('cannot be recorded for a request that cannot be built, and says which', async () => {
      const format = createThymianFormat();
      addTransaction(
        format,
        createGetRequest({
          path: '/launches/{id}',
          pathParameters: { id: createRequiredParameter() },
        }),
        createOkResponse(),
      );

      await expect(
        createRuleTester(createdResponsesHaveLocation).runAnalyze(format),
      ).rejects.toThrow(
        /^Cannot record ".*\/launches\/\{id\}.*": Missing value for path parameter "id"\./,
      );
    });
  });

  describe('recorded(format, transactionId)', () => {
    it('cannot record a default transaction without a status, and says which', () => {
      const format = createThymianFormat();
      const fallback = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createHttpResponse({ statusCode: 'default' }),
      );

      expect(() => recorded(format, fallback)).toThrow(
        /^Cannot record ".*": its response is the default one, which declares no status code\./,
      );
    });

    it('records a default transaction answered with the status the overrides name', () => {
      const format = createThymianFormat();
      const fallback = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createHttpResponse({ statusCode: 'default' }),
      );

      expect(
        recorded(format, fallback, { response: { statusCode: 503 } }),
      ).toMatchObject({ response: { statusCode: 503 } });
    });
  });

  describe('handed-in traffic', () => {
    it('judges each recording of a transaction on its own: recorded conforming and not, it is passed and failed', async () => {
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const launchCreated = addTransaction(
        format,
        createPostRequest({ path: '/launches' }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format, {
        traffic: [
          recorded(format, launchCreated),
          recorded(format, launchCreated, { response: { headers: {} } }),
        ],
      });

      expect(executions).toMatchObject([
        {
          location: { elementType: 'edge', elementId: launchCreated },
          status: 'passed',
        },
        {
          location: { elementType: 'edge', elementId: launchCreated },
          status: 'failed',
          severity: 'warn',
          message:
            'A 201 Created response must name the new resource in a Location header',
        },
        { location: { elementId: launchesListed }, status: 'notApplicable' },
      ]);
      expect(executions).toHaveLength(3);
    });

    it('lists the recordings in traffic order, then the transactions never recorded, then other locations', async () => {
      const rule = httpRule('test/flags-bare-201-twice')
        .severity('error')
        .type('analytics')
        .rule(async (ctx) => [
          ...ctx.validateCommonHttpTransactions({
            appliesTo: statusCode(201),
            violatedWhen: not(responseHeader('location')),
          }),
          ...(await ctx.validateCapturedHttpTransactions(
            statusCode(201),
            (_pair, label) => [
              { location: label, violation: {}, findings: [] },
            ],
          )),
          { location: 'elsewhere', violation: {}, findings: [] },
        ])
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );
      const launchCreated = addTransaction(
        format,
        createPostRequest({ path: '/launches' }),
        createCreatedResponse(),
      );
      const astronautsListed = addTransaction(
        format,
        createGetRequest({ path: '/astronauts' }),
        createOkResponse(),
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          recorded(format, launchCreated),
          recorded(format, astronautsListed),
          recorded(format, astronautCreated),
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchCreated }, status: 'failed' },
        { location: expect.stringContaining('/launches'), status: 'failed' },
        { location: { elementId: astronautsListed }, status: 'notApplicable' },
        { location: { elementId: astronautCreated }, status: 'failed' },
        { location: expect.stringContaining('/astronauts'), status: 'failed' },
        { location: { elementId: launchesListed }, status: 'notApplicable' },
        { location: 'elsewhere', status: 'failed' },
      ]);
      expect(executions).toHaveLength(7);
    });

    it('keeps the string location of a recording that matches no transaction', async () => {
      const format = createThymianFormat();
      const launchCreated = addTransaction(
        format,
        createPostRequest({ path: '/launches' }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format, {
        traffic: [
          recorded(format, launchCreated),
          recorded(format, launchCreated, {
            request: { path: '/probes' },
            response: { headers: {} },
          }),
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchCreated }, status: 'passed' },
        { location: expect.stringContaining('/probes'), status: 'failed' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it('judges a recording on its own when one that matches no transaction shares its label', async () => {
      const rule = httpRule('test/flags-bare-201-by-label')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCapturedHttpTransactions(
            statusCode(201),
            (pair, label) =>
              pair.response.data.headers['location'] === undefined
                ? [{ location: label, violation: {}, findings: [] }]
                : [],
          ),
        )
        .done();
      const format = createThymianFormat();
      const launchCreated = addTransaction(
        format,
        createPostRequest({
          path: '/launches',
          mediaType: 'application/json',
          body: createObjectSchema({}, { examples: [{ name: 'Apollo 11' }] }),
        }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );

      // The label does not name the request's media type, so a recording sent
      // as text/plain matches nothing and shares the label of the one that
      // matches.
      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          recorded(format, launchCreated),
          recorded(format, launchCreated, {
            request: { headers: { 'content-type': 'text/plain' } },
            response: { headers: {} },
          }),
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchCreated }, status: 'passed' },
        { location: expect.stringContaining('/launches'), status: 'failed' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it('hands request overrides to the rule, so a rule about a request header is testable', async () => {
      const rule = httpRule('test/requests-are-authorized')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: statusCode(200),
            violatedWhen: not(requestHeader('authorization')),
          }),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          recorded(format, launchesListed, {
            request: { headers: { authorization: 'Bearer apollo' } },
          }),
          recorded(format, launchesListed),
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchesListed }, status: 'passed' },
        { location: { elementId: launchesListed }, status: 'failed' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it("asks the applicability of each recording: one that left the rule's scope is notApplicable", async () => {
      const rule = httpRule('test/speaks-about-tagged-responses')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: responseHeader('etag'),
            violatedWhen: not(responseHeader('cache-control')),
          }),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse({
          headers: {
            etag: createOptionalParameter(),
            'cache-control': createOptionalParameter(),
          },
        }),
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          recorded(format, launchesListed, { response: { headers: {} } }),
          recorded(format, launchesListed),
          recorded(format, launchesListed, {
            response: { headers: { etag: '"apollo"' } },
          }),
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchesListed }, status: 'notApplicable' },
        { location: { elementId: launchesListed }, status: 'passed' },
        { location: { elementId: launchesListed }, status: 'failed' },
      ]);
      expect(executions).toHaveLength(3);
    });

    it('gives every recording of a transaction what a rule that compares recordings said about the transaction', async () => {
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const rule = httpRule('test/nothing-is-recorded-twice')
        .severity('error')
        .type('analytics')
        .rule((ctx) => {
          const traces = ctx.validateCapturedHttpTraces((trace) => [
            { location: String(trace.length), findings: [] },
          ]);

          return traces.length > 1
            ? [
                {
                  location: { elementType: 'edge', elementId: launchesListed },
                  violation: { message: 'recorded more than once' },
                  findings: [],
                },
              ]
            : [];
        })
        .done();

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          recorded(format, launchesListed),
          recorded(format, launchesListed),
        ],
      });

      expect(
        executions.filter(({ location }) => typeof location !== 'string'),
      ).toMatchObject([
        {
          location: { elementId: launchesListed },
          status: 'failed',
          message: 'recorded more than once',
        },
        {
          location: { elementId: launchesListed },
          status: 'failed',
          message: 'recorded more than once',
        },
      ]);
    });

    it('is what the format alone records when it holds every conforming pair in the order of the format', async () => {
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );
      const ruleTester = createRuleTester(createdResponsesHaveLocation);

      expect(
        await ruleTester.runAnalyze(format, {
          traffic: [
            recorded(format, launchesListed),
            recorded(format, astronautCreated),
          ],
        }),
      ).toEqual(await ruleTester.runAnalyze(format));
      expect(await ruleTester.runAnalyze(format, {})).toEqual(
        await ruleTester.runAnalyze(format),
      );
    });

    it('leaves every transaction notApplicable when nothing was recorded', async () => {
      const format = createThymianFormat();
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );

      expect(
        await createRuleTester(createdResponsesHaveLocation).runAnalyze(
          format,
          {
            traffic: [],
          },
        ),
      ).toMatchObject([
        { location: { elementId: astronautCreated }, status: 'notApplicable' },
      ]);
    });

    it('lists every transaction notApplicable, with no rule-level entry, when the traffic matches nothing the rule applies to', async () => {
      const rule = httpRule('test/speaks-about-deletions')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: method('delete'),
            violatedWhen: () => [],
          }),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          recorded(format, launchesListed),
          recorded(format, astronautCreated),
        ],
      });

      expect(executions).toEqual([
        expect.objectContaining({
          location: expect.objectContaining({ elementId: launchesListed }),
          status: 'notApplicable',
        }),
        expect.objectContaining({
          location: expect.objectContaining({ elementId: astronautCreated }),
          status: 'notApplicable',
        }),
      ]);
    });

    it('takes pairs written by hand, which need not come from the format', async () => {
      const format = createThymianFormat();
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );
      const { request } = recorded(format, astronautCreated);

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format, {
        traffic: [
          {
            request,
            response: {
              statusCode: 201,
              headers: {
                'content-type': 'application/json',
                location: '/astronauts/7',
              },
              trailers: {},
              duration: 12,
            },
          },
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: astronautCreated }, status: 'passed' },
      ]);
      expect(executions).toHaveLength(1);
    });
  });

  describe('recorded(format, transactionId)', () => {
    it('is the pair the format alone records for the transaction', async () => {
      const format = createThymianFormat();
      const astronautCreated = addTransaction(
        format,
        createPostRequest({
          path: '/astronauts',
          mediaType: 'application/json',
          body: createObjectSchema({}, { examples: [{ name: 'Sally Ride' }] }),
        }),
        createCreatedResponse({
          headers: {
            location: createRequiredParameter({
              schema: createStringSchema({ examples: ['/astronauts/7'] }),
            }),
          },
        }),
      );

      const pair = recorded(format, astronautCreated);

      expect(await recordedPairsOf(format)).toMatchObject([
        {
          request: { headers: pair.request.headers, body: pair.request.body },
          response: { headers: pair.response.headers },
        },
      ]);
      expect(pair).toMatchObject({
        request: {
          method: 'POST',
          path: '/astronauts',
          headers: { 'content-type': 'application/json' },
          body: '{"name":"Sally Ride"}',
        },
        response: { statusCode: 201, headers: { location: '/astronauts/7' } },
      });
    });

    it('replaces the fields of the request and of the response that are overridden, and keeps the others', () => {
      const format = createThymianFormat();
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse({
          mediaType: '',
          headers: { location: createRequiredParameter() },
        }),
      );

      const pair = recorded(format, astronautCreated, {
        request: { headers: { authorization: 'Bearer apollo' } },
        response: { statusCode: 202 },
      });

      expect(pair).toMatchObject({
        request: {
          method: 'POST',
          path: '/astronauts',
          headers: { authorization: 'Bearer apollo' },
        },
        response: {
          statusCode: 202,
          headers: { location: expect.any(String) },
        },
      });
    });

    it('keeps naming the declared media type when headers are overridden, unless they name one', () => {
      const format = createThymianFormat();
      const astronautCreated = addTransaction(
        format,
        createPostRequest({
          path: '/astronauts',
          mediaType: 'application/json',
          body: createObjectSchema({}, { examples: [{ name: 'Sally Ride' }] }),
        }),
        createCreatedResponse({
          mediaType: 'application/json',
          headers: { location: createRequiredParameter() },
        }),
      );

      expect(
        recorded(format, astronautCreated, {
          request: { headers: { authorization: 'Bearer apollo' } },
          response: { headers: {} },
        }),
      ).toMatchObject({
        request: {
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer apollo',
          },
        },
        response: { headers: { 'content-type': 'application/json' } },
      });
      expect(
        recorded(format, astronautCreated, {
          response: { headers: { 'Content-Type': 'text/html' } },
        }).response.headers,
      ).toEqual({ 'Content-Type': 'text/html' });
    });

    it('throws for an id the format has no transaction with', () => {
      expect(() => recorded(createThymianFormat(), 'no-such-id')).toThrow(
        'Cannot record "no-such-id": the format has no transaction with that id.',
      );
    });

    it('throws for a request that cannot be built, and says which', () => {
      const format = createThymianFormat();
      const launchFound = addTransaction(
        format,
        createGetRequest({
          path: '/launches/{id}',
          pathParameters: { id: createRequiredParameter() },
        }),
        createOkResponse(),
      );

      expect(() => recorded(format, launchFound)).toThrow(
        /^Cannot record ".*\/launches\/\{id\}.*": Missing value for path parameter "id"\./,
      );
    });
  });

  describe('passed and notApplicable', () => {
    it('come from the applicability a rule states to validateHttpTransactions, which is an expression in analytics', async () => {
      const rule = httpRule('test/uncommon-form')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateHttpTransactions({
            appliesTo: statusCode(201),
            violatedWhen: not(responseHeader('location')),
          }),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const launchCreated = addTransaction(
        format,
        createPostRequest({ path: '/launches' }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );
      const createAstronaut = createPostRequest({ path: '/astronauts' });
      const astronautCreated = addTransaction(
        format,
        createAstronaut,
        createCreatedResponse(),
      );
      const astronautRejected = addTransaction(
        format,
        createAstronaut,
        createBadRequestResponse(),
      );

      const executions = await createRuleTester(rule).runAnalyze(format);

      expect(executions).toMatchObject([
        { location: { elementId: launchesListed }, status: 'notApplicable' },
        { location: { elementId: launchCreated }, status: 'passed' },
        { location: { elementId: astronautCreated }, status: 'failed' },
        { location: { elementId: astronautRejected }, status: 'notApplicable' },
      ]);
      expect(executions).toHaveLength(4);
    });

    it('are asked of the recorded pair: an optional header the format declares is in the recording', async () => {
      const rule = httpRule('test/speaks-about-tagged-responses')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCommonHttpTransactions({
            appliesTo: responseHeader('etag'),
            violatedWhen: () => [],
          }),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse({ headers: { etag: createOptionalParameter() } }),
      );
      const astronautsListed = addTransaction(
        format,
        createGetRequest({ path: '/astronauts' }),
        createOkResponse(),
      );

      expect(await createRuleTester(rule).runAnalyze(format)).toMatchObject([
        { location: { elementId: launchesListed }, status: 'passed' },
        { location: { elementId: astronautsListed }, status: 'notApplicable' },
      ]);
    });

    it('are passed for every unflagged transaction when the rule reads whole traces, which state no applicability', async () => {
      const rule = httpRule('test/reads-traces')
        .severity('error')
        .type('analytics')
        .rule((ctx) => ctx.validateCapturedHttpTraces(() => []))
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );

      expect(await createRuleTester(rule).runAnalyze(format)).toMatchObject([
        { location: { elementId: launchesListed }, status: 'passed' },
        { location: { elementId: astronautCreated }, status: 'passed' },
      ]);
    });
  });

  describe('traces handed in', () => {
    it("lists a trace of several hops in the place of its first hop's transaction, also when a later hop matches another", async () => {
      const rule = httpRule('test/flags-the-trace')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCapturedHttpTraces((trace, label) =>
            trace.length === 2
              ? [{ location: label, violation: {}, findings: [] }]
              : [],
          ),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          [
            hop(recorded(format, launchesListed), 'user-agent', 'proxy'),
            hop(recorded(format, astronautCreated), 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: expect.stringContaining(' -> '), status: 'failed' },
        { location: { elementId: astronautCreated }, status: 'notApplicable' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it("lists an execution on a hop's label in the place of the first hop's transaction, keeping the label", async () => {
      const rule = httpRule('test/flags-the-hop')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCapturedHttpTransactions(
            statusCode(201),
            (_pair, label) => [
              { location: label, violation: {}, findings: [] },
            ],
          ),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          [
            hop(recorded(format, launchesListed), 'user-agent', 'proxy'),
            hop(recorded(format, astronautCreated), 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        {
          location: expect.stringMatching(/^POST .*\/astronauts/),
          status: 'failed',
        },
        { location: { elementId: astronautCreated }, status: 'notApplicable' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it('gives a trace whose first hop matches no transaction no entry of its own', async () => {
      const rule = httpRule('test/flags-the-trace')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCapturedHttpTraces((_trace, label) => [
            { location: label, violation: {}, findings: [] },
          ]),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const { request, response } = recorded(format, launchesListed);

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          [
            hop(
              { request: { ...request, path: '/nowhere' }, response },
              'user-agent',
              'proxy',
            ),
            hop({ request, response }, 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchesListed }, status: 'notApplicable' },
        { location: expect.stringContaining('/nowhere'), status: 'failed' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it("keeps a pair's place when a hop of a trace that matches nothing shares the pair's label", async () => {
      const rule = httpRule('test/flags-the-hop')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCapturedHttpTransactions(
            statusCode(201),
            (_pair, label) => [
              { location: label, violation: {}, findings: [] },
            ],
          ),
        )
        .done();
      const format = createThymianFormat();
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );
      const created = recorded(format, astronautCreated);

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          created,
          [
            hop(
              { ...created, request: { ...created.request, path: '/nowhere' } },
              'user-agent',
              'proxy',
            ),
            hop(created, 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: expect.stringContaining('/astronauts'), status: 'failed' },
        { location: expect.stringContaining('/nowhere'), status: 'failed' },
        { location: expect.stringContaining('/astronauts'), status: 'failed' },
      ]);
      expect(executions).toHaveLength(3);
    });

    it('hands the rule the role and the Capture Gaps each message carries, also in a trace of one hop', async () => {
      const rule = httpRule('test/speaks-about-the-proxy')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCapturedHttpTraces((trace, label) =>
            trace.map(({ request, response }) => ({
              location: label,
              violation: {
                message: `${request.meta.role} to ${response.meta.role}, ${response.meta.captureGaps?.map(({ kind }) => kind).join() ?? 'nothing'} missing`,
              },
              findings: [],
            })),
          ),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const proxied = hop(
        recorded(format, launchesListed),
        'proxy',
        'origin server',
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          [
            {
              ...proxied,
              response: {
                ...proxied.response,
                meta: {
                  ...proxied.response.meta,
                  captureGaps: [{ kind: 'headers-not-captured' }],
                },
              },
            },
          ],
        ],
      });

      expect(executions).toMatchObject([
        {
          location: expect.stringContaining('/launches'),
          status: 'failed',
          message: 'proxy to origin server, headers-not-captured missing',
        },
      ]);
      expect(executions).toHaveLength(1);
    });

    it('runs a trace whole when its transaction is also recorded as a pair, to tell the recordings apart', async () => {
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const rule = httpRule('test/flags-proxied-launches')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCapturedHttpTraces((trace) =>
            trace.length === 2
              ? [
                  {
                    location: {
                      elementType: 'edge',
                      elementId: launchesListed,
                    },
                    violation: { message: 'proxied' },
                    findings: [],
                  },
                ]
              : [],
          ),
        )
        .done();
      const pair = recorded(format, launchesListed);

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          pair,
          [
            hop(pair, 'user-agent', 'proxy'),
            hop(pair, 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchesListed }, status: 'passed' },
        {
          location: { elementId: launchesListed },
          status: 'failed',
          message: 'proxied',
        },
      ]);
      expect(executions).toHaveLength(2);
    });

    it('hands a rule that reads transactions only the hops of the role it applies to', async () => {
      const rule = httpRule('test/flags-every-proxy-hop')
        .severity('error')
        .type('analytics')
        .appliesTo('proxy')
        .rule((ctx) =>
          // No recording has status 0, so this flags every hop handed in.
          ctx.validateCapturedHttpTransactions(
            not(statusCode(0)),
            (_pair, label) => [
              { location: label, violation: {}, findings: [] },
            ],
          ),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const pair = recorded(format, launchesListed);

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          pair,
          [
            hop(pair, 'user-agent', 'proxy'),
            hop(pair, 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchesListed }, status: 'notApplicable' },
        { location: expect.stringContaining('/launches'), status: 'failed' },
        { location: expect.stringContaining('/launches'), status: 'failed' },
      ]);
      expect(executions).toHaveLength(3);
    });

    it('places a trace that holds one hop twice by its label, under a rule that compares recordings', async () => {
      const rule = httpRule('test/flags-proxied-among-several')
        .severity('error')
        .type('analytics')
        .rule((ctx) => {
          const flagged = ctx.validateCapturedHttpTraces((trace, label) =>
            trace.length === 2
              ? [{ location: label, violation: {}, findings: [] }]
              : [],
          );
          const recordings = ctx.validateCapturedHttpTraces(() => [
            { location: 'counted', findings: [] },
          ]).length;

          return recordings > 1 ? flagged : [];
        })
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );
      const proxied = hop(recorded(format, launchesListed), 'proxy', 'proxy');

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [[proxied, proxied], recorded(format, astronautCreated)],
      });

      expect(executions).toMatchObject([
        { location: expect.stringContaining(' -> '), status: 'failed' },
        { location: { elementId: astronautCreated }, status: 'passed' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it('throws for a trace without hops, naming the entry, before anything runs', async () => {
      const analyzeRule = vi.fn(() => []);
      const rule = httpRule('test/reads-traces')
        .severity('error')
        .type('analytics')
        .rule((ctx) => ctx.validateCapturedHttpTraces(analyzeRule))
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );

      await expect(
        createRuleTester(rule).runAnalyze(format, {
          traffic: [recorded(format, launchesListed), []],
        }),
      ).rejects.toThrow(
        'Cannot analyze traffic entry 1: a trace needs at least one hop.',
      );
      expect(analyzeRule).not.toHaveBeenCalled();
    });

    it('lists pairs and traces mixed in one list in traffic order', async () => {
      const rule = httpRule('test/reads-traces')
        .severity('error')
        .type('analytics')
        .rule((ctx) => ctx.validateCapturedHttpTraces(() => []))
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse(),
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          recorded(format, astronautCreated),
          [
            hop(recorded(format, launchesListed), 'user-agent', 'proxy'),
            hop(recorded(format, launchesListed), 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: astronautCreated }, status: 'passed' },
        { location: { elementId: launchesListed }, status: 'passed' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it("lists an execution on the transaction a later hop matches in the trace's place, and that transaction notApplicable", async () => {
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format, {
        traffic: [
          [
            hop(recorded(format, launchesListed), 'user-agent', 'proxy'),
            hop(
              recorded(format, astronautCreated, { response: { headers: {} } }),
              'proxy',
              'origin server',
            ),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: astronautCreated }, status: 'failed' },
        { location: { elementId: astronautCreated }, status: 'notApplicable' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it('keeps a recorded pair passed when a later hop of a trace records its transaction badly', async () => {
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format, {
        traffic: [
          recorded(format, astronautCreated),
          [
            hop(recorded(format, launchesListed), 'user-agent', 'proxy'),
            hop(
              recorded(format, astronautCreated, { response: { headers: {} } }),
              'proxy',
              'origin server',
            ),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: astronautCreated }, status: 'passed' },
        { location: { elementId: astronautCreated }, status: 'failed' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it('leaves the recordings of a transaction as judged alone when a trace adds a later hop of it', async () => {
      const format = createThymianFormat();
      const launchCreated = addTransaction(
        format,
        createPostRequest({ path: '/launches' }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const bare = recorded(format, launchCreated, {
        response: { headers: {} },
      });

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format, {
        traffic: [
          recorded(format, launchCreated),
          bare,
          [
            hop(recorded(format, launchesListed), 'user-agent', 'proxy'),
            hop(bare, 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchCreated }, status: 'passed' },
        { location: { elementId: launchCreated }, status: 'failed' },
        { location: { elementId: launchCreated }, status: 'failed' },
      ]);
      expect(executions).toHaveLength(3);
    });

    it('is passed for a conforming trace when the rule applies to a later hop of it', async () => {
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );

      const executions = await createRuleTester(
        createdResponsesHaveLocation,
      ).runAnalyze(format, {
        traffic: [
          [
            hop(recorded(format, launchesListed), 'user-agent', 'proxy'),
            hop(recorded(format, astronautCreated), 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: { elementId: launchesListed }, status: 'passed' },
        { location: { elementId: astronautCreated }, status: 'notApplicable' },
      ]);
      expect(executions).toHaveLength(2);
    });

    it("keeps a pair's failure on its label when a later hop of a trace shares the label", async () => {
      const rule = httpRule('test/flags-bare-201-by-label')
        .severity('error')
        .type('analytics')
        .rule((ctx) =>
          ctx.validateCapturedHttpTransactions(
            statusCode(201),
            (pair, label) =>
              pair.response.data.headers['location'] === undefined
                ? [{ location: label, violation: {}, findings: [] }]
                : [],
          ),
        )
        .done();
      const format = createThymianFormat();
      const launchesListed = addTransaction(
        format,
        createGetRequest({ path: '/launches' }),
        createOkResponse(),
      );
      const astronautCreated = addTransaction(
        format,
        createPostRequest({ path: '/astronauts' }),
        createCreatedResponse({
          headers: { location: createRequiredParameter() },
        }),
      );

      const executions = await createRuleTester(rule).runAnalyze(format, {
        traffic: [
          recorded(format, astronautCreated, { response: { headers: {} } }),
          [
            hop(recorded(format, launchesListed), 'user-agent', 'proxy'),
            hop(recorded(format, astronautCreated), 'proxy', 'origin server'),
          ],
        ],
      });

      expect(executions).toMatchObject([
        { location: expect.stringContaining('/astronauts'), status: 'failed' },
        { location: { elementId: launchesListed }, status: 'passed' },
      ]);
      expect(executions).toHaveLength(2);
    });
  });

  it("lists an execution the rule locates on a recording's label in the place of the transaction recorded", async () => {
    const rule = httpRule('test/flags-the-recording')
      .severity('error')
      .type('analytics')
      .summary('flagged by its label')
      .rule((ctx) =>
        ctx.validateCapturedHttpTransactions(
          statusCode(201),
          (_pair, label) => [{ location: label, violation: {}, findings: [] }],
        ),
      )
      .done();
    const format = createThymianFormat();
    const launchesListed = addTransaction(
      format,
      createGetRequest({ path: '/launches' }),
      createOkResponse(),
    );
    addTransaction(
      format,
      createPostRequest({ path: '/astronauts' }),
      createCreatedResponse(),
    );

    const executions = await createRuleTester(rule).runAnalyze(format);

    expect(executions).toMatchObject([
      { location: { elementId: launchesListed }, status: 'notApplicable' },
      {
        location: expect.stringContaining('/astronauts'),
        status: 'failed',
        message: 'flagged by its label',
      },
    ]);
    expect(executions).toHaveLength(2);
  });

  it('lists an execution a rule reading traces locates on a trace of one pair in the place of the transaction recorded', async () => {
    const rule = httpRule('test/flags-the-trace')
      .severity('error')
      .type('analytics')
      .rule((ctx) =>
        ctx.validateCapturedHttpTraces((trace, label) =>
          trace.length === 1 && trace[0]?.response.data.statusCode === 201
            ? [{ location: label, violation: {}, findings: [] }]
            : [],
        ),
      )
      .done();
    const format = createThymianFormat();
    const launchesListed = addTransaction(
      format,
      createGetRequest({ path: '/launches' }),
      createOkResponse(),
    );
    addTransaction(
      format,
      createPostRequest({ path: '/astronauts' }),
      createCreatedResponse(),
    );

    const executions = await createRuleTester(rule).runAnalyze(format);

    expect(executions).toMatchObject([
      { location: { elementId: launchesListed }, status: 'passed' },
      { location: expect.stringContaining('/astronauts'), status: 'failed' },
    ]);
    expect(executions).toHaveLength(2);
  });

  it('returns an execution the rule locates on any other free string as reported, after the transactions', async () => {
    const rule = httpRule('test/flags-elsewhere')
      .severity('error')
      .type('analytics')
      .rule((ctx) =>
        ctx.validateCapturedHttpTransactions(statusCode(201), () => [
          { location: 'somewhere else', violation: {}, findings: [] },
        ]),
      )
      .done();
    const format = createThymianFormat();
    const launchesListed = addTransaction(
      format,
      createGetRequest({ path: '/launches' }),
      createOkResponse(),
    );
    const astronautCreated = addTransaction(
      format,
      createPostRequest({ path: '/astronauts' }),
      createCreatedResponse(),
    );

    const executions = await createRuleTester(rule).runAnalyze(format);

    expect(executions).toMatchObject([
      { location: { elementId: launchesListed }, status: 'notApplicable' },
      { location: { elementId: astronautCreated }, status: 'passed' },
      { location: 'somewhere else', status: 'failed' },
    ]);
    expect(executions).toHaveLength(3);
  });

  it('lists an execution on a label that recordings of two transactions share after the transactions, which are filled in', async () => {
    const rule = httpRule('test/flags-the-recording')
      .severity('error')
      .type('analytics')
      .rule((ctx) =>
        ctx.validateCapturedHttpTransactions(
          statusCode(201),
          (_pair, label) => [{ location: label, violation: {}, findings: [] }],
        ),
      )
      .done();
    const format = createThymianFormat();
    // The label names the response's media type but not the request's. The
    // bodies are required: a bodiless recording to an optional body matches
    // the first optional one, whatever its Content-Type (ADR-0027).
    const launchCreatedFromJson = addTransaction(
      format,
      createPostRequest({
        path: '/launches',
        mediaType: 'application/json',
        bodyRequired: true,
      }),
      createCreatedResponse(),
    );
    const launchCreatedFromXml = addTransaction(
      format,
      createPostRequest({
        path: '/launches',
        mediaType: 'application/xml',
        bodyRequired: true,
      }),
      createCreatedResponse(),
    );

    const executions = await createRuleTester(rule).runAnalyze(format);

    expect(executions).toMatchObject([
      { location: { elementId: launchCreatedFromJson }, status: 'passed' },
      { location: { elementId: launchCreatedFromXml }, status: 'passed' },
      { location: expect.stringContaining('/launches'), status: 'failed' },
      { location: expect.stringContaining('/launches'), status: 'failed' },
    ]);
    expect(executions).toHaveLength(4);
  });

  it('runs a rule that ships with severity off, with the options it is given', async () => {
    const rule = httpRule('test/created-responses-have-header')
      .severity('off')
      .type('analytics')
      .options<{ header: string }>({
        type: 'object',
        properties: { header: { type: 'string' } },
        required: ['header'],
      })
      .rule((ctx, options) =>
        ctx.validateCommonHttpTransactions({
          appliesTo: statusCode(201),
          violatedWhen: not(responseHeader(options.header)),
        }),
      )
      .done();
    const format = createThymianFormat();
    const launchCreated = addTransaction(
      format,
      createPostRequest({ path: '/launches' }),
      createCreatedResponse({
        headers: { location: createRequiredParameter() },
      }),
    );

    expect(
      await createRuleTester(rule, {
        options: { header: 'location' },
      }).runAnalyze(format),
    ).toMatchObject([
      { location: { elementId: launchCreated }, status: 'passed' },
    ]);
    expect(
      await createRuleTester(rule, { options: { header: 'etag' } }).runAnalyze(
        format,
      ),
    ).toMatchObject([
      {
        location: { elementId: launchCreated },
        status: 'failed',
        severity: 'off',
      },
    ]);
  });
});
