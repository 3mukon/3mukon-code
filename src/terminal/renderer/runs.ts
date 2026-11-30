import type { TerminalBridge } from '../shared/terminal';

// What a run gives the window: what it prints, and its end, with its exit code, or null where a
// signal ended it or it could not start.
export interface RunListener {
  output(data: string): void;
  exit(code: number | null): void;
}

type RunEvent = { kind: 'output'; data: string } | { kind: 'exit'; code: number | null };

// The most runs whose events wait for their id to be known, and the most events each holds.
const EARLY_RUNS = 64;
const EARLY_EVENTS = 1_000;

// The window's side of the runs (ADR-0046): it starts a run through the bridge and hands each run's
// output and end to the one listener that started it. What a run prints before the bridge has said
// its id waits until it has.
export class RunsClient {
  private readonly listeners = new Map<string, RunListener>();
  private readonly early = new Map<string, RunEvent[]>();

  constructor(private readonly bridge: TerminalBridge) {}

  // Listens to the runs' output and ends; the function returned stops.
  connect(): () => void {
    const output = this.bridge.onRunOutput((id, data) => {
      this.deliver(id, { kind: 'output', data });
    });
    const exit = this.bridge.onRunExit((id, code) => {
      this.deliver(id, { kind: 'exit', code });
    });
    return () => {
      output();
      exit();
    };
  }

  // Starts a run of the script in the folder, with sudo's password where given; stop ends it.
  start(
    cwd: string,
    script: string,
    password: string | undefined,
    listener: RunListener,
  ): { stop(): void } {
    let id: string | undefined;
    let stopped = false;
    this.bridge.run(cwd, script, password).then(
      (run) => {
        id = run;
        this.listeners.set(run, listener);
        const waiting = this.early.get(run) ?? [];
        this.early.delete(run);
        for (const event of waiting) this.deliver(run, event);
        if (stopped) this.bridge.stopRun(run).catch(() => undefined);
      },
      () => {
        listener.exit(null);
      },
    );
    return {
      stop: () => {
        stopped = true;
        if (id !== undefined) this.bridge.stopRun(id).catch(() => undefined);
      },
    };
  }

  private deliver(id: string, event: RunEvent): void {
    const listener = this.listeners.get(id);
    if (listener === undefined) {
      const waiting = this.early.get(id) ?? [];
      if (!this.early.has(id) && this.early.size >= EARLY_RUNS) return;
      if (waiting.length < EARLY_EVENTS) waiting.push(event);
      this.early.set(id, waiting);
      return;
    }
    if (event.kind === 'output') {
      listener.output(event.data);
      return;
    }
    this.listeners.delete(id);
    listener.exit(event.code);
  }
}
