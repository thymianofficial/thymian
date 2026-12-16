import {
  type CachedError,
  oclif,
  prompts,
  ThymianBaseCommand,
  wrap,
} from '@thymian/common-cli';
import { ThymianBaseError } from '@thymian/core';
import open from 'open';

import type { Draft, DraftOptions } from '../draft.js';
import { createEmailDraft } from '../email-draft.js';
import { createGithubIssueDraft } from '../github-issue-draft.js';
import type { FeedbackPayload } from '../payloads/feedback.js';

const NOT_INTERACTIVE =
  'thymian feedback needs an interactive terminal, so you can review what it would send. Run it again from a terminal.';

const CHANNELS = ['github', 'email', 'none'] as const;

/** Where an error report or feedback can be sent, or `none`. */
type Channel = (typeof CHANNELS)[number];

/** How the review names a channel's draft, and how that draft is built. */
type ChannelDraft = {
  kind: 'issue' | 'email';
  headingLabel: 'Title' | 'Subject';
  draft(error: CachedError, options: DraftOptions): Draft;
};

/** The draft of the payload, before it is sent or not. */
type PayloadDraft = NonNullable<FeedbackPayload['draft']>;

export class Feedback extends ThymianBaseCommand<typeof Feedback> {
  protected static CONTACT = 'c3VwcG9ydEB0aHltaWFuLmRldg==';

