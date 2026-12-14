/**
 * Builds the Tutorials group of the docs sidebar from the Journey that
 * `thymian`'s `generate-journey` target serialises to `journey.json`.
 *
 * First come the tutorials a Step names, ordered by Phase, then by Step; then
 * every other tutorial, in the order it was given. Without a serialised
 * Journey, as under `astro dev` before a build, the group is generated from
 * the directory as before.
 */

/** The part of the serialised Journey the sidebar reads. */
export interface SerializedJourney {
  phases: readonly { id: string }[];
  steps: readonly { id: string; phase: string; tutorial?: string }[];
}

export type TutorialsSidebarItem =
  { slug: string } | { autogenerate: { directory: string } };

export function tutorialsSidebarItems(
  journey: SerializedJourney | undefined,
  tutorials: readonly string[],
): TutorialsSidebarItem[] {
  if (!journey) {
    return [{ autogenerate: { directory: 'tutorials' } }];
  }

  const phaseIndex = (phase: string) =>
    journey.phases.findIndex(({ id }) => id === phase);
  const available = new Set(tutorials);

  const named = journey.steps
    .map((step, index) => ({ step, index }))
    .filter(
      ({ step }) => step.tutorial !== undefined && available.has(step.tutorial),
    )
    .sort(
      (a, b) =>
        phaseIndex(a.step.phase) - phaseIndex(b.step.phase) ||
        a.index - b.index,
    )
    .map(({ step }) => step.tutorial as string);

  const ordered = new Set(named);
  const rest = tutorials.filter((tutorial) => !ordered.has(tutorial));

  return [...ordered, ...rest].map((slug) => ({ slug }));
}
