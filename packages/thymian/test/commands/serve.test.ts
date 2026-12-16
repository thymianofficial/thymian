import { EventEmitter } from 'node:events';
import { join } from 'node:path';

import { Help } from '@oclif/core';
import { captureOutput } from '@oclif/test';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

process.env.OCLIF_TEST_ROOT = join(import.meta.url, '../../..');

const mockState: {
  instance?: unknown;
  closed?: boolean;
} = {};

vi.mock('@thymian/core', async () => {
  const actual = await vi.importActual('@thymian/core');

  class MockThymian {
    emitter = new EventEmitter();

    public ready = vi.fn(async () => undefined);
    public close = vi.fn(async () => {
      mockState.closed = true;
    });
  }

  return {
    ...actual,
    Thymian: MockThymian,
  };
});

import Serve from '../../src/commands/serve.js';
import {
  loadOclifConfig,
  loadThymianOclifConfig,
} from '../support/oclif-config.js';

const oclifConfig = await loadOclifConfig();

describe('serve command', () => {
  let exitSpy: MockInstance<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as () => never);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('starts and print information to user', async () => {
    const { stdout } = await captureOutput(async () => {
      await Serve.run(['--no-autoload'], oclifConfig);
    });

    expect(stdout).toContain(
      'Thymian is now in "serve" mode. Press "q" to exit.',
    );
  });

  it('closes Thymian and exits process if "q" is pressed', async () => {
    await Serve.run(['--no-autoload'], oclifConfig);

    process.stdin.emit('data', Buffer.from('q'));

    await new Promise((r) => setImmediate(r));

    expect(mockState.closed).toBe(true);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('refuses --json with an Error Document naming the websocket proxy and --formatter json', async () => {
    const previousExitCode = process.exitCode;
    const { stdout, error } = await captureOutput(async () => {
      await Serve.run(['--json', '--suppress-feedback'], oclifConfig);
    });
    const exitCode = process.exitCode;
    process.exitCode = previousExitCode;

    expect(error).toBeUndefined();
    expect(exitCode).toBe(2);
    expect(stdout).not.toContain('serve" mode');

    const document = JSON.parse(stdout);
    expect(stdout).toBe(`${JSON.stringify(document, null, 2)}\n`);
    expect(document).toEqual({
      error: {
        name: 'JsonNotSupportedError',
        message: expect.stringContaining('serve has no --json'),
        suggestions: [
          expect.stringContaining('websocket proxy'),
          expect.stringContaining('--formatter json'),
        ],
      },
    });
  });

  it('leaves --json out of its help and says why it has none', async () => {
    const config = await loadThymianOclifConfig();
    const serve = config.findCommand('serve', { must: true });

    const help = new Help(config).formatCommand(serve);

    expect(help).toContain('[--verbose]');
    expect(help).toMatch(/^\s+--verbose\s/m);
    expect(help).not.toContain('[--json]');
    expect(help).not.toMatch(/^\s+--json\s/m);

    expect(Serve.description).toContain('so it has no --json');
    expect(Serve.description).toContain('websocket proxy');
    expect(Serve.description).toContain('--formatter json');
  });

  it.todo(
    'closes Thymian and exits process if exit event is emitted',
    async () => {
      await Serve.run(['--no-autoload'], oclifConfig);

      //mockState.instance?.emitter.emit('core.exit', { code: 5 });

      await new Promise((r) => setImmediate(r));

      expect(mockState.closed).toBe(true);
      expect(exitSpy).toHaveBeenCalledWith(5);
    },
  );

  it('closes Thymian and exits process when SIGINT (Ctrl+C) is pressed', async () => {
    await Serve.run(['--no-autoload'], oclifConfig);

    process.emit('SIGINT');

    await new Promise((r) => setImmediate(r));

    expect(mockState.closed).toBe(true);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
