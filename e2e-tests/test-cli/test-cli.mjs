#!/usr/bin/env node
// A test-only CLI with controlled output, replayed by the Transcript runner's
// own Scenarios. Every behaviour of the runner shows in what it prints and
// writes here. Not shipped; not a thymian command.
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const [command] = process.argv.slice(2);

switch (command) {
  case 'files': {
    const cwd = process.cwd();
    // In a pseudo-terminal stdin never ends, so it is only read from a pipe.
    const stdin = process.stdin.isTTY
      ? 'a terminal'
      : `${readFileSync(0).length} bytes`;

    console.log(`stdin: ${stdin}, TTY: ${Boolean(process.stdin.isTTY)}`);
    console.log(`root: ${cwd}`);
    console.log(`home: ${homedir()}`);
    console.log('version: 0.0.0-PLACEHOLDER');
    // The version the replay's Binary says it installed, as a release stamps it.
    console.log('installed: 1.2.3-installed');
    console.log(`feedback: ${process.env.THYMIAN_FEEDBACK}`);
    console.log(
      `colour: ${['FORCE_COLOR', 'NO_COLOR', 'CI', 'COLORTERM']
        .map((name) => `${name}=${process.env[name] ?? '(unset)'}`)
        .join(' ')}, TERM=${process.env.TERM ?? '(unset)'}`,
    );
    process.stdout.write('a Windows line ending\r\n');
    console.error('a line on stderr');

    writeFileSync('created.txt', `written in ${cwd}\n`);
    appendFileSync('changed.txt', 'appended by test-cli\n');
    unlinkSync('deleted.txt');

    const now = new Date();
    const reportDir = join(
      '.thymian',
      'reports',
      `${now.toISOString().replace(/[:.]/g, '-')}-${randomBytes(4).toString('hex')}`,
    );
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(
      join(reportDir, 'report.md'),
      `generated ${now.toISOString().slice(0, 16).replace('T', ' ')}\n`,
    );

    process.exitCode = 1;
    break;
  }
  case 'colour': {
    // Raw SGR sequences whether or not stdout is a terminal, so both
    // renderings of colour show in the Transcripts.
    const sgr = (codes, text) => `\x1b[${codes}m${text}\x1b[0m`;
    console.log(
      [
        sgr('31', 'red'),
        sgr('92', 'bright green'),
        sgr('1', 'bold'),
        sgr('2', 'dim'),
        sgr('3', 'italic'),
        sgr('4', 'underline'),
        sgr('1;34', 'bold blue'),
        sgr('38;5;208', '256'),
        sgr('38;2;255;128;0', 'rgb'),
        sgr('41', 'on red'),
      ].join(' '),
    );
    console.log(`a literal [bracket] and ${sgr('36', '[cyan bracket]')}`);
    // Unreset colour reaches to the end of the line.
    console.log(`\x1b[35mmagenta to the end`);
    process.stdout.write('\x1b[0m');
    console.log(`long: ${'0123456789'.repeat(10)} end`);
    console.log('exactly 80 columns, then a line break: '.padEnd(80, '.'));
    console.log('hard wrap, first line');
    console.log('hard wrap, second line');
    console.error(sgr('33', 'a yellow line on stderr'));
    break;
  }
  case 'prompts': {
    // The four prompt kinds, one after another, as a command's setup asks
    // them. What was chosen is printed and written, so each Answer Script's
    // path shows in its Transcript.
    // Without a terminal it asks nothing, so the pipe Modes ignore answers.
    if (!process.stdin.isTTY) {
      const message = 'needs a terminal to ask in';
      if (process.argv.includes('--json')) {
        const error = {
          error: { name: 'NoTerminal', message: `prompts ${message}` },
        };
        process.stdout.write(`${JSON.stringify(error, null, 2)}\n`);
      } else {
        console.error(`prompts: ${message}`);
      }
      process.exitCode = 2;
      break;
    }
    const { checkbox, confirm, input, select } =
      await import('@inquirer/prompts');
    if (!(await confirm({ message: 'Set up a project here?' }))) {
      console.log('Nothing was set up.');
      break;
    }
    const plugins = await checkbox({
      message: 'Which plugins should it load?',
      choices: [
        { value: 'openapi', checked: true },
        { value: 'http-linter' },
        { value: 'reporter' },
      ],
    });
    const format = await select({
      message: 'Which report format?',
      choices: [{ value: 'text' }, { value: 'markdown' }, { value: 'json' }],
    });
    const path = await input({
      message: 'Path of the configuration file',
      default: 'project.yaml',
    });
    writeFileSync(
      path,
      `plugins: [${plugins.join(', ')}]\nformat: ${format}\n`,
    );
    console.log(`Wrote ${path}.`);
    break;
  }
  case 'feedback':
    console.log(`feedback: ${process.env.THYMIAN_FEEDBACK}`);
    break;
  case 'doc': {
    // `doc <kind> <exit> [--json]`: without --json a human line, with it the
    // Command Document `kind` names, well-formed or not.
    const [, kind, exit] = process.argv.slice(2);
    const payload = { kind, items: [1, 2] };
    const error = { error: { name: 'TestError', message: 'it went wrong' } };
    if (!process.argv.includes('--json')) {
      console.log(`doc: ${kind}`);
    } else if (kind === 'payload') {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else if (kind === 'error') {
      process.stdout.write(`${JSON.stringify(error, null, 2)}\n`);
    } else if (kind === 'compact') {
      process.stdout.write(`${JSON.stringify(payload)}\n`);
    } else if (kind === 'two') {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`.repeat(2));
    } else if (kind === 'none') {
      console.error('nothing on stdout');
    }
    process.exitCode = Number(exit);
    break;
  }
  default:
    console.error(`test-cli: unknown command '${command}'`);
    process.exitCode = 2;
}
