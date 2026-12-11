import { type CapturedTrace, type Rule, ThymianFormat } from '@thymian/core';
import { createRuleTester } from '@thymian/rules-testing';
import { describe, expect, it } from 'vitest';

import { hop, NOT_CAPTURED } from '../../../test/captured-hop.js';
import proxyMustForwardUnrecognizedHeaderFields from './field-names/proxy-must-forward-unrecognized-header-fields.rule.js';
import proxyMustNotChangeFieldLineOrder from './field-order/proxy-must-not-change-field-line-order.rule.js';

/** Runs a rule in analytics against a single trace, with no format. */
const runOnTrace = (rule: Rule, trace: CapturedTrace) =>
  createRuleTester(rule).runAnalyze(new ThymianFormat(), { traffic: [trace] });

const orderRule = proxyMustNotChangeFieldLineOrder;
const forwardRule = proxyMustForwardUnrecognizedHeaderFields;

describe('proxy-must-not-change-field-line-order', () => {
  it('flags a proxy that reorders same-name field lines when forwarding', async () => {
    const trace: CapturedTrace = [
      hop('user-agent', 'proxy', {
        'x-forwarded-for': ['10.0.0.1', '10.0.0.2'],
      }),
      hop('proxy', 'origin server', {
        'x-forwarded-for': ['10.0.0.2', '10.0.0.1'],
      }),
    ];

    expect(await runOnTrace(orderRule, trace)).toMatchObject([
      { status: 'failed', message: expect.stringContaining('x-forwarded-for') },
    ]);
  });

  it('does not flag when the proxy preserves field-line order', async () => {
    const trace: CapturedTrace = [
      hop('user-agent', 'proxy', {
        'x-forwarded-for': ['10.0.0.1', '10.0.0.2'],
      }),
      hop('proxy', 'origin server', {
        'x-forwarded-for': ['10.0.0.1', '10.0.0.2'],
      }),
    ];

    expect(await runOnTrace(orderRule, trace)).toEqual([]);
  });

  it('does not judge a gateway that reorders field lines', async () => {
    const trace: CapturedTrace = [
      hop('user-agent', 'gateway', {
        'x-forwarded-for': ['10.0.0.1', '10.0.0.2'],
      }),
      hop('gateway', 'origin server', {
        'x-forwarded-for': ['10.0.0.2', '10.0.0.1'],
      }),
    ];

    expect(await runOnTrace(orderRule, trace)).toEqual([]);
  });
});

describe('proxy-must-forward-unrecognized-header-fields', () => {
  it('flags a field present on the received request but dropped when forwarded', async () => {
    const trace: CapturedTrace = [
      hop('user-agent', 'proxy', {
        'x-custom': 'v',
        accept: 'application/json',
      }),
      hop('proxy', 'origin server', { accept: 'application/json' }),
    ];

    expect(await runOnTrace(forwardRule, trace)).toMatchObject([
      { status: 'failed', message: expect.stringContaining('x-custom') },
    ]);
  });

  it('does not flag when every received field is forwarded', async () => {
    const trace: CapturedTrace = [
      hop('user-agent', 'proxy', { 'x-custom': 'v' }),
      hop('proxy', 'origin server', { 'x-custom': 'v' }),
    ];

    expect(await runOnTrace(forwardRule, trace)).toEqual([]);
  });

  it('does not judge a gateway that drops a received field', async () => {
    const trace: CapturedTrace = [
      hop('user-agent', 'gateway', { 'x-custom': 'v', accept: '*/*' }),
      hop('gateway', 'origin server', { accept: '*/*' }),
    ];

    expect(await runOnTrace(forwardRule, trace)).toEqual([]);
  });

  it('excepts Connection-listed and hop-by-hop fields, flagging only genuine drops', async () => {
    const trace: CapturedTrace = [
      hop('user-agent', 'proxy', {
        connection: 'x-hop',
        'x-hop': 'v',
        'x-real': 'v',
      }),
      hop('proxy', 'origin server', { host: 'example.com' }),
    ];

    const executions = await runOnTrace(forwardRule, trace);

    expect(executions).toMatchObject([{ status: 'failed' }]);
    const message = executions[0]?.message ?? '';
    expect(message).toContain('x-real');
    expect(message).not.toContain('x-hop');
    expect(message).not.toContain('connection');
  });

  // The analyzer reads a hop recorded without headers back as an empty object;
  // it stores no header whose value is undefined. Without a marker that hop
  // was captured and carried no field, so every received field was dropped.
  it.each([
    ['an empty header object', {}],
    ['only undefined header values', { accept: undefined }],
  ])(
    'flags every received field when the forwarded hop was recorded with %s',
    async (_, forwardedHeaders) => {
      const trace: CapturedTrace = [
        hop('user-agent', 'proxy', { 'x-custom': 'v' }),
        hop('proxy', 'origin server', forwardedHeaders),
      ];

      expect(await runOnTrace(forwardRule, trace)).toMatchObject([
        { status: 'failed', message: expect.stringContaining('x-custom') },
      ]);
    },
  );

  it.each([
    ['an empty header object', {}],
    ['only undefined header values', { accept: undefined }],
  ])(
    'does not flag when the forwarded hop has %s and its headers not captured',
    async (_, forwardedHeaders) => {
      const trace: CapturedTrace = [
        hop('user-agent', 'proxy', { 'x-custom': 'v' }),
        hop('proxy', 'origin server', forwardedHeaders, {
          captureGaps: NOT_CAPTURED,
        }),
      ];

      expect(await runOnTrace(forwardRule, trace)).toEqual([]);
    },
  );
});
