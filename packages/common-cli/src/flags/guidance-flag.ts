import { Flags } from '@oclif/core';

/**
 * `--guidance` / `--no-guidance`, a base flag of both Thymian base classes.
 *
 * On by default in every environment, TTY or not: agents and CI need the
 * Guidance most and read stderr without a terminal.
 */
export const guidanceFlag = () =>
  Flags.boolean({
    allowNo: true,
    default: true,
    description:
      'Print Guidance, Next Steps included, to stderr. On by default; --no-guidance turns it off.',
    helpGroup: 'BASE',
  });
