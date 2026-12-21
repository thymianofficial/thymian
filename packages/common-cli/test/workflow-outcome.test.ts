import { ux } from '@oclif/core';
import { describe, expect, it, vi } from 'vitest';

import {
  classifyReport,
  handleWorkflowOutcome,
} from '../src/workflow-outcome.js';

describe('handleWorkflowOutcome', () => {
  it('renders the report and exits on non-clean outcomes', () => {
    const command = {
      exit: vi.fn(),
      guidance: vi.fn(),
    };

    handleWorkflowOutcome(command, {
      reportId: 'report-1',
      createdAt: new Date().toISOString(),
      runs: [
        {
          runId: 'run-1',
          tool: { name: 'tool' },
          runType: 'lint',
          runAt: new Date().toISOString(),
          rules: [{ id: 'rule/id', severity: 'warn' }],
          executions: [
            {
              kind: 'lint',
              ruleId: 'rule/id',
              status: { kind: 'failed', reason: 'Finding' },
              location: { type: 'custom', value: 'exec' },
              findings: [],
            },
          ],
        },
      ],
    });

    expect(command.exit).toHaveBeenCalledWith(1);
  });

  it('exits 0 on a run whose results are only notApplicable and passed', () => {
    const command = {
      exit: vi.fn(),
      guidance: vi.fn(),
    };

    handleWorkflowOutcome(command, {
      reportId: 'report-1',
      createdAt: new Date().toISOString(),
      runs: [
        {
          runId: 'run-1',
          tool: { name: 'tool' },
          runType: 'test',
          runAt: new Date().toISOString(),
          rules: [{ id: 'rule/id', severity: 'error' }],
          executions: [
            {
              kind: 'test',
              ruleId: 'rule/id',
              name: 'no applicable transaction',
              status: { kind: 'notApplicable', reason: 'nothing' },
              steps: [],
            },
            {
              kind: 'test',
              ruleId: 'rule/id',
              name: 'case',
              status: { kind: 'passed' },
              steps: [],
            },
          ],
        },
      ],
    });

    expect(command.exit).not.toHaveBeenCalled();
  });

  it('exits 0 on an analyze run whose results are only notApplicable and passed', () => {
    const command = {
      exit: vi.fn(),
      guidance: vi.fn(),
    };

    handleWorkflowOutcome(command, {
      reportId: 'report-1',
      createdAt: new Date().toISOString(),
      runs: [
        {
          runId: 'run-1',
          tool: { name: 'tool' },
          runType: 'analyze',
          runAt: new Date().toISOString(),
          rules: [
            { id: 'rule/not-applicable', severity: 'error' },
            { id: 'rule/passed', severity: 'error' },
          ],
          executions: [
            {
              kind: 'analyze',
              ruleId: 'rule/not-applicable',
              status: { kind: 'notApplicable', reason: 'nothing' },
              location: { type: 'custom', value: 'no applicable transaction' },
              findings: [],
            },
            {
              kind: 'analyze',
              ruleId: 'rule/passed',
              status: { kind: 'passed' },
              location: { type: 'custom', value: 'GET /users' },
              findings: [],
            },
          ],
        },
      ],
    });

    expect(command.exit).not.toHaveBeenCalled();
  });
  describe('a run in which a rule broke (ADR-0034)', () => {
    const erroredReport = (
      ...extra: Array<Record<string, unknown>>
    ): Parameters<typeof handleWorkflowOutcome>[1] =>
      ({
        reportId: 'report-1',
        createdAt: new Date().toISOString(),
        runs: [
          {
            runId: 'run-1',
            tool: { name: 'tool' },
            runType: 'analyze',
            runAt: new Date().toISOString(),
            rules: [{ id: 'rule/broken', severity: 'error' }],
            executions: [
              {
                kind: 'analyze',
                ruleId: 'rule/broken',
                status: {
                  kind: 'errored',
                  name: 'RangeError',
                  message: 'bytes=0- is out of range',
                },
                location: { type: 'custom', value: 'GET /videos' },
                findings: [],
              },
              ...extra,
            ],
          },
        ],
      }) as Parameters<typeof handleWorkflowOutcome>[1];

    const failed = {
      kind: 'analyze',
      ruleId: 'rule/broken',
      status: { kind: 'failed', reason: 'Finding' },
      location: { type: 'custom', value: 'GET /users' },
      findings: [],
    };

    it('exits 2', () => {
      const command = { exit: vi.fn(), guidance: vi.fn() };

      handleWorkflowOutcome(command, erroredReport());

      expect(command.exit).toHaveBeenCalledWith(2);
    });

    it('exits 2 when it also found violations, because errored outranks findings', () => {
      const command = { exit: vi.fn(), guidance: vi.fn() };

      handleWorkflowOutcome(command, erroredReport(failed));

      expect(command.exit).toHaveBeenCalledWith(2);
    });

    it('classifies it as a tool error by default', () => {
      expect(classifyReport(erroredReport(failed))).toBe('tool-error');
    });

    it('renders the report before it exits', () => {
      const order: string[] = [];
      const stdout = vi
        .spyOn(ux, 'stdout')
        .mockImplementation(() => order.push('render'));
      const command = {
        exit: vi.fn(() => order.push('exit')),
        guidance: vi.fn(),
      };

      try {
        handleWorkflowOutcome(command, erroredReport());
      } finally {
        stdout.mockRestore();
      }

      expect(order).toEqual(['render', 'exit']);
    });

    it('names the broken rules in one guidance line', () => {
      const command = { exit: vi.fn(), guidance: vi.fn() };

      handleWorkflowOutcome(command, erroredReport());

      expect(command.guidance).toHaveBeenCalledTimes(1);
      expect(command.guidance).toHaveBeenCalledWith(
        expect.stringContaining('rule/broken'),
      );
    });

    it('hands the error of the first rule that broke to the command for the error record', () => {
      const command = {
        exit: vi.fn(),
        guidance: vi.fn(),
        recordBrokenRule: vi.fn(),
      };

      handleWorkflowOutcome(command, erroredReport());

      expect(command.recordBrokenRule).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'RangeError',
          message: 'bytes=0- is out of range',
        }),
      );
    });
  });
});