  static override description =
    'Share CLI feedback or report the most recent command error. Without a flag for every input it asks for, it needs an interactive terminal, so you can review what would be sent before anything opens.';

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --report-error --channel github --no-send --json',
    '<%= config.bin %> <%= command.id %> --no-report-error --channel email',
  ];

  static override flags = {
    'report-error': oclif.Flags.boolean({
      description:
        'Report the most recently recorded command error (--report-error) or give feedback instead (--no-report-error). Without it, the command asks when an error is recorded.',
      allowNo: true,
    }),
    channel: oclif.Flags.option({
      options: CHANNELS,
      description:
        'Where to send the error report or the feedback: a GitHub issue, an email, or nowhere. Without it, the command asks.',
    })(),
    'without-stack': oclif.Flags.boolean({
      description: 'Leave the stack trace out of the error report.',
      default: false,
    }),
    send: oclif.Flags.boolean({
      description:
        'Open the draft in the browser or mail client (--send), or only draft it (--no-send). Without it, the command asks before it opens an error report.',
      allowNo: true,
    }),
  };

  private readonly channels: Record<Exclude<Channel, 'none'>, ChannelDraft> = {
    github: {
      kind: 'issue',
      headingLabel: 'Title',
      draft: createGithubIssueDraft,
    },
    email: {
      kind: 'email',
      headingLabel: 'Subject',
      draft: (error, options) =>
        createEmailDraft(this.recipient, error, options),
    },
  };

  /** The support address, kept out of the source as plain text. */
  private get recipient(): string {
    return Buffer.from(Feedback.CONTACT, 'base64').toString('utf-8');
  }

  override shouldSuppressFeedback(): boolean {
    return true;
  }

  /**
   * Whatever fails inside `feedback` — the refusal, Ctrl+C, `open()` — must
   * never overwrite the record the user is about to send.
   */
  protected override shouldWriteErrorRecord(): boolean {
    return false;
  }

  /** Ctrl+C at a prompt: a normal interrupt, not an error. */
  protected override async catch(
    err: oclif.Interfaces.CommandError,
  ): Promise<void> {
    return super.catch(
      err.name === 'ExitPromptError' ? new oclif.Errors.ExitError(130) : err,
    );
  }

  override async run(): Promise<FeedbackPayload> {
    const lastError = await this.errorCache?.read();

    if (!lastError && this.flags['report-error']) {
      throw new ThymianBaseError('No command error is recorded to report.', {
        name: 'NoRecordedErrorError',
        suggestions: [
          'Pass --no-report-error to give feedback instead.',
          'Or run the failing command again, then thymian feedback --report-error.',
        ],
      });
    }

    this.refuseMissingInputs(lastError);

    this.log(wrap('✨ Thank you for your feedback! ✨'));
    this.log();

    const recordedError = lastError
      ? { commandName: lastError.commandName }
      : undefined;

    if (lastError) {
      this.log(
        wrap(
          `${oclif.ux.colorize('yellow', '⚠')} It looks like you encountered an error while running the ${oclif.ux.colorize('cyan', lastError.commandName)} command recently.`,
        ),
      );
      this.log();

      const reportError =
        this.flags['report-error'] ??
        (await prompts.confirm({
          message: 'Do you want to report this error?',
        }));

      if (reportError) {
        return { recordedError, ...(await this.reportError(lastError)) };
      }
    }

    return {
      ...(recordedError ? { recordedError } : {}),
      ...(await this.provideFeedback()),
    };
  }

  /**
   * Every input a prompt would ask for and no flag supplies: under `--json` it
   * ends the run in one error naming all of their flags, and without an
   * interactive terminal in the refusal it always ended in.
   */
  private refuseMissingInputs(lastError: CachedError | undefined): void {
    const reportError = this.flags['report-error'];
    const reporting = lastError !== undefined && reportError !== false;

    const missing = [
      {
        flags: '--report-error or --no-report-error',
        suggestion:
          '--report-error, to report the recorded error, or --no-report-error, to give feedback instead',
        when: lastError !== undefined && reportError === undefined,
      },
      {
        flags: '--channel',
        suggestion: `--channel ${CHANNELS.join('|')}, where to send it`,
        when: this.flags.channel === undefined,
      },
      {
        flags: '--send or --no-send',
        suggestion:
          '--send, to open the error report, or --no-send, to only draft it',
        when:
          reporting &&
          this.flags.channel !== 'none' &&
          this.flags.send === undefined,
      },
    ].filter(({ when }) => when);

    if (missing.length === 0) {
      return;
    }

    if (this.jsonEnabled()) {
      throw new ThymianBaseError(
        `Missing ${missing.map(({ flags }) => flags).join(', ')}: under --json, the command asks nothing.`,
        {
          name: 'MissingInputError',
          suggestions: missing.map(({ suggestion }) => suggestion),
        },
      );
    }

    if (!(process.stdin.isTTY && process.stdout.isTTY)) {
      this.logToStderr(NOT_INTERACTIVE);
      this.exit(2);
    }
  }

  private async reportError(
    error: CachedError,
  ): Promise<Omit<FeedbackPayload, 'recordedError'>> {
    const choices = [
      {
        name: 'Via GitHub',
        description: 'Report the error on GitHub via a new issue.',
        value: 'github',
      },
      {
        name: 'Via Email',
        description: 'Contact the Thymian Core team via Email.',
        value: 'email',
      },
      {
        name: 'Not at all ',
        description: "I don't want to report this error.",
        value: 'none',
      },
    ] as const;

    const channel =
      this.flags.channel ??
      (await prompts.select({
        message: 'How do you want to report this error?',
        choices,
      }));
    this.log();

    if (channel === 'none') {
      return {
        about: 'error',
        channel,
        opened: false,
        recordDeleted: false,
      };
    }

    const { draft, send } = await this.review(channel, error);

    if (!send) {
      return {
        about: 'error',
        channel,
        draft,
        opened: false,
        recordDeleted: false,
      };
    }

    await this.openDraft(draft);
    // Only once the browser or mail client was opened: declining at any step
    // before keeps the record, so it can still be reported later.
    await this.errorCache?.reset();
    oclif.ux.stderr('Deleted the record of the reported error.');

    return {
      about: 'error',
      channel,
      draft,
      opened: true,
      recordDeleted: true,
    };
  }

  /**
   * Show the exact draft the channel would open, until the user sends it or
   * cancels. Leaving the stack out shows the reduced draft again first, so
   * what is confirmed is what is sent. `--without-stack` leaves it out from
   * the start, and `--send` or `--no-send` answers without a prompt.
   *
   * @returns the draft shown last, and whether to send it
   */
  private async review(
    channel: Exclude<Channel, 'none'>,
    error: CachedError,
  ): Promise<{ draft: PayloadDraft; send: boolean }> {
    const { kind, headingLabel, draft: build } = this.channels[channel];
    let withoutStack = this.flags['without-stack'];

    for (;;) {
      const draft = build(error, { withoutStack });
      const shown: PayloadDraft = {
        kind,
        heading: draft.heading,
        body: draft.body,
        stackTrace: !error.stack
          ? 'unavailable'
          : withoutStack
            ? 'left-out'
            : 'included',
        url: draft.url,
      };

      this.log(`This ${kind} draft is what would be sent:`);
      this.log();
      this.log(`${headingLabel}: ${draft.heading}`);
      this.log();
      this.log(draft.body);
      this.log();

      if (this.flags.send !== undefined) {
        return { draft: shown, send: this.flags.send };
      }

      const action = await prompts.select({
        message: `Send this ${kind} draft?`,
        choices: [
          { name: 'Send', value: 'send' },
          ...(withoutStack || !error.stack
            ? []
            : [
                {
                  name: 'Leave the stack trace out',
                  description: 'Show the draft again without the stack trace.',
                  value: 'without-stack',
                },
              ]),
          { name: 'Cancel', description: 'Open nothing.', value: 'cancel' },
        ],
      });
      this.log();

      if (action !== 'without-stack') {
        return { draft: shown, send: action === 'send' };
      }
      withoutStack = true;
    }
  }

  private async provideFeedback(): Promise<
    Omit<FeedbackPayload, 'recordedError'>
  > {
    const choices = [
      {
        name: 'Via GitHub',
        description: 'Open a GitHub issue to provide feedback.',
        value: 'github',
      },
      {
        name: 'Via Email',
        description: 'Contact the Thymian Core team via Email.',
        value: 'email',
      },
      {
        name: 'Not at all ',
        description: "I don't want to give feedback.",
        value: 'none',
      },
    ] as const;

    const channel =
      this.flags.channel ??
      (await prompts.select({
        message: 'How would you like to provide feedback?',
        choices,
      }));

    if (channel === 'none') {
      return {
        about: 'feedback',
        channel,
        opened: false,
        recordDeleted: false,
      };
    }

    const draft = this.feedbackDraft(channel);
    // No review before feedback is opened: the draft holds nothing of the
    // user's yet. `--no-send` still only drafts it.
    const send = this.flags.send ?? true;

    if (send) {
      await this.openDraft(draft);
    } else {
      // Nothing opens, so the draft is shown: it is the result of the run.
      this.log(`This ${draft.kind} draft was not opened: ${draft.url}`);
    }

    return {
      about: 'feedback',
      channel,
      draft,
      opened: send,
      recordDeleted: false,
    };
  }

  private feedbackDraft(channel: Exclude<Channel, 'none'>): PayloadDraft {
    if (channel === 'github') {
      return {
        kind: 'issue',
        url: 'https://github.com/thymianofficial/thymian/issues/new',
      };
    }

    const subject = 'Thymian CLI Feedback';
    const body = `Hi Support Team,\n\nI'd like to provide some feedback regarding the CLI.\n\n[Please enter your message here]\n\nBest regards,\n[Your Name]`;

    return {
      kind: 'email',
      url: `mailto:${this.recipient}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
    };
  }

  /** Open a draft: the side effect, noted on stderr with and without --json. */
  private async openDraft(draft: PayloadDraft): Promise<void> {
    await open(draft.url);
    oclif.ux.stderr(
      draft.kind === 'issue'
        ? 'Opened the issue draft in the browser.'
        : 'Opened the email draft in the mail client.',
    );
  }
}
