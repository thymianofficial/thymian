import { describe, expect, it } from 'vitest';

import type { NextStep, TargetId } from '../../src/journey/journey.js';
import { renderNextSteps } from '../../src/journey/render.js';

const context = { flags: {}, flagsOf: () => undefined };

function command(to: TargetId): NextStep {
  return { from: 'init', when: [], to, command: `thymian ${to}`, why: to };
}

const journey = (['validate', 'lint', 'test', 'analyze'] as const).map(command);

describe("a command's own steps", () => {
  it("come first, in the same list, ahead of the Journey's", () => {
    expect(
      renderNextSteps(journey.slice(0, 1), context, [
        { kind: 'command', command: 'npm install x', why: 'x is missing' },
        { kind: 'manual', text: 'Tell your team.' },
      ]),
    ).toBe(
      [
        '',
        'Next steps:',
        '  npm install x — x is missing',
        '  Tell your team.',
        '  thymian validate — validate',
      ].join('\n'),
    );
  });

  it("are never cut: the cap applies to the Journey's part only", () => {
    const own = ['one', 'two', 'three', 'four'].map((text) => ({
      kind: 'manual' as const,
      text,
    }));

    expect(renderNextSteps(journey, context, own).split('\n')).toEqual([
      '',
      'Next steps:',
      '  one',
      '  two',
      '  three',
      '  four',
      '  thymian validate — validate',
      '  thymian lint — lint',
      '  thymian test — test',
    ]);
  });

  it("make the list on their own when none of the Journey's applies", () => {
    expect(
      renderNextSteps([], context, [{ kind: 'manual', text: 'Do it.' }]),
    ).toBe(['', 'Next steps:', '  Do it.'].join('\n'));
  });
});
