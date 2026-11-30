import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Runs, type RunViewer } from './runs';

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'runs-')));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

// A window that collects what a run prints and how it ends.
function viewer(id = 1) {
  let printed = '';
  let resolveExit: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>((resolve) => {
    resolveExit = resolve;
  });
  const window: RunViewer = {
    id,
    output: (_run, data) => {
      printed += data;
    },
    exit: (_run, code) => {
      resolveExit(code);
    },
  };
  return { window, exited, printed: () => printed };
}

// A home of the test's own, so that the login shell reads none of the user's profile files.
const env = () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: folder });

describe('a run of a shell block (ADR-0046)', () => {
  it('runs the script in the folder, through pipes, and gives its output and exit code to its window', async () => {
    const runs = new Runs(spawn, { shell: '/bin/zsh', env: env() });
    const { window, exited, printed } = viewer();
    runs.start(
      window,
      folder,
      'pwd; echo "term:$TERM color:$NO_COLOR"; [ -t 0 ] || echo piped; exit 3',
    );
    expect(await exited).toBe(3);
    expect(printed()).toContain(folder);
    expect(printed()).toContain('term:dumb color:1');
    expect(printed()).toContain('piped');
  });

  it('gives a sudo in the script the password on its standard input, without a prompt', async () => {
    const runs = new Runs(spawn, { shell: '/bin/zsh', env: env() });
    const { window, exited, printed } = viewer();
    // The function that wraps sudo is what reads the password: a stand-in prints what sudo was given.
    runs.start(
      window,
      folder,
      'type sudo | head -1; command() { shift; read -r secret; echo "args:$* got:$secret"; }; sudo -k whoami',
      'p4ss',
    );
    expect(await exited).toBe(0);
    expect(printed()).toContain('sudo is a shell function');
    expect(printed()).toContain('args:-S -p  -k whoami got:p4ss');
  });

  it('closes standard input at once without a password, and runs a login shell that is not POSIX in zsh', async () => {
    const calls: string[] = [];
    const runs = new Runs(
      (file, args, options) => {
        calls.push(file, ...args);
        return spawn(file, args, options);
      },
      { shell: '/opt/homebrew/bin/fish', env: env() },
    );
    const { window, exited, printed } = viewer();
    runs.start(window, folder, 'read -r line || echo eof');
    expect(await exited).toBe(0);
    expect(printed()).toContain('eof');
    expect(calls.slice(0, 3)).toEqual(['/bin/zsh', '-l', '-c']);
  });

  it('stops a run and what it started, for its own window alone, and ends a window’s runs as it goes', async () => {
    const runs = new Runs(spawn, { shell: '/bin/zsh', env: env(), killAfterMs: 1_000 });
    const mine = viewer(1);
    const id = runs.start(mine.window, folder, 'sleep 30 & wait');
    runs.stop({ ...mine.window, id: 2 }, id);
    const raced = await Promise.race([
      mine.exited,
      new Promise((resolve) => {
        setTimeout(() => {
          resolve('running');
        }, 300);
      }),
    ]);
    expect(raced).toBe('running');
    runs.stop(mine.window, id);
    expect(await mine.exited).toBeNull();
    const other = viewer(3);
    runs.start(other.window, folder, 'sleep 30');
    runs.closeViewer(3);
    expect(await other.exited).toBeNull();
  });

  it('ends every run as the app quits, and waits for each', async () => {
    const runs = new Runs(spawn, { shell: '/bin/zsh', env: env() });
    const exits = vi.fn();
    runs.start({ id: 1, output: () => undefined, exit: exits }, folder, 'sleep 30');
    await runs.closeAll();
    expect(exits).toHaveBeenCalledWith(expect.any(String), null);
  });
});
