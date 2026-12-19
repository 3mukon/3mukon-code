import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initI18n } from '../../i18n/renderer/i18n';
import type { FileChange } from '../shared/events';
import { applyEvent, initialSessionState, type ToolItem } from '../shared/session-state';
import { FileChangeEntry, ToolCall } from './tool-call';

beforeAll(() => {
  initI18n(['en-US']);
});
afterEach(cleanup);

function tool(fields: Partial<ToolItem>): ToolItem {
  return {
    type: 'tool',
    id: 't1',
    kind: 'other',
    title: '',
    status: 'completed',
    output: '',
    changes: [],
    ...fields,
  };
}

function change(path: string, diff: string, fields: Partial<FileChange> = {}): FileChange {
  return { id: path, path, kind: 'update', diff, ...fields };
}

// What an opened entry shows.
function bodyOf(line: HTMLElement): HTMLElement {
  const body = document.getElementById(line.getAttribute('aria-controls') ?? '');
  if (body === null) throw new Error('The entry shows nothing opened.');
  return body;
}

const edit = '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n';

describe('ToolCall', () => {
  it('shows a command’s call as one line, which opens on its command and output', () => {
    render(
      <ToolCall
        item={tool({
          kind: 'execute',
          title: 'Run the tests',
          command: 'pnpm test',
          output: 'ok 1\nok 2',
        })}
      />,
    );
    const line = screen.getByRole('button', { name: /Run the tests/ });
    // VoiceOver hears the kind and the state with the title.
    expect(line.textContent).toBe('Run:Run the testsDone');
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('ok 1', { exact: false })).toBeNull();
    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(bodyOf(line).textContent).toBe('$ pnpm test\nok 1\nok 2');
    fireEvent.click(line);
    expect(screen.queryByText('ok 1', { exact: false })).toBeNull();
  });

  it('colours the icon by the state, brightens a running call, and marks a failed one', () => {
    const { container, rerender } = render(
      <ToolCall item={tool({ kind: 'read', title: 'src/a.ts', status: 'running' })} />,
    );
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('text-run');
    expect(screen.getByText('src/a.ts').className).toContain('text-ink');
    // Without output, there is nothing to open.
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<ToolCall item={tool({ kind: 'read', title: 'src/a.ts', status: 'failed' })} />);
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('text-del');
    expect(screen.getByText('src/a.ts').className).toContain('text-del');
    expect(screen.getByText('Failed')).toBeDefined();
  });

  it('shows an edit of one file with the file’s counts, and opened, its diff without the path again', () => {
    render(
      <ToolCall
        item={tool({
          kind: 'edit',
          title: 'src/a.ts',
          output: 'The file was updated.',
          changes: [change('src/a.ts', edit)],
        })}
      />,
    );
    const line = screen.getByRole('button', { name: /src\/a\.ts/ });
    expect(line.textContent).toContain('+1−1');
    fireEvent.click(line);
    expect(screen.getAllByText('src/a.ts')).toHaveLength(1);
    expect(screen.getByText('new').className).toContain('bg-add/10');
    // The diff takes the place of the tool's own report.
    expect(screen.queryByText('The file was updated.')).toBeNull();
  });

  it('shows an edit of several files with their total, and opened, each file above its diff', () => {
    render(
      <ToolCall
        item={tool({
          kind: 'edit',
          title: 'src/a.ts, src/b.ts',
          changes: [
            change('src/a.ts', edit),
            change('src/b.ts', '--- /dev/null\n+++ b/src/b.ts\n@@ -0,0 +1,2 @@\n+x\n+y\n', {
              kind: 'add',
            }),
          ],
        })}
      />,
    );
    const line = screen.getByRole('button', { name: /src\/a\.ts, src\/b\.ts/ });
    expect(line.textContent).toContain('+3−1');
    fireEvent.click(line);
    const body = within(bodyOf(line));
    expect(body.getByText('src/b.ts').parentElement?.textContent).toBe('src/b.ts+2−0');
    expect(body.getByText('src/a.ts')).toBeDefined();
  });

  it('opens on the images a call returned', () => {
    render(
      <ToolCall
        item={tool({
          kind: 'read',
          title: 'shot.png',
          images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }],
        })}
      />,
    );
    const line = screen.getByRole('button', { name: /shot\.png/ });
    fireEvent.click(line);
    expect(within(bodyOf(line)).getByRole('button', { name: 'Image 1' })).toBeDefined();
  });

  it('names a moved file by both its paths, and a call without a title by its command or kind', () => {
    const { rerender } = render(
      <ToolCall
        item={tool({
          kind: 'edit',
          changes: [change('a.ts', edit, { kind: 'move', newPath: 'b.ts' })],
        })}
      />,
    );
    expect(screen.getByText('a.ts → b.ts')).toBeDefined();
    rerender(<ToolCall item={tool({ kind: 'execute', command: 'ls' })} />);
    expect(screen.getByText('ls')).toBeDefined();
    rerender(<ToolCall item={tool({ kind: 'fetch' })} />);
    expect(screen.getByText('Fetch', { selector: '.truncate' })).toBeDefined();
  });
});

