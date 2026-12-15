import { describe, expect, it, vi } from 'vitest';

import {
  handleWorkflowOutcome,
  HIGH_COUNT_THRESHOLD,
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

  it('speaks of conformance and API description findings when there are many', () => {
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
          rules: [{ id: 'rule/id', severity: 'error' }],
          executions: Array.from(
            { length: HIGH_COUNT_THRESHOLD + 1 },
            (_, i) => ({
              kind: 'lint' as const,
              ruleId: 'rule/id',
              status: { kind: 'failed' as const, reason: 'Finding' },
              location: { type: 'custom' as const, value: `exec-${i}` },
              findings: [],
            }),
          ),
        },
      ],
    });

    expect(command.guidance).toHaveBeenCalledTimes(1);
    const message = command.guidance.mock.calls[0]?.[0] as string;
    expect(message).toContain('conformance and API description findings');
    expect(message).not.toContain('HTTP conformance improvements');
  });
});
