import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import {
  BaseCliRunCommand,
  oclif,
  wrap,
  wrapIndented,
} from '@thymian/common-cli';
import { Flags, ux } from '@thymian/common-cli/oclif';
import { confirm, editor, search } from '@thymian/common-cli/prompts';
import {
  createContextFromEmitter,
  filterHttpTransactions,
  type HttpRequest,
  type HttpRequestTemplate,
  type HttpResponse,
  httpStatusCodeToPhrase,
  httpTest,
  type HttpTestCase,
  isTestableTransaction,
  isValidHttpStatusCode,
  mapToTestCase,
  runRequests,
  ThymianBaseError,
  type ThymianFormat,
  type ThymianHttpTransaction,
  thymianHttpTransactionToString,
} from '@thymian/core';
import { rxjs } from '@thymian/core';

import type { RequestPayload } from '../payloads/request.js';
/** The transactions the picker offers, keyed by their Selector. */
export function transactionChoices(
  format: ThymianFormat,
): Map<string, ThymianHttpTransaction> {
  const choices = new Map<string, ThymianHttpTransaction>();

  // A `default` Transaction names no status to send a request for, so the
  // picker does not offer it (ADR-0027).
  for (const t of format
    .getThymianHttpTransactions()
    .filter(isTestableTransaction)) {
    choices.set(thymianHttpTransactionToString(t.thymianReq, t.thymianRes), t);
  }

  return choices;
}

/** How many transactions an error names as `--transaction` candidates. */
const MAX_CANDIDATES = 20;

/** The picker's filter: every word of `query` is part of the selector. */
function matchesQuery(selector: string, query: string): boolean {
  const words = query
    .split(/([\s/])/)
    .filter((s) => s.trim() !== '' && s !== '/')
    .map((s) => s.toLowerCase());

  return words.every((word) => selector.toLowerCase().includes(word));
}

/**
 * The selectors to suggest as `--transaction`: those matching `query` if any
 * do, otherwise all of them, at most {@link MAX_CANDIDATES}.
 */
function candidateSuggestions(selectors: string[], query?: string): string[] {
  const matching = query
    ? selectors.filter((selector) => matchesQuery(selector, query))
    : [];
  const candidates = matching.length > 0 ? matching : selectors;
  const suggestions = candidates
    .slice(0, MAX_CANDIDATES)
    .map((selector) => `--transaction "${selector}"`);

  if (candidates.length > MAX_CANDIDATES) {
    suggestions.push(
      `${candidates.length - MAX_CANDIDATES} more transactions are not listed; run the command without --json to search them.`,
    );
  }

  return suggestions;
}

type Sample = Pick<RequestPayload['sample'], 'source' | 'file'> & {
  template: HttpRequestTemplate;
};