describe('ToolCall’s native actions', () => {
  it('keeps a native action’s icon through status updates and never guesses it from a title', () => {
    const running = applyEvent(initialSessionState(), {
      type: 'tool',
      id: 'w',
      kind: 'other',
      action: 'wait',
      title: 'wait',
      status: 'running',
    });
    const ended = applyEvent(running, { type: 'tool', id: 'w', status: 'failed' });
    const [waiting] = running.timeline;
    const [failed] = ended.timeline;
    if (waiting?.type !== 'tool' || failed?.type !== 'tool') throw new Error('Missing call');
    const { container, rerender } = render(<ToolCall item={waiting} />);
    expect(container.querySelector('svg.lucide-hourglass.text-run')).toBeTruthy();
    rerender(<ToolCall item={failed} />);
    expect(container.querySelector('svg.lucide-hourglass.text-del')).toBeTruthy();
    rerender(<ToolCall item={tool({ title: 'wait' })} />);
    expect(container.querySelector('svg.lucide-wrench')).toBeTruthy();
  });

  it.each([
    ['start-agent', 'git-branch-plus'],
    ['message-agent', 'send'],
    ['resume-agent', 'play'],
    ['close-agent', 'circle-stop'],
    ['follow-up', 'list-plus'],
    ['interrupt-agent', 'circle-pause'],
    ['list-agents', 'list-tree'],
    ['agent-started', 'bot'],
    ['agent-interacted', 'messages-square'],
    ['agent-interrupted', 'octagon-pause'],
    ['agent-completed', 'circle-check'],
  ] as const)('marks %s with its own decorative icon', (action, icon) => {
    const { container } = render(<ToolCall item={tool({ action, title: 'Activity' })} />);
    expect(container.querySelector('svg')?.classList.contains(`lucide-${icon}`)).toBe(true);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText('Activity')).toBeDefined();
    if (action === 'agent-interrupted') {
      expect(screen.getByText('Interrupted')).toBeDefined();
      expect(container.querySelector('svg.text-wait')).toBeTruthy();
    }
  });
});

