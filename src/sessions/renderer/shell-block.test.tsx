import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initI18n } from '../../i18n/renderer/i18n';
import { Message } from './message';
import {
  CommandActionsContext,
  lineCount,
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

  it('runs the script and folds its output beneath the block, with how the run stands and how many lines it printed, which opens and folds again', () => {
    const { commands, runs } = withCommands(
      <Message role="agent" text={block('zsh', 'echo hi')} agent="Codex CLI" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(commands.run).toHaveBeenCalledWith('echo hi', undefined, expect.anything());
    const line = screen.getByRole('button', { name: /^Output/ });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(line.textContent).toContain('Running');
    act(() => {
      runs[0]?.listener.output('\u001b[32mgreeting-out\u001b[0m\nsecond\n');
    });
    expect(line.textContent).toContain('2 lines');
    expect(screen.queryByText(/greeting-out/)).toBeNull();
    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/greeting-out/).textContent).toBe('greeting-out\nsecond\n');
    fireEvent.click(line);
    expect(screen.queryByText(/greeting-out/)).toBeNull();
    act(() => {
      runs[0]?.listener.exit(0);
    });
    expect(line.textContent).toContain('Exited with 0');
  });

  it('turns Run into Stop while a run goes, and back once it ends; running again replaces the output, kept open as left', () => {
    const { runs } = withCommands(
      <Message role="agent" text={block('bash', 'sleep 9')} agent="Codex CLI" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Output/ }));
    act(() => {
      runs[0]?.listener.output('earlier-out\n');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(runs[0]?.stop).toHaveBeenCalled();
    act(() => {
      runs[0]?.listener.exit(null);
    });
    expect(screen.getByRole('button', { name: /^Output/ }).textContent).toContain('Stopped');
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    act(() => {
      runs[1]?.listener.output('later-out\n');
      runs[1]?.listener.exit(2);
    });
    expect(screen.queryByText(/earlier-out/)).toBeNull();
    expect(screen.getByText(/later-out/)).toBeDefined();
    expect(screen.getByRole('button', { name: /^Output/ }).textContent).toContain('Exited with 2');
  });

  it('says so where a run printed nothing, and ends a run still going as the page closes', () => {
    const { runs, unmount } = withCommands(
      <Message role="agent" text={block('bash', 'true')} agent="Codex CLI" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    act(() => {
      runs[0]?.listener.exit(0);
    });
    fireEvent.click(screen.getByRole('button', { name: /^Output/ }));
    expect(screen.getByText('No output')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    unmount();
    expect(runs[1]?.stop).toHaveBeenCalled();
  });

  it('asks for sudo’s password on a line beneath the block first, gives it to the run alone and clears the field, or cancels', () => {
    const { commands } = withCommands(
      <Message role="agent" text={block('bash', 'sudo softwareupdate -l')} agent="Codex CLI" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(commands.run).not.toHaveBeenCalled();
    const field = screen.getByLabelText('Password for sudo');
    expect(screen.getAllByRole('button', { name: 'Run' }).at(-1)?.hasAttribute('disabled')).toBe(
      true,
    );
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

  it('count the lines of output, a last one that no newline has ended included', () => {
    expect(lineCount('')).toBe(0);
    expect(lineCount('one\n')).toBe(1);
    expect(lineCount('one\ntwo')).toBe(2);
    expect(lineCount('one\ntwo\n')).toBe(2);
  });
});