export default class RunRequest extends BaseCliRunCommand<typeof RunRequest> {
  static override description =
    'Send a request for one transaction of the specification and print the exchange.';

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --transaction "GET /users -> 200 (application/json)" --no-edit',
    '<%= config.bin %> <%= command.id %> --transaction "GET /users -> 200 (application/json)" --sample sample.json --json',
  ];

  static override flags = {
    validate: Flags.boolean({
      description: 'Check the response against the specification.',
      default: false,
    }),
    transaction: Flags.string({
      description:
        'The Selector of the transaction to send a request for, as the picker lists it. Without it, the command asks.',
    }),
    edit: Flags.boolean({
      description:
        'Edit the sample in an editor before it is sent (--edit) or send it as it is (--no-edit). Without it, the command asks.',
      allowNo: true,
    }),
    sample: Flags.string({
      description:
        'A JSON file holding the request template to send instead of the generated sample, in the shape the editor of --edit shows.',
    }),
  };

  override async run(): Promise<RequestPayload> {
    if (this.flags.edit && this.flags.sample !== undefined) {
      this.error(
        '--edit edits the generated sample, which --sample replaces: pass one of them.',
        { exit: 2 },
      );
    }

    if (this.jsonEnabled() && this.flags.edit) {
      throw new ThymianBaseError(
        'Cannot open the editor of --edit under --json: a command that prints a JSON document never prompts.',
        {
          name: 'PromptRefusedError',
          suggestions: [
            'Pass the edited sample as a JSON file with --sample <file>.',
            'Or pass --no-edit to send the generated sample as it is.',
          ],
        },
      );
    }

    return await this.thymian.run(async (emitter) => {
      const specifications = this.thymianConfig.specifications ?? [];

      const format = await this.thymian.loadFormat({
        inputs: specifications,
        validateSpecs: this.flags['validate-specs'],
      });

      const selectorToTransaction = transactionChoices(format);
      const selectors = [...selectorToTransaction.keys()];

      this.refuseMissingInputs(selectors);

      const selector = await this.chooseTransaction(selectors);
      const transaction = selectorToTransaction.get(selector);

      if (!transaction) {
        throw new ThymianBaseError(
          `No transaction of the specification matches "${selector}".`,
          {
            name: 'TransactionNotFoundError',
            suggestions: candidateSuggestions(selectors, selector),
          },
        );
      }

      const sample = await this.chooseSample(transaction);

      const test = httpTest(selector, (transactions) => {
        return transactions.pipe(
          filterHttpTransactions(
            (req, reqId) => reqId === transaction.thymianReqId,
            (res, resId) => resId === transaction.thymianResId,
          ),
          mapToTestCase(),
          rxjs.map((t) => {
            const step = t.current.steps[0];

            if (step) {
              step.transactions.push({
                requestTemplate: sample.template,
                source: transaction,
              });
            }

            return t;
          }),
          runRequests({ checkResponse: true }),
        );
      });

      const context = createContextFromEmitter(format, this.logger, emitter);
      const testResults = await test(context);

      const payload: RequestPayload = {
        transaction: selector,
        sample: {
          source: sample.source,
          ...(sample.file ? { file: sample.file } : {}),
        },
        cases: testResults.cases.map((testCase) => this.toCase(testCase)),
      };

      // The requests are the command's side effect: the payload lists them,
      // and stderr says so, with and without --json.
      for (const { sent } of payload.cases) {
        for (const { request, response } of sent) {
          oclif.ux.stderr(
            `Sent ${request.method.toUpperCase()} ${request.url}${response ? ` → ${response.statusCode}` : ''}`,
          );
        }
      }

      if (!this.jsonEnabled()) {
        this.printResults(testResults.cases);
      }

      return payload;
    });
  }

  /**
   * Under `--json` nothing is asked: every input a prompt would supply and no
   * flag does ends the run, in one error naming all of their flags.
   */
  private refuseMissingInputs(selectors: string[]): void {
    if (!this.jsonEnabled()) {
      return;
    }

    const missingTransaction = this.flags.transaction === undefined;
    const missingSample =
      this.flags.sample === undefined && this.flags.edit === undefined;

    if (!missingTransaction && !missingSample) {
      return;
    }

    const missing = [
      ...(missingTransaction ? ['--transaction'] : []),
      ...(missingSample ? ['--no-edit or --sample'] : []),
    ];

    throw new ThymianBaseError(
      `Missing ${missing.join(' and ')}: under --json, the command asks nothing.`,
      {
        name: 'MissingInputError',
        suggestions: [
          ...(missingTransaction ? candidateSuggestions(selectors) : []),
          ...(missingSample
            ? [
                '--no-edit, to send the generated sample as it is',
                '--sample <file>, to send a request template from a JSON file',
              ]
            : []),
        ],
      },
    );
  }

  /** The selector of `--transaction`, or the one picked in the search prompt. */
  private async chooseTransaction(selectors: string[]): Promise<string> {
    if (this.flags.transaction !== undefined) {
      return this.flags.transaction;
    }

    const choices = selectors.map((selector) => ({
      name: selector,
      value: selector,
    }));

    return await search({
      message: 'For which transaction do you want to run a request?',
      source: (answersSoFar) => {
        if (typeof answersSoFar === 'undefined') {
          return choices;
        }

        return choices.filter((choice) =>
          matchesQuery(choice.name, answersSoFar),
        );
      },
    });
  }

  /**
   * The sample to send: the `--sample` file, or the generated sample, edited
   * if `--edit` says so or, without the flag, the user answers yes.
   */
  private async chooseSample(
    transaction: ThymianHttpTransaction,
  ): Promise<Sample> {
    if (this.flags.sample !== undefined) {
      return await this.readSample(this.flags.sample);
    }

    const template = await this.thymian.sample({ transaction });

    const edit =
      this.flags.edit ??
      (await confirm({
        message: 'Do you want to modify the sample?',
        default: false,
      }));

    if (!edit) {
      return { source: 'generated', template };
    }

    const edited = await editor({
      message: 'Edit the sample',
      waitForUserInput: false,
      default: JSON.stringify(template, null, 2),
    });

    return {
      source: 'edited',
      template: parseSample(edited, 'the edited sample'),
    };
  }

  private async readSample(path: string): Promise<Sample> {
    const file = resolve(this.flags.cwd, path);
    let content: string;

    try {
      content = await readFile(file, 'utf-8');
    } catch (err) {
      throw new ThymianBaseError(`Cannot read the --sample file ${file}.`, {
        name: 'SampleFileError',
        cause: err,
        suggestions: ['Pass the path of a JSON file to --sample.'],
      });
    }

    return {
      source: 'file',
      file,
      template: parseSample(content, `the --sample file ${file}`),
    };
  }

  private toCase(testCase: HttpTestCase): RequestPayload['cases'][number] {
    return {
      name: testCase.name,
      status: testCase.status,
      ...(testCase.reason ? { reason: testCase.reason } : {}),
      sent: testCase.steps.flatMap((step) =>
        step.transactions.flatMap(({ request, response }) =>
          request
            ? [
                {
                  request: toSentRequest(request),
                  ...(response
                    ? { response: toReceivedResponse(response) }
                    : {}),
                },
              ]
            : [],
        ),
      ),
      ...(this.flags.validate
        ? { assertionFailures: assertionFailures(testCase) }
        : {}),
    };
  }

  private printResults(cases: HttpTestCase[]): void {
    this.log();

    cases.forEach((testResult) => {
      if (testResult.status === 'failed') {
        this.log(
          wrap(
            oclif.ux.colorize(
              'red',
              `✖ ${testResult.name}: ${testResult.reason}`,
            ),
          ),
        );
      }
      if (testResult.status === 'skipped') {
        this.log(
          wrap(
            oclif.ux.colorize(
              'yellow',
              `⚠ ${testResult.name}: ${testResult.reason}`,
            ),
          ),
        );
      }
    });

    this.log();

    for (const testCase of cases) {
      for (const step of testCase.steps) {
        for (const { request, response } of step.transactions) {
          if (request) {
            this.printRawRequest(request);
          }
          if (response) {
            this.printRawHttp(response);
          }
        }
      }

      this.log();

      if (this.flags.validate) {
        const failures = assertionFailures(testCase);

        if (failures.length > 0) {
          this.log(
            wrap(ux.colorize('red', 'The following assertions failed:')),
          );
          failures.forEach((message) => {
            this.log(
              wrapIndented(
                ux.colorize('red', message),
                ux.colorize('red', '  * '),
              ).join('\n'),
            );
          });
        }
      }
    }
  }

  private printRawHttp(response: HttpResponse) {
    const protocol = 'HTTP/1.1';
    const status = response.statusCode;
    const statusText = isValidHttpStatusCode(status)
      ? httpStatusCodeToPhrase[status].toUpperCase()
      : '';

    const statusColor =
      status >= 200 && status < 300
        ? ux.colorize('green', `${status} ${statusText}`)
        : ux.colorize('red', `${status} ${statusText}`);

    // Raw HTTP wire values are emitted verbatim (never wrapped): reflowing a
    // status line or header would break copy-paste and alter values that
    // contain significant whitespace.
    this.log(ux.colorize('bold', `${protocol} ${statusColor}`));

    this.printHeaders(response.headers);

    this.log();

    this.printBody(response.body);

    this.printHeaders(response.trailers);
  }

  private printRawRequest(request: HttpRequest): void {
    const urlObj = requestUrl(request);

    const path = urlObj.pathname + urlObj.search;
    const method = ux.colorize('blue', request.method.toUpperCase());

    this.log(ux.colorize('bold', `${method} ${path} HTTP/1.1`));

    this.log(`${ux.colorize('cyan', 'Host')}: ${urlObj.host}`);
    this.printHeaders(request.headers);

    this.log();
    this.printBody(request.body);
    this.log();
  }

  private printBody(body: unknown): void {
    try {
      if (typeof body === 'undefined') {
        return;
      }

      if (typeof body === 'string') {
        this.log(
          ux.colorizeJson(body, {
            pretty: true,
            theme: {
              brace: '#00FFFF',
              bracket: 'rgb(0, 255, 255)',
              colon: 'dim',
              comma: 'yellow',
              key: 'bold',
              string: 'green',
              number: 'blue',
              boolean: 'cyan',
              null: 'redBright',
            },
          }),
        );
      }
    } catch (_) {
      console.log(body);
    }
  }

  private printHeaders(headers?: Record<string, unknown>): void {
    Object.entries(headers ?? {}).forEach(([key, value]) => {
      if (typeof value === 'undefined' || value === null || value === '') {
        return;
      }

      const headerValue = Array.isArray(value) ? value.join(', ') : value;
      // Header values are wire data — emit verbatim, never wrapped (see
      // printRawHttp).
      this.log(`${ux.colorize('cyan', key)}: ${headerValue}`);
    });
  }
}