describe('ToolCall’s MCP calls', () => {
  // The line's words, which the title's span holds.
  const line = () => document.querySelector('.truncate')?.textContent;

  it('names a call of the app’s own tools in the app’s words, with what it acted on, never by the provider’s name for it', () => {
    const { rerender } = render(
      <ToolCall
        item={tool({
          title: 'mcp__3mukon-code__message_send',
          output: 'Sent to Lead (s1): Tests pass',
          mcp: {
            server: '3mukon-code',
            tool: 'message_send',
            app: true,
            subject: 'Tests pass',
          },
        })}
      />,
    );
    expect(line()).toBe('Sent a message to an inbox: Tests pass');
    expect(screen.getByText('Tests pass').className).toContain('text-[12px]');
    expect(screen.queryByText(/mcp__/)).toBeNull();
    // Opened, the entry shows what the tool answered.
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('Sent to Lead (s1): Tests pass')).toBeDefined();
    rerender(
      <ToolCall
        item={tool({
          title: '3mukon-code: message_read',
          mcp: {
            server: '3mukon-code',
            tool: 'message_read',
            app: true,
            action: 'message_read_inbox',
          },
        })}
      />,
    );
    expect(line()).toBe('Listed the inbox');
    rerender(
      <ToolCall
        item={tool({
          title: 'sanmukon-code__a_tool_to_come',
          mcp: { server: '3mukon-code', tool: 'a_tool_to_come', app: true },
        })}
      />,
    );
    expect(line()).toBe('a tool to come');
  });

  it('marks a call of the app’s browser and computer tools from the start as the app’s record of it will be', () => {
    const icon = () => document.querySelector('svg')?.getAttribute('class') ?? '';
    const named = () => document.querySelector('.sr-only')?.textContent;
    const call = (name: string, clicks = false) => (
      <ToolCall
        item={tool({
          title: `mcp__3mukon-code__${name}`,
          status: 'running',
          mcp: {
            server: '3mukon-code',
            tool: name,
            app: true,
            ...(clicks ? { clicks: true as const } : {}),
          },
        })}
      />
    );
    const { rerender } = render(call('browser_open'));
    expect(icon()).toContain('lucide-globe');
    expect(icon()).toContain('text-run');
    expect(named()).toBe('Browser:');
    expect(line()).toBe('Opened a tab');
    rerender(call('browser_act', true));
    expect(icon()).toContain('lucide-mouse-pointer-2');
    rerender(call('computer_observe'));
    expect(icon()).toContain('lucide-monitor');
    expect(named()).toBe('Computer use:');
    rerender(call('computer_act', true));
    expect(icon()).toContain('lucide-mouse-pointer-2');
    // The app's other tools have icons of their own, and are still named as tools.
    rerender(call('message_send'));
    expect(icon()).toContain('lucide-send');
    expect(named()).toBe('Tool:');
  });

  it('gives the app’s other tools icons of what they do, another server’s tools a plug, and other calls their kind’s', () => {
    const icon = () => document.querySelector('svg')?.getAttribute('class') ?? '';
    const call = (mcp?: ToolItem['mcp']) => (
      <ToolCall item={tool({ title: 'a call', ...(mcp === undefined ? {} : { mcp }) })} />
    );
    const app = (name: string, action?: string) =>
      call({
        server: '3mukon-code',
        tool: name,
        app: true,
        ...(action === undefined ? {} : { action }),
      });
    const { rerender } = render(app('provider_list'));
    expect(icon()).toContain('lucide-cpu');
    rerender(app('session_start'));
    expect(icon()).toContain('lucide-git-branch-plus');
    rerender(app('message_read'));
    expect(icon()).toContain('lucide-mail-open');
    rerender(app('message_read', 'message_read_inbox'));
    expect(icon()).toContain('lucide-inbox');
    rerender(app('panel_present'));
    expect(icon()).toContain('lucide-panel-right-open');
    // A tool of the app's that has none yet keeps its kind's.
    rerender(app('a_tool_to_come'));
    expect(icon()).toContain('lucide-wrench');
    rerender(call({ server: 'github', tool: 'create_issue' }));
    expect(icon()).toContain('lucide-plug');
    rerender(call());
    expect(icon()).toContain('lucide-wrench');
  });

  it('names another server’s tool by the server and the tool’s name in words', () => {
    render(
      <ToolCall
        item={tool({
          title: 'mcp__github__create_issue',
          mcp: { server: 'github', tool: 'create_issue' },
        })}
      />,
    );
    expect(line()).toBe('github · create issue');
  });
});

describe('FileChangeEntry', () => {
  it('shows a change no tool call made as an entry of its own, which opens on its diff', () => {
    render(<FileChangeEntry change={change('src/a.ts', edit)} />);
    const line = screen.getByRole('button', { name: /src\/a\.ts/ });
    expect(line.textContent).toBe('Edit:src/a.ts+1−1Done');
    fireEvent.click(line);
    expect(screen.getByText('old').className).toContain('bg-del/10');
  });
});
