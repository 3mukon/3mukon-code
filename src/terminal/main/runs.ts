import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';

// Where a run's output goes: the window that started it, while it is there.
export interface RunViewer {
  id: number;
  output(run: string, data: string): void;
  // The script's exit code, or null where a signal ended it or it could not start.
  exit(run: string, code: number | null): void;
}

export type SpawnRun = (
  file: string,
  args: readonly string[],
  options: SpawnOptionsWithoutStdio,
) => ChildProcessWithoutNullStreams;

export interface RunsOptions {
  // The user's login shell.
  shell: string;
  // The environment the terminals' programs get.
  env: Record<string, string>;
  // How long Stop waits after SIGTERM before SIGKILL.
  killAfterMs?: number;
}

interface Running {
  viewer: RunViewer;
  child: ChildProcessWithoutNullStreams;
  ended: Promise<void>;
  kill?: ReturnType<typeof setTimeout>;
}

// The shells whose syntax the blocks' tags name; any other login shell runs them in zsh.
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh']);
// Has every sudo in the script read its password from standard input, without a prompt.
const SUDO_FROM_INPUT = `sudo() { command sudo -S -p '' "$@"; }\n`;

// Scripts a session's shell blocks run without a panel (ADR-0046): through pipes rather than a
// pseudo-terminal, in a folder, in the user's login shell or zsh, as a login shell, in a process group
// of their own. Given sudo's password, the app writes it once to the script's standard input, which
// sudo reads, and keeps it no longer; without one, standard input closes at once. What the script
// prints goes to the window that started it alone, and nothing else reads, keeps or logs it.
export class Runs {
  private readonly running = new Map<string, Running>();

  constructor(
    private readonly spawn: SpawnRun,
    private readonly options: RunsOptions,
  ) {}

  start(viewer: RunViewer, cwd: string, script: string, password?: string): string {
    const id = randomUUID();
    const shell = POSIX_SHELLS.has(basename(this.options.shell)) ? this.options.shell : '/bin/zsh';
    // Its output shows as plain text, so programs are asked for no colour.
    const env: Record<string, string> = { ...this.options.env, TERM: 'dumb', NO_COLOR: '1' };
    delete env.COLORTERM;
    const body = password === undefined ? script : SUDO_FROM_INPUT + script;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawn(shell, ['-l', '-c', body], { cwd, env, detached: true });
    } catch {
      queueMicrotask(() => {
        viewer.exit(id, null);
      });
      return id;
    }
    const ended = new Promise<void>((resolve) => {
      let done = false;
      const finish = (code: number | null) => {
        if (done) return;
        done = true;
        const run = this.running.get(id);
        if (run?.kill !== undefined) clearTimeout(run.kill);
        this.running.delete(id);
        viewer.exit(id, code);
        resolve();
      };
      child.once('close', (code) => {
        finish(typeof code === 'number' ? code : null);
      });
      child.once('error', () => {
        finish(null);
      });
    });
    this.running.set(id, { viewer, child, ended });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (data: string) => {
        viewer.output(id, data);
      });
    }
    child.stdin.on('error', () => undefined);
    if (password === undefined) child.stdin.end();
    else child.stdin.end(`${password}\n`);
    return id;
  }

  // Ends a run of the window's: SIGTERM to its process group, then SIGKILL if it has not ended.
  stop(viewer: RunViewer, id: string): void {
    const run = this.running.get(id);
    if (run?.viewer.id !== viewer.id) return;
    this.end(run);
  }

  // Ends every run of a window that has gone.
  closeViewer(viewerId: number): void {
    for (const run of this.running.values()) {
      if (run.viewer.id === viewerId) this.end(run);
    }
  }

  // Ends every run, as the app quits, and resolves once each has ended (L-0005).
  async closeAll(): Promise<void> {
    const runs = [...this.running.values()];
    for (const run of runs) this.end(run);
    await Promise.all(runs.map((run) => run.ended));
  }

  private end(run: Running): void {
    if (run.kill !== undefined) return;
    signal(run.child, 'SIGTERM');
    run.kill = setTimeout(() => {
      signal(run.child, 'SIGKILL');
    }, this.options.killAfterMs ?? 3_000);
  }
}

// Signals the run's process group, which its own processes share, or the shell where it has none.
function signal(child: ChildProcessWithoutNullStreams, name: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, name);
    else child.kill(name);
  } catch {
    child.kill(name);
  }
}
