import { describe, expect, it, vi } from 'vitest';
import type { TerminalBridge } from '../shared/terminal';
import { RunsClient } from './runs';

// A bridge whose runs the test drives: it says each run's id when the test lets it.
function fakeBridge() {
  const outputs = new Set<Parameters<TerminalBridge['onRunOutput']>[0]>();
  const exits = new Set<Parameters<TerminalBridge['onRunExit']>[0]>();
  let say: (id: string) => void = () => undefined;
  const stopRun = vi.fn<TerminalBridge['stopRun']>(() => Promise.resolve());
  const run = vi.fn<TerminalBridge['run']>(
    () =>
      new Promise<string>((resolve) => {
        say = resolve;
      }),
  );
  const bridge = {
    run,
    stopRun,
    onRunOutput: (listener: Parameters<TerminalBridge['onRunOutput']>[0]) => {
      outputs.add(listener);
      return () => outputs.delete(listener);
    },
    onRunExit: (listener: Parameters<TerminalBridge['onRunExit']>[0]) => {
      exits.add(listener);
      return () => exits.delete(listener);
    },
  } as unknown as TerminalBridge;
  return {
    bridge,
    run,
    stopRun,
    say: (id: string) => {
      say(id);
    },
    print: (id: string, data: string) => {
      for (const listener of outputs) listener(id, data);
    },
    end: (id: string, code: number | null) => {
      for (const listener of exits) listener(id, code);
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the window’s runs (ADR-0046)', () => {
  it('hands a run’s output to its listener, what came before its id was known first, and then its end', async () => {
    const fake = fakeBridge();
    const client = new RunsClient(fake.bridge);
    client.connect();
    const output = vi.fn();
    const exit = vi.fn();
    client.start('/work', 'echo hi', undefined, { output, exit });
    expect(fake.run).toHaveBeenCalledWith('/work', 'echo hi', undefined);
    fake.print('r1', 'early ');
    fake.say('r1');
    await settle();
    fake.print('r1', 'late');
    fake.print('r2', 'someone else’s');
    fake.end('r1', 0);
    expect(output.mock.calls.map(([data]) => data as string)).toEqual(['early ', 'late']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('stops a run asked to stop before its id was known, once it is', async () => {
    const fake = fakeBridge();
    const client = new RunsClient(fake.bridge);
    client.connect();
    const run = client.start('/work', 'sleep 9', 'secret', {
      output: () => undefined,
      exit: () => undefined,
    });
    expect(fake.run).toHaveBeenCalledWith('/work', 'sleep 9', 'secret');
    run.stop();
    expect(fake.stopRun).not.toHaveBeenCalled();
    fake.say('r1');
    await settle();
    expect(fake.stopRun).toHaveBeenCalledWith('r1');
  });
});
