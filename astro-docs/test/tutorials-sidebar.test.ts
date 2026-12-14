import { describe, expect, it } from 'vitest';

import {
  type SerializedJourney,
  tutorialsSidebarItems,
} from '../src/data/tutorials-sidebar';

const journey: SerializedJourney = {
  phases: [{ id: 'set-up' }, { id: 'evaluate' }, { id: 'report' }],
  // Declared out of Phase order, to show the Phase decides first.
  steps: [
    { id: 'report:merge', phase: 'report', tutorial: 'tutorials/merge' },
    { id: 'lint', phase: 'evaluate', tutorial: 'tutorials/lint' },
    { id: 'start-api', phase: 'set-up' },
    { id: 'test', phase: 'evaluate', tutorial: 'tutorials/test' },
    { id: 'validate', phase: 'set-up' },
  ],
};

const TUTORIALS = [
  'tutorials/a-guide',
  'tutorials/lint',
  'tutorials/merge',
  'tutorials/test',
  'tutorials/z-guide',
];

describe('tutorialsSidebarItems', () => {
  it('orders the tutorials a Step names by Phase, then Step, and keeps the rest after them in their order', () => {
    expect(tutorialsSidebarItems(journey, TUTORIALS)).toEqual([
      { slug: 'tutorials/lint' },
      { slug: 'tutorials/test' },
      { slug: 'tutorials/merge' },
      { slug: 'tutorials/a-guide' },
      { slug: 'tutorials/z-guide' },
    ]);
  });

  it('leaves out a tutorial a Step names that does not exist', () => {
    expect(
      tutorialsSidebarItems(journey, ['tutorials/test', 'tutorials/other']),
    ).toEqual([{ slug: 'tutorials/test' }, { slug: 'tutorials/other' }]);
  });

  it('falls back to the generated group without a serialised Journey', () => {
    expect(tutorialsSidebarItems(undefined, TUTORIALS)).toEqual([
      { autogenerate: { directory: 'tutorials' } },
    ]);
  });
});
