import { fileURLToPath } from 'node:url';

import { format, resolveConfig } from 'prettier';
import type { TSchema } from 'typebox';
import { describe, expect, it } from 'vitest';

import { ConfigShowPayload } from '../src/payloads/config-show.js';
import { ExplainRulePayload } from '../src/payloads/explain-rule.js';
import { FeedbackPayload } from '../src/payloads/feedback.js';
import { GenerateConfigPayload } from '../src/payloads/generate-config.js';
import { GenerateRulePayload } from '../src/payloads/generate-rule.js';
import { InitPayload } from '../src/payloads/init.js';
import { PluginsListPayload } from '../src/payloads/plugins-list.js';
import { RequestPayload } from '../src/payloads/request.js';
import { RulesListPayload } from '../src/payloads/rules-list.js';
import {
  AnalyzePayload,
  LintPayload,
  TestPayload,
} from '../src/payloads/run-result.js';
import { ValidatePayload } from '../src/payloads/validate.js';

/**
 * The JSON Schemas shipped in `schemas/` are derived from the TypeBox
 * payload schemas (ADR-0035). This test keeps them equal: after changing a
 * payload, regenerate them with `npx vitest run test/payload-schemas.test.ts -u`.
 */
const payloads: Record<string, TSchema> = {
  analyze: AnalyzePayload,
  'config-show': ConfigShowPayload,
  'explain-rule': ExplainRulePayload,
  feedback: FeedbackPayload,
  'generate-config': GenerateConfigPayload,
  'generate-rule': GenerateRulePayload,
  init: InitPayload,
  lint: LintPayload,
  'plugins-list': PluginsListPayload,
  request: RequestPayload,
  'rules-list': RulesListPayload,
  test: TestPayload,
  validate: ValidatePayload,
};

describe('the shipped payload JSON Schemas', () => {
  it.each(Object.entries(payloads))('%s', async (name, schema) => {
    const file = new URL(`../schemas/${name}.schema.json`, import.meta.url);

    await expect(
      await format(JSON.stringify(schema), {
        ...(await resolveConfig(file)),
        parser: 'json',
      }),
    ).toMatchFileSnapshot(fileURLToPath(file));
  });
});
