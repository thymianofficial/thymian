import { readFileSync } from 'node:fs';

import { loadRules } from '@thymian/core';
import { describe, expect, it } from 'vitest';

import rfc9110 from './index.js';

// The citation guard (thymianofficial/thymian-workspace#165), on the corpus-load
// seam profiles.test.ts established and impossibility.test.ts reused.
//
// Package = provenance: the rule set names the one document this package is the
// provenance of, and `.url()` says where a rule within it is explained. So a
// rule's citation is an anchor in that document, and the rule set — not a
// literal repeated here — is what says which document that is.
//
// The corpus had drifted off that: 11 rules cited the same two sections of the
// same RFC at `datatracker.ietf.org` while 389 cited `rfc-editor.org`. Two hosts
// for one document is two documents to a reader following the link and to
// anything that groups rules by the document they cite.
const CITED_DOCUMENT = 'https://www.rfc-editor.org/rfc/rfc9110.html';

// The corpus's two deliberate exceptions: Content-Language rules left uncited
// when the rest of the package was cited. Their provenance is still to be
// settled — pending the coverage record's denominator
// (thymianofficial/thymian-workspace#156), which maps them by hand. Named
// explicitly so a third uncited rule cannot silently join them, and so a
// miscited rule cannot be "fixed" by dropping its `.url()` instead.
const PENDING_DENOMINATOR_EXCEPTIONS = [
  'rfc9110/content-language-may-be-applied-to-any-media-type',
  'rfc9110/multiple-languages-may-be-listed-for-multiple-audiences',
];

describe('the citation guard (thymianofficial/thymian-workspace#165)', () => {
  it('names the cited document on the rule set, where the rules derive it from', () => {
    expect(rfc9110.url).toBe(CITED_DOCUMENT);
  });

  it('cites an anchor in the document the rule set names, for every rule that carries a citation', async () => {
    const rules = await loadRules('@thymian/rules-rfc-9110');

    for (const rule of rules) {
      if (rule.meta.url === undefined) {
        continue;
      }

      expect(
        rule.meta.url.startsWith(`${rfc9110.url}#`),
        `"${rule.meta.name}" cites "${rule.meta.url}", not an anchor in "${rfc9110.url}"`,
      ).toBe(true);
    }
  }, 30_000);

  it('leaves exactly the two named, still-to-be-settled rules uncited', async () => {
    const rules = await loadRules('@thymian/rules-rfc-9110');
    const uncited = rules.filter((rule) => rule.meta.url === undefined);

    expect(uncited.map((rule) => rule.meta.name).sort()).toEqual(
      PENDING_DENOMINATOR_EXCEPTIONS,
    );
  }, 30_000);

  // Being an anchor in the right document is not the same as being an anchor
  // the document publishes. rfc-editor.org's renderer truncates the ids it
  // generates for headings, so a fragment spelled out from the full heading
  // text looks right and resolves to nothing: the reader lands at the top of
  // the page. The ids below are taken from the page itself.
  //
  // The snapshot is checked in so the suite runs offline and does not depend
  // on rfc-editor.org being reachable. It holds only the heading ids a
  // citation may use (`name-*` and `section-<number>`), not paragraph or index
  // ids, and is split on `\r?\n` because Windows checkouts convert it to CRLF.
  // If the renderer changes, regenerate it from the package root with:
  //
  //   curl -s https://www.rfc-editor.org/rfc/rfc9110.html | grep -oE 'id="(section-[0-9A-Z][0-9.]*|name-[^"]*)"' | sed 's/id="//;s/"$//' | sort -u > test/rfc9110-anchors.txt
  it('cites an anchor the document actually publishes, for every rule that carries a citation', async () => {
    const published = new Set(
      readFileSync(
        new URL('../test/rfc9110-anchors.txt', import.meta.url),
        'utf-8',
      )
        .split(/\r?\n/)
        .filter((line) => line !== ''),
    );
    const rules = await loadRules('@thymian/rules-rfc-9110');

    for (const rule of rules) {
      if (rule.meta.url === undefined) {
        continue;
      }

      const fragment = new URL(rule.meta.url).hash.slice(1);

      expect
        .soft(
          published.has(fragment),
          `"${rule.meta.name}" cites "#${fragment}", which "${rfc9110.url}" does not publish`,
        )
        .toBe(true);
    }
  }, 30_000);
});
