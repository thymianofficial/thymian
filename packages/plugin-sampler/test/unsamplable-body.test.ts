import {
  filterHttpTransactions,
  generateRequests,
  httpTest,
  isUnbuildableRequestError,
  mapToTestCase,
  NoopLogger,
  runRequests,
  type TestableThymianHttpTransaction,
  ThymianBaseError,
} from '@thymian/core';
import {
  createHttpRequest,
  createHttpResponse,
  createThymianFormatWithTransactions,
} from '@thymian/core-testing';
import { afterEach, describe, expect, it } from 'vitest';

import { createContext } from '../src/cli/create-context.js';
import { type SamplerHarness, startSampler } from './plugin-harness.js';

/**
 * #826: a request body no content-type strategy can generate is a Transaction
 * that cannot be executed as described — never the end of the run (ADR-0024).
 * A `defineSample` hook can supply the body; without one, asking for the
 * request raises `UnsupportedContentTypeError`.
 */
describe('a request body the sampler cannot generate', () => {
  const harnesses: SamplerHarness[] = [];

  async function sampler(): Promise<SamplerHarness> {
    const harness = await startSampler();
    harnesses.push(harness);
    return harness;
  }

  afterEach(async () => {
    await Promise.all(harnesses.splice(0).map((h) => h.dispose()));
  });

  const OBJECT_SCHEMA = {
    type: 'object',
    properties: { name: { type: 'string' } },
  } as never;

  function bodyOf(mediaType: string, bodyRequired = true) {
    return createHttpRequest({
      method: 'POST',
      path: '/uploads',
      mediaType,
      body: OBJECT_SCHEMA,
      bodyRequired,
    });
  }

  function formatWith(mediaType: string, bodyRequired = true) {
    return createThymianFormatWithTransactions([
      [
        bodyOf(mediaType, bodyRequired),
        createHttpResponse({ statusCode: 201 }),
      ],
      [
        createHttpRequest({ method: 'GET', path: '/launches' }),
        createHttpResponse(),
      ],
    ]);
  }

  function uploadOf(format: ReturnType<typeof formatWith>) {
    const upload = format
      .getThymianHttpTransactions()
      .find((t) => t.thymianReq.path === '/uploads');

    if (!upload) {
      throw new Error('fixture has no upload transaction');
    }

    return upload.transactionId;
  }

  const MULTIPART =
    'POST /uploads (multipart/form-data) -> 201 (application/json)';
  const LAUNCHES = 'GET /launches -> 200 (application/json)';

  it.each([
    'multipart/form-data',
    'application/x-www-form-urlencoded',
    'application/octet-stream',
  ])('does not stop the format from loading for %s', async (mediaType) => {
    const harness = await sampler();

    await expect(
      harness.loadFormat(formatWith(mediaType)),
    ).resolves.toBeUndefined();
  });

  it('raises UnsupportedContentTypeError, as a skip and not a run-ending error', async () => {
    const harness = await sampler();
    const format = formatWith('application/x-www-form-urlencoded');

    await harness.loadFormat(format);

    const error = await harness
      .sample(uploadOf(format), format)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ThymianBaseError);
    expect((error as ThymianBaseError).name).toBe(
      'UnsupportedContentTypeError',
    );
    expect((error as ThymianBaseError).message).toBe(
      'Thymian cannot sample a request body of type application/x-www-form-urlencoded yet; supply one with a defineSample hook on this selector.',
    );
    expect((error as ThymianBaseError).options.ref).toBe(
      'https://thymian.dev/references/errors/unsupported-content-type-error/',
    );
    // `error` would close the whole run (ADR-0024).
    expect((error as ThymianBaseError).options.severity).toBe('warn');
    expect(isUnbuildableRequestError(error)).toBe(true);
  });

  it('says a multipart body needs its own boundary', async () => {
    const harness = await sampler();
    const format = formatWith('multipart/form-data');

    await harness.loadFormat(format);

    await expect(harness.sample(uploadOf(format), format)).rejects.toThrow(
      'Thymian cannot sample a request body of type multipart/form-data yet; supply one with a defineSample hook on this selector. A multipart body supplied by a hook needs its own boundary parameter in the Content-Type header.',
    );
  });

  it('skips an optional body as well, rather than sending the request without it', async () => {
    const harness = await sampler();
    const format = formatWith('application/octet-stream', false);

    await harness.loadFormat(format);

    await expect(harness.sample(uploadOf(format), format)).rejects.toThrow(
      /cannot sample a request body of type application\/octet-stream/,
    );
  });

  it('sends the body a defineSample hook supplies, under the declared media type', async () => {
    const harness = await sampler();
    const format = formatWith('multipart/form-data');

    await harness.writeHook(
      'upload.ts',
      `import { defineSample } from '@thymian/hooks';

export const upload = defineSample(${JSON.stringify(MULTIPART)}, (draft) => {
  draft.body = '--b\\r\\n--b--';
});
`,
    );

    await harness.loadFormat(format);

    const sample = await harness.sample(uploadOf(format), format);

    expect(sample.body).toBe('--b\r\n--b--');
    expect(sample.headers['content-type']).toBe('multipart/form-data');
  });

  it('names the seed when a seed targets such a transaction', async () => {
    const harness = await sampler();
    const format = formatWith('multipart/form-data');

    await harness.writeHook(
      'seed.ts',
      `import { beforeEach } from '@thymian/hooks';

export const seed = beforeEach(${JSON.stringify(LAUNCHES)}, async (request, ctx, utils) => {
  await utils.request(${JSON.stringify(MULTIPART)});
});
`,
    );

    await harness.loadFormat(format);

    const launches = format
      .getThymianHttpTransactions()
      .find(
        (t) => t.thymianReq.path === '/launches',
      ) as TestableThymianHttpTransaction;
    const test = httpTest('seed', (transactions) =>
      transactions.pipe(
        filterHttpTransactions(
          (_req, reqId) => reqId === launches.thymianReqId,
          (_res, resId) => resId === launches.thymianResId,
        ),
        mapToTestCase(),
        generateRequests(),
        runRequests({ checkResponse: false }),
      ),
    );
    const {
      cases: [testCase],
    } = await test(createContext(format, new NoopLogger(), harness.emitter));

    const reason = `The seed "${MULTIPART}" cannot be sent: Thymian cannot sample a request body of type multipart/form-data yet; supply one with a defineSample hook on this selector. A multipart body supplied by a hook needs its own boundary parameter in the Content-Type header.`;

    expect(testCase?.status).toBe('skipped');
    expect(testCase?.reason).toBe(reason);
    expect(
      testCase?.results.filter((r) => r.type === 'invalid-transaction'),
    ).toEqual([
      expect.objectContaining({
        message: reason,
        details: expect.stringMatching(
          /Raised by the beforeEach hook exported as "seed" from ".*seed\.ts"/,
        ),
      }),
    ]);
    expect(harness.dispatched).toEqual([]);
  });

  it('aborts the run as BeforeAllHookError when a beforeAll seed targets such a transaction', async () => {
    const harness = await sampler();
    const format = formatWith('multipart/form-data');

    await harness.writeHook(
      'setup.ts',
      `import { beforeAll } from '@thymian/hooks';

export const setup = beforeAll(async (utils) => {
  await utils.request(${JSON.stringify(MULTIPART)});
});
`,
    );

    await harness.loadFormat(format);

    const launches = format
      .getThymianHttpTransactions()
      .find(
        (t) => t.thymianReq.path === '/launches',
      ) as TestableThymianHttpTransaction;
    const test = httpTest('setup', (transactions) =>
      transactions.pipe(
        filterHttpTransactions(
          (_req, reqId) => reqId === launches.thymianReqId,
          (_res, resId) => resId === launches.thymianResId,
        ),
        mapToTestCase(),
        generateRequests(),
        runRequests({ checkResponse: false }),
      ),
    );

    const outcome = await test(
      createContext(format, new NoopLogger(), harness.emitter),
    ).then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );

    // Nothing is skipped: the run rejects rather than reporting cases.
    expect(outcome).not.toHaveProperty('result');

    const error = (outcome as { error: ThymianBaseError }).error;

    expect(error).toBeInstanceOf(ThymianBaseError);
    expect(error.name).toBe('BeforeAllHookError');
    expect(error.message).toMatch(
      `The seed "${MULTIPART}" cannot be sent: Thymian cannot sample a request body of type multipart/form-data yet`,
    );
    expect(error.options.suggestions?.[0]).toMatch(
      /Raised by the beforeAll hook exported as "setup" from ".*setup\.ts"/,
    );
    expect((error.cause as ThymianBaseError).name).toBe(
      'UnsupportedContentTypeError',
    );
    expect(isUnbuildableRequestError(error)).toBe(false);
    expect(harness.dispatched).toEqual([]);
  });

  describe('declared without a schema', () => {
    function schemalessFormat(
      method: string,
      bodyRequired: boolean,
      {
        mediaType = 'application/json',
        bodyExamples,
      }: { mediaType?: string; bodyExamples?: unknown[] } = {},
    ) {
      return createThymianFormatWithTransactions([
        [
          createHttpRequest({
            method,
            path: '/uploads',
            mediaType,
            bodyRequired,
            ...(bodyExamples ? { bodyExamples } : {}),
          }),
          createHttpResponse({ statusCode: 201 }),
        ],
      ]);
    }

    const SCHEMALESS =
      'POST /uploads (application/json) -> 201 (application/json)';

    it('rejects a JSON body too, with the reason, and keeps its content-type', async () => {
      const harness = await sampler();
      const format = schemalessFormat('POST', true);

      await harness.loadFormat(format);

      const reason =
        'The request body of type application/json declares no schema, so Thymian has nothing to sample it from; supply one with a defineSample hook on this selector.';
      const shown = await harness.show(SCHEMALESS);

      expect(shown.request.body).toBeUndefined();
      expect(shown.request.headers['content-type']).toBe('application/json');
      expect(shown.unsampledBody).toBe(reason);

      const error = await harness
        .sample(uploadOf(format), format)
        .catch((e: unknown) => e);

      expect((error as ThymianBaseError).name).toBe(
        'UnsupportedContentTypeError',
      );
      expect((error as ThymianBaseError).message).toBe(reason);
    });

    it('sends the body a defineSample hook supplies', async () => {
      const harness = await sampler();
      const format = schemalessFormat('POST', true);

      await harness.writeHook(
        'upload.ts',
        `import { defineSample } from '@thymian/hooks';

export const upload = defineSample(${JSON.stringify(SCHEMALESS)}, (draft) => {
  draft.body = { name: 'falcon' };
});
`,
      );

      await harness.loadFormat(format);

      const sample = await harness.sample(uploadOf(format), format);

      expect(sample.body).toEqual({ name: 'falcon' });
      expect(sample.headers['content-type']).toBe('application/json');
    });

    describe('with an example', () => {
      it('sends a JSON example as the body, under its content-type', async () => {
        const harness = await sampler();
        const format = schemalessFormat('POST', true, {
          bodyExamples: [{ name: 'falcon' }, { name: 'dragon' }],
        });

        await harness.loadFormat(format);

        const shown = await harness.show(SCHEMALESS);

        expect(shown.request.body).toEqual({ name: 'falcon' });
        expect(shown).not.toHaveProperty('unsampledBody');

        const sample = await harness.sample(uploadOf(format), format);

        expect(sample.body).toEqual({ name: 'falcon' });
        expect(sample.headers['content-type']).toBe('application/json');
      });

      it('treats a +json media type as JSON', async () => {
        const harness = await sampler();
        const format = schemalessFormat('POST', true, {
          mediaType: 'application/problem+json',
          bodyExamples: [{ title: 'Not Found' }],
        });

        await harness.loadFormat(format);

        const sample = await harness.sample(uploadOf(format), format);

        expect(sample.body).toEqual({ title: 'Not Found' });
      });

      it('sends a string example for an XML body byte for byte', async () => {
        const harness = await sampler();
        const xml = '<launch>\n  <name>falcon</name>\n</launch>';
        const format = schemalessFormat('POST', true, {
          mediaType: 'application/xml',
          bodyExamples: [xml],
        });

        await harness.loadFormat(format);

        const sample = await harness.sample(uploadOf(format), format);

        expect(sample.body).toBe(xml);
        expect(sample.headers['content-type']).toBe('application/xml');
      });

      it('rejects an object example for a multipart body, with the reason', async () => {
        const harness = await sampler();
        const format = schemalessFormat('POST', true, {
          mediaType: 'multipart/form-data',
          bodyExamples: [{ name: 'falcon' }],
        });

        await harness.loadFormat(format);

        const error = await harness
          .sample(uploadOf(format), format)
          .catch((e: unknown) => e);

        expect((error as ThymianBaseError).name).toBe(
          'UnsupportedContentTypeError',
        );
        expect((error as ThymianBaseError).message).toBe(
          'The request body of type multipart/form-data declares no schema, and its example is not a string, so Thymian cannot send it as written; supply one with a defineSample hook on this selector. A multipart body supplied by a hook needs its own boundary parameter in the Content-Type header.',
        );
        expect(isUnbuildableRequestError(error)).toBe(true);
      });

      it('lets a defineSample hook override the example', async () => {
        const harness = await sampler();
        const format = schemalessFormat('POST', true, {
          bodyExamples: [{ name: 'falcon' }],
        });

        await harness.writeHook(
          'upload.ts',
          `import { defineSample } from '@thymian/hooks';

export const upload = defineSample(${JSON.stringify(SCHEMALESS)}, (draft) => {
  draft.body = { name: 'starship' };
});
`,
        );

        await harness.loadFormat(format);

        const sample = await harness.sample(uploadOf(format), format);

        expect(sample.body).toEqual({ name: 'starship' });
      });
    });

    it('sends a GET with an optional schemaless body without a body or an error', async () => {
      const harness = await sampler();
      const format = schemalessFormat('GET', false);

      await harness.loadFormat(format);

      const sample = await harness.sample(uploadOf(format), format);

      expect(sample.body).toBeUndefined();
      expect(sample.headers).not.toHaveProperty('content-type');
    });
  });

  it('samples a body with a schema from the schema, not from its body examples', async () => {
    const harness = await sampler();
    const format = createThymianFormatWithTransactions([
      [
        createHttpRequest({
          method: 'POST',
          path: '/uploads',
          mediaType: 'application/json',
          body: { type: 'object', examples: [{ name: 'schema' }] } as never,
          bodyExamples: [{ name: 'media-type' }],
          bodyRequired: true,
        }),
        createHttpResponse({ statusCode: 201 }),
      ],
    ]);

    await harness.loadFormat(format);

    const sample = await harness.sample(uploadOf(format), format);

    expect(sample.body).toEqual({ name: 'schema' });
  });

  it('shows the draft without a body, and the reason', async () => {
    const harness = await sampler();

    await harness.loadFormat(formatWith('multipart/form-data'));

    const shown = await harness.show(MULTIPART);

    expect(shown.request.body).toBeUndefined();
    expect(shown.request.headers['content-type']).toBe('multipart/form-data');
    expect(shown.unsampledBody).toBe(
      'Thymian cannot sample a request body of type multipart/form-data yet; supply one with a defineSample hook on this selector. A multipart body supplied by a hook needs its own boundary parameter in the Content-Type header.',
    );
  });

  it('shows no reason once a hook supplies the body', async () => {
    const harness = await sampler();

    await harness.writeHook(
      'upload.ts',
      `import { defineSample } from '@thymian/hooks';

export const upload = defineSample(${JSON.stringify(MULTIPART)}, (draft) => {
  draft.body = '--b--';
});
`,
    );

    await harness.loadFormat(formatWith('multipart/form-data'));

    const shown = await harness.show(MULTIPART);

    expect(shown.request.body).toBe('--b--');
    expect(shown).not.toHaveProperty('unsampledBody');
  });
});
