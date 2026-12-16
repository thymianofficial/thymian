import {
  createLintExecution,
  createReport,
  createTestCaseExecution,
  createTestStep,
  createToolRun,
} from '@thymian/core';
import { describe, expect, it } from 'vitest';

import { toRunResultPayload } from '../../src/payloads/run-result.js';

const at = (value: string) => ({ type: 'custom' as const, value });
const finding = (kind: string, title: string, extra = {}) => ({
  id: `${kind}-${title}`,
  kind,
  title,
  ...extra,
});

describe('toRunResultPayload', () => {
  it('lists what the terminal lists: failed and skipped, not passed or notApplicable', () => {
    const report = createReport([
      createToolRun({
        tool: { name: 'linter' },
        runType: 'lint',
        rules: [
          {
            id: 'r/failed',
            severity: 'warn',
            summary: { text: 'Summary of r/failed' },
          },
          { id: 'r/other', severity: 'error' },
        ],
        executions: [
          createLintExecution({
            ruleId: 'r/failed',
            status: { kind: 'failed', durationMilliseconds: 1.5 },
            location: at('GET /a'),
          }),
          createLintExecution({
            ruleId: 'r/other',
            status: { kind: 'skipped', reason: 'No body.' },
            location: at('GET /b'),
          }),
          createLintExecution({
            ruleId: 'r/other',
            status: { kind: 'passed' },
            location: at('GET /c'),
          }),
          createLintExecution({
            ruleId: 'r/other',
            status: { kind: 'notApplicable', reason: 'Not a GET.' },
            location: at('POST /d'),
          }),
        ],
      }),
    ]);

    expect(toRunResultPayload(report)).toEqual({
      summary: { errors: 0, warnings: 1, hints: 0, infos: 0 },
      runs: [
        {
          tool: 'linter',
          runType: 'lint',
          executions: [
            {
              ruleId: 'r/failed',
              status: 'failed',
              severity: 'warn',
              // No reason: the terminal shows the rule's summary.
              message: 'Summary of r/failed',
              durationMilliseconds: 1.5,
              location: 'GET /a',
              findings: [],
            },
            {
              ruleId: 'r/other',
              status: 'skipped',
              message: 'No body.',
              location: 'GET /b',
              findings: [],
            },
          ],
        },
      ],
    });
  });

  it('keeps the findings the terminal renders, and a rule violation only on the steps of a multi-step test case', () => {
    const report = createReport([
      createToolRun({
        tool: { name: 'tester' },
        runType: 'test',
        rules: [{ id: 'r/t', severity: 'error' }],
        executions: [
          createTestCaseExecution({
            ruleId: 'r/t',
            name: 'one step',
            status: { kind: 'failed', reason: 'Broke.' },
            steps: [
              createTestStep({
                name: 'request',
                location: at('GET /a'),
                findings: [
                  finding('rule-violation', 'Broke.'),
                  finding('assertion-failure', 'status', {
                    expected: 200,
                    actual: 500,
                  }),
                  finding('informational', 'note'),
                  finding('custom-kind', 'not rendered'),
                ],
              }),
            ],
          }),
          createTestCaseExecution({
            ruleId: 'r/t',
            name: 'two steps',
            status: { kind: 'failed', reason: 'First broke.' },
            steps: [
              createTestStep({
                name: 'first',
                location: at('GET /a'),
                findings: [finding('rule-violation', 'First broke.')],
              }),
              createTestStep({
                name: 'second',
                location: at('GET /b'),
                findings: [
                  finding('rule-violation', 'Second broke.'),
                  finding('assertion-success', 'ok'),
                ],
              }),
            ],
          }),
        ],
      }),
    ]);

    expect(toRunResultPayload(report).runs).toEqual([
      {
        tool: 'tester',
        runType: 'test',
        executions: [
          {
            ruleId: 'r/t',
            status: 'failed',
            severity: 'error',
            message: 'Broke.',
            name: 'one step',
            findings: [
              {
                kind: 'assertion-failure',
                title: 'status',
                expected: 200,
                actual: 500,
              },
              { kind: 'informational', title: 'note' },
            ],
          },
          {
            ruleId: 'r/t',
            status: 'failed',
            severity: 'error',
            message: 'First broke.',
            name: 'two steps',
            findings: [],
            steps: [
              {
                name: 'first',
                location: 'GET /a',
                findings: [{ kind: 'rule-violation', title: 'First broke.' }],
              },
              {
                name: 'second',
                location: 'GET /b',
                findings: [
                  { kind: 'rule-violation', title: 'Second broke.' },
                  { kind: 'assertion-success', title: 'ok' },
                ],
              },
            ],
          },
        ],
      },
    ]);
  });
});
