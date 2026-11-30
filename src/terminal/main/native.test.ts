import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Prompts } from '../../ui/shared/prompts';
import { spawnPty, terminalEnvironment, windowTerminalUi } from './native';

describe('spawnPty', () => {
  it('says whether the program edits its own line, as a shell waiting for a command does', async () => {
    // A home of the test's own, so that the login shell reads none of the user's profile files.
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'pty-')));
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TERM: 'xterm-256color' };
    const options = { cwd: home, columns: 80, rows: 24, env };
    const cat = spawnPty('/bin/cat', [], options);
    const shell = spawnPty('/bin/zsh', ['-l'], options);
    try {
      let edits = false;
      for (let tries = 0; tries < 200 && !edits; tries += 1) {
        edits = await shell.editing();
        if (!edits) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(edits).toBe(true);
      expect(await cat.editing()).toBe(false);
    } finally {
      // Once both have ended, since the shell saves its history in its home as it does.
      const ended = [cat, shell].map(
        (pty) =>
          new Promise<void>((resolve) => {
            pty.onExit(() => {
              resolve();
            });
          }),
      );
      cat.kill();
      shell.kill();
      await Promise.all(ended);
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('terminalEnvironment', () => {
  it('passes the app’s environment on with the terminal’s type and colours, and a UTF-8 locale where it has none', () => {
    const env = terminalEnvironment(
      { PATH: '/usr/bin', HOME: '/Users/me', GONE: undefined },
      'zh-CN',
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/me',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: '3mukon-code',
      LANG: 'zh_CN.UTF-8',
    });
    expect(terminalEnvironment({}, 'en').LANG).toBe('en_US.UTF-8');
    expect(terminalEnvironment({ LANG: 'C' }, 'zh-CN').LANG).toBe('C');
  });
});

describe('windowTerminalUi', () => {
  it('asks before ending a program, Cancel by default', async () => {
    const ask = vi.fn<Prompts['ask']>(() => Promise.resolve('close'));
    const t = (key: string, values?: Record<string, unknown>) =>
      values === undefined ? key : `${key} ${JSON.stringify(values)}`;
    const ui = windowTerminalUi({ menu: vi.fn(), ask }, t as never);
    expect(await ui.confirmEnd('sleep')).toBe(true);
    expect(ask.mock.calls[0]?.[0]).toMatchObject({
      message: 'terminal.close.message {"program":"sleep"}',
      defaultId: 'cancel',
      cancelId: 'cancel',
    });
    ask.mockResolvedValue('cancel');
    expect(await ui.confirmEnd('sleep')).toBe(false);
  });
});