/** Header values as JSON has them: an unset header is left out. */
function definedHeaders(
  headers: Record<string, string | string[] | undefined> | undefined,
): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(headers ?? {}).filter(
      (entry): entry is [string, string | string[]] => entry[1] !== undefined,
    ),
  );
}

/** The URL a request was sent to. */
function requestUrl(request: HttpRequest): URL {
  return new URL(request.path, request.origin);
}

function toSentRequest(
  request: HttpRequest,
): RequestPayload['cases'][number]['sent'][number]['request'] {
  return {
    method: request.method,
    url: requestUrl(request).href,
    headers: definedHeaders(request.headers),
    ...(request.body !== undefined ? { body: request.body } : {}),
    ...(request.bodyEncoding ? { bodyEncoding: request.bodyEncoding } : {}),
  };
}

function toReceivedResponse(
  response: HttpResponse,
): NonNullable<RequestPayload['cases'][number]['sent'][number]['response']> {
  return {
    statusCode: response.statusCode,
    headers: definedHeaders(response.headers),
    ...(response.body !== undefined ? { body: response.body } : {}),
    ...(response.bodyEncoding ? { bodyEncoding: response.bodyEncoding } : {}),
    trailers: response.trailers,
  };
}

/** The messages of the assertions a test case failed. */
function assertionFailures(testCase: HttpTestCase): string[] {
  return testCase.results
    .filter((r) => r.type === 'assertion-failure')
    .map((r) => r.message);
}

/** A request template as JSON text, or an error naming where it came from. */
function parseSample(json: string, origin: string): HttpRequestTemplate {
  try {
    return JSON.parse(json);
  } catch (err) {
    throw new ThymianBaseError(
      `Invalid JSON in ${origin}: ${err instanceof Error ? err.message : String(err)}`,
      {
        name: 'InvalidSampleError',
        cause: err,
        suggestions: [
          'Pass a request template as JSON, in the shape the editor of --edit shows.',
        ],
      },
    );
  }
}
