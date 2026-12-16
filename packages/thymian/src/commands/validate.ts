import {
  BaseCliRunCommand,
  classificationToExitCode,
  wrap,
  wrapIndented,
} from '@thymian/common-cli';
import { ux } from '@thymian/common-cli/oclif';
import { ThymianBaseError } from '@thymian/core';

import type { ValidatePayload } from '../payloads/validate.js';

export default class Validate extends BaseCliRunCommand<typeof Validate> {
  static override description =
    'Validate API specifications resolved from config or --spec.';

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --spec openapi:./openapi.yaml',
  ];

  override async run(): Promise<ValidatePayload> {
    const specifications = this.thymianConfig.specifications ?? [];

    if (specifications.length === 0) {
      this.error(
        'No specification found. Provide a specification with --spec or create a configuration file.',
        {
          exit: 2,
        },
      );
    }

    const outcome = await this.thymian.run(async () => {
      return await this.thymian.validate({
        specification: specifications,
      });
    });

    const exitCode = classificationToExitCode(outcome.classification);
    const totalResults = outcome.results.length;
    const unvalidated = outcome.results.filter(
      (r) => r.status === 'unsupported' || r.status === 'error',
    );
    const payload: ValidatePayload = {
      specifications: outcome.results.map(({ location, status, issues }) => ({
        location,
        status,
        issues: issues.map(({ message, path }) => ({
          message,
          ...(path ? { path } : {}),
        })),
      })),
    };

    if (this.jsonEnabled()) {
      // Exit 2 always means the Error Document (ADR-0035), so the specifications
      // that could not be validated are named in its message.
      if (exitCode === 2) {
        throw new ThymianBaseError(
          `${unvalidated.length} of ${totalResults} specifications could not be validated: ${unvalidated.map((r) => r.location).join(', ')}.`,
          { name: 'SpecificationValidationError' },
        );
      }

      // Not `this.exit()`: it would end the run before the payload is printed.
      process.exitCode = exitCode;

      return payload;
    }

    for (const result of outcome.results) {
      const icon =
        result.status === 'success'
          ? '✓'
          : result.status === 'failed'
            ? '✖'
            : '⚠';

      ux.stdout(wrapIndented(result.location, `${icon} `).join('\n'));

      if (result.issues.length > 0) {
        for (const issue of result.issues) {
          ux.stdout(
            wrapIndented(
              `${issue.message}${issue.path ? ` (at ${issue.path})` : ''}`,
              '    - ',
            ).join('\n'),
          );
        }
        ux.stdout();
      }
    }

    if (exitCode === 0) {
      ux.stdout('\n' + wrap('All specifications are valid.'));
    } else if (exitCode === 1) {
      ux.stdout(
        '\n' +
          wrap(
            `${outcome.results.filter((r) => r.status === 'failed').length} of ${totalResults} specifications are invalid.`,
          ),
      );
    } else {
      ux.stdout(
        '\n' +
          wrap(
            `${unvalidated.length} of ${totalResults} specifications could not be validated.`,
          ),
      );
    }

    if (exitCode !== 0) {
      this.exit(exitCode);
    }

    return payload;
  }
}
