import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initI18n } from '../../i18n/renderer/i18n';
import { Message } from './message';
import {
  CommandActionsContext,
  plainOutput,
  usesSudo,
  type CommandActions,
  type CommandRunListener,
} from './shell-block';
import { TimelineActionsContext } from './timeline-actions';

beforeAll(() => {
  initI18n(['en-US']);
});
afterEach(cleanup);

// The page's actions, with each run's listener and stop kept for the test to drive.
function withCommands(children: React.ReactNode) {
  const runs: {
    script: string;
    password: string | undefined;
    listener: CommandRunListener;
    stop: ReturnType<typeof vi.fn>;
  }[] = [];
  const commands = {
    run: vi.fn((script: string, password: string | undefined, listener: CommandRunListener) => {
      const stop = vi.fn();
      runs.push({ script, password, listener, stop });
      return { stop };
    }),
    runInTerminal: vi.fn(),
  } satisfies CommandActions;
  const { unmount } = render(
    <TimelineActionsContext value={{ copyText: vi.fn(), imageMenu: vi.fn() }}>
      <CommandActionsContext value={commands}>{children}</CommandActionsContext>
    </TimelineActionsContext>,
  );
  return { commands, runs, unmount };
}

const block = (language: string, code: string) => `Try this:\n\n\`\`\`${language}\n${code}\n\`\`\``;

describe('a shell block (ADR-0046)', () => {
  it('offers Run and Run in Terminal Panel on the agent’s shell blocks alone', () => {
    withCommands(
      <>
        <Message role="agent" text={block('bash', 'ls')} agent="Codex CLI" />
        <Message role="agent" text={block('python', 'print(1)')} agent="Codex CLI" />
        <Message role="thinking" text={block('sh', 'pwd')} agent="Codex CLI" />
      </>,
    );
    expect(screen.getAllByRole('button', { name: 'Run' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Run in Terminal Panel' })).toHaveLength(1);
  });

  it('runs the script, shows its output as plain text as it comes and how it ended, and stops it', () => {
    const { commands, runs } = withCommands(
      <Message role="agent" text={block('zsh', 'echo hi')} agent="Codex CLI" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(commands.run).toHaveBeenCalledWith('echo hi', undefined, expect.anything());
    expect(screen.getByText('Running')).toBeDefined();
    act(() => {
      runs[0]?.listener.output('\u001b[32mgreeting-out\u001b[0m\n');
    });
    expect(screen.getByText('greeting-out')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(runs[0]?.stop).toHaveBeenCalled();
    act(() => {
      runs[0]?.listener.exit(null);
    });
    expect(screen.getByText('Stopped')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    act(() => {
      runs[1]?.listener.exit(2);
    });
    expect(screen.getByText('Exited with 2')).toBeDefined();
    expect(screen.queryByText('greeting-out')).toBeNull();
  });

  it('ends a run still going when run again, and shows the new run’s output alone', () => {
    const { runs } = withCommands(
      <Message role="agent" text={block('bash', 'sleep 9')} agent="Codex CLI" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(runs[0]?.stop).toHaveBeenCalled();
    act(() => {
      runs[0]?.listener.output('earlier-out\n');
      runs[0]?.listener.exit(null);
      runs[1]?.listener.output('later-out\n');
    });
    expect(screen.queryByText('earlier-out')).toBeNull();
    expect(screen.getByText('later-out')).toBeDefined();
    expect(screen.getByText('Running')).toBeDefined();
  });

  it('ends a run still going before asking for sudo’s password again, and as the page closes', () => {
    const { runs, unmount } = withCommands(
      <Message role="agent" text={block('bash', 'sudo sleep 9')} agent="Codex CLI" />,
    );
    const runWith = (password: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Run' }));
      fireEvent.change(screen.getByLabelText('Password for sudo'), {
        target: { value: password },
      });
      fireEvent.submit(screen.getByLabelText('Password for sudo'));
    };
    runWith('first');
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(runs[0]?.stop).toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('Password for sudo'), { key: 'Escape' });
    act(() => {
      runs[0]?.listener.exit(null);
    });
    expect(screen.queryByText('Stopped')).toBeNull();
    runWith('second');
    unmount();
    expect(runs[1]?.stop).toHaveBeenCalled();
  });

  it('asks for sudo’s password first, gives it to the run alone and clears the field, or cancels', () => {
    const { commands } = withCommands(
      <Message role="agent" text={block('bash', 'sudo softwareupdate -l')} agent="Codex CLI" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(commands.run).not.toHaveBeenCalled();
    const field = screen.getByLabelText('Password for sudo');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByLabelText('Password for sudo')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    fireEvent.change(screen.getByLabelText('Password for sudo'), { target: { value: 'hunter2' } });
    fireEvent.submit(screen.getByLabelText('Password for sudo'));
    expect(commands.run).toHaveBeenCalledWith(
      'sudo softwareupdate -l',
      'hunter2',
      expect.anything(),
    );
    expect(screen.queryByLabelText('Password for sudo')).toBeNull();
    expect(screen.queryByDisplayValue('hunter2')).toBeNull();
  });

  it('hands the script to a terminal panel, with no password field', () => {
    const { commands } = withCommands(
      <Message role="agent" text={block('shell', 'sudo ls /')} agent="Codex CLI" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run in Terminal Panel' }));
    expect(commands.runInTerminal).toHaveBeenCalledWith('sudo ls /');
    expect(screen.queryByLabelText('Password for sudo')).toBeNull();
  });
});

describe('the helpers', () => {
  it('know a script that runs sudo as a command of its own', () => {
    expect(usesSudo('sudo ls')).toBe(true);
    expect(usesSudo('cd /tmp && sudo rm -rf x')).toBe(true);
    expect(usesSudo('echo pseudo; visudo')).toBe(false);
  });

  it('cut control sequences from output, and draw over a line a carriage return sends back', () => {
    expect(plainOutput('\u001b[1;31mred\u001b[0m\r\ndone\rover\u001b]0;title\u0007end')).toBe(
      'red\noverend',
    );
    expect(plainOutput('get 10%\rget 50%\r\u001b[Kget 100%\nok\r')).toBe('get 100%\nok');
  });
});
