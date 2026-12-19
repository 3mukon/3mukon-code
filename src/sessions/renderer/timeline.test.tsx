import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initI18n, switchLanguage } from '../../i18n/renderer/i18n';
import {
  applyEvent,
  initialSessionState,
  type SessionState,
  type TimelineItem,
} from '../shared/session-state';
import * as diffs from './diff-view';
import { Timeline } from './timeline';

beforeAll(() => {
  initI18n(['en-US']);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Timeline', () => {
  it('keeps unchanged file entries while a reply streams, and updates a file when its diff changes', () => {
    const counts = vi.spyOn(diffs, 'linesChanged');
    const history: TimelineItem[] = Array.from({ length: 50 }, (_, index) => ({
      type: 'file-change',
      change: {
        id: `f${String(index)}`,
        path: `src/file-${String(index)}.ts`,
        kind: 'update',
        diff: '--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new\n',
      },
    }));
    const state = (text: string, items = history): SessionState => ({
      ...initialSessionState(),
      timeline: [...items, { type: 'message', id: 'reply', role: 'agent', text }],
    });
    const { rerender } = render(<Timeline state={state('Reading')} agent="Codex" />);
    expect(counts).toHaveBeenCalledTimes(50);
    rerender(<Timeline state={state('Reading the files')} agent="Codex" />);
    expect(screen.getByText('Reading the files')).toBeDefined();
    expect(counts).toHaveBeenCalledTimes(50);
    // A request renderer made afresh, as the app makes one each time it renders the page, renders no
    // entry but the requests again.
    for (let pass = 0; pass < 2; pass += 1) {
      rerender(
        <Timeline state={state('Reading the files')} agent="Codex" renderRequest={() => null} />,
      );
    }
    expect(counts).toHaveBeenCalledTimes(50);

    const changed: TimelineItem = {
      type: 'file-change',
      change: {
        id: 'f0',
        path: 'src/file-0.ts',
        kind: 'update',
        diff: '--- a/file\n+++ b/file\n@@ -1 +1,2 @@\n-old\n+new\n+more\n',
      },
    };
    rerender(
      <Timeline state={state('Reading the files', [changed, ...history.slice(1)])} agent="Codex" />,
    );
    expect(counts).toHaveBeenCalledTimes(51);
    expect(screen.getByRole('button', { name: /src\/file-0\.ts/ }).textContent).toContain('+2−1');
  });

  it('shows the prompt, the agent’s Markdown, tool calls and changes as entries, requests, errors and tasks', () => {
    const state: SessionState = {
      ...initialSessionState(),
      timeline: [
        { type: 'message', id: 'm1', role: 'user', text: 'Fix the build' },
        { type: 'message', id: 'm2', role: 'thinking', text: 'Looking at the logs' },
        {
          type: 'tool',
          id: 't1',
          kind: 'execute',
          title: '',
          status: 'failed',
          command: 'pnpm test',
          output: '',
          changes: [],
        },
        {
          type: 'file-change',
          change: {
            id: 'f1',
            path: 'src/a.ts',
            kind: 'update',
            diff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more\n',
          },
        },
        {
          type: 'approval',
          request: {
            id: 'r1',
            action: 'command',
            canAllowForSession: false,
            denyByDefault: false,
            requestedAt: 0,
          },
        },
        { type: 'error' },
        { type: 'message', id: 'm3', role: 'agent', text: 'See [the docs](https://example.com).' },
      ],
      tasks: [
        { text: 'Read the logs', status: 'completed' },
        { text: 'Fix the test', status: 'in_progress' },
      ],
    };
    render(
      <Timeline
        state={state}
        agent="Claude Code"
        renderRequest={(item, place) => (
          <p>{`${item.type} ${item.request.id}${place.oldestWaiting ? ' oldest' : ''}`}</p>
        )}
      />,
    );
    // The user's message at the right and the agent's at the left, both filled and without an outline,
    // each named for VoiceOver.
    const prompt = screen.getByText('Fix the build').closest('.rounded-lg');
    expect(prompt?.className).toContain('paper-bubble');
    expect(prompt?.querySelector('[class~="border"]')).toBeNull();
    expect(prompt?.parentElement?.className).toContain('justify-end');
    expect(prompt?.parentElement?.firstElementChild?.textContent).toBe('You:');
    const reply = screen.getByRole('link', { name: 'the docs' }).closest('.rounded-lg');
    expect(reply?.className).toContain('paper-bubble');
    expect(reply?.querySelector('[class~="border"]')).toBeNull();
    expect(reply?.parentElement?.className).toContain('justify-start');
    expect(reply?.parentElement?.firstElementChild?.textContent).toBe('Claude Code:');
    expect(screen.getByText('Looking at the logs').closest('.text-faint')).not.toBeNull();
    expect(screen.getByText('pnpm test').className).toContain('text-del');
    expect(screen.getByText('Failed')).toBeDefined();
    const change = screen.getByRole('button', { name: /src\/a\.ts/ });
    expect(change.textContent).toContain('+2−1');
    // A request shows as the page's composer renders it.
    screen.getByText('approval r1 oldest');
    expect(screen.getByText('The turn failed.')).toBeDefined();
    expect(screen.getByRole('link', { name: 'the docs' }).getAttribute('href')).toBe(
      'https://example.com',
    );
    expect(screen.getByText('Read the logs').parentElement?.className).toContain('line-through');
    expect(screen.getByText('Fix the test').parentElement?.className).toContain('text-ink');
    expect(screen.queryByText('Working')).toBeNull();
  });

  it('shows what waits on the user apart from the provider after the activity’s items, before the tasks and Working', () => {
    const state: SessionState = {
      ...initialSessionState(),
      turnRunning: true,
      timeline: [{ type: 'message', id: 'm1', role: 'agent', text: 'Opening the inbox' }],
      tasks: [{ text: 'Read the invoices', status: 'in_progress' }],
    };
    render(
      <Timeline state={state} agent="Codex" hostRequests={<p>Work on mail.example.com?</p>} />,
    );
    const order = [
      screen.getByText('Opening the inbox'),
      screen.getByText('Work on mail.example.com?'),
      screen.getByText('Read the invoices'),
      screen.getByText('Working'),
    ];
    for (const [index, element] of order.entries()) {
      const next = order[index + 1];
      if (next === undefined) break;
      expect(element.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('shows a message on its way after the activity, and Working, while the session starts or resumes', () => {
    const { rerender } = render(
      <Timeline state={null} pending={{ text: 'Hello', images: [] }} agent="Codex CLI" />,
    );
    expect(screen.getByText('Hello')).toBeDefined();
    expect(screen.getByText('Working')).toBeDefined();
    const past: SessionState = {
      ...initialSessionState(),
      closed: true,
      timeline: [{ type: 'message', id: 'm1', role: 'user', text: 'Earlier' }],
    };
    rerender(<Timeline state={past} pending={{ text: 'Again', images: [] }} agent="Codex CLI" />);
    const earlier = screen.getByText('Earlier');
    expect(
      earlier.compareDocumentPosition(screen.getByText('Again')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // A session that is not running says nothing of its own: the next message resumes it.
    rerender(<Timeline state={past} agent="Codex CLI" />);
    expect(screen.queryByText('Working')).toBeNull();
    expect(screen.queryByText(/ended/)).toBeNull();
  });

  it('says under Working which retry the provider makes, of how many, and why, while it retries', () => {
    const reason = 'API error (status 500 Internal Server Error): Service temporarily unavailable';
    const state: SessionState = {
      ...initialSessionState(),
      turnRunning: true,
      retrying: { attempt: 3, maxRetries: 15, reason },
    };
    const { rerender } = render(<Timeline state={state} agent="Grok Build" />);
    const notice = screen.getByText(`Retrying, attempt 3 of 15: ${reason}`);
    expect(
      screen.getByText('Working').compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // A long reason shows on three lines at most, and whole in the tooltip.
    expect(notice.className).toContain('line-clamp-3');
    expect(notice.getAttribute('title')).toBe(reason);
    // A provider that says neither the most it makes nor why.
    rerender(<Timeline state={{ ...state, retrying: { attempt: 2 } }} agent="Codex CLI" />);
    expect(screen.getByText('Retrying, attempt 2').hasAttribute('title')).toBe(false);
    // Nothing of it while no turn runs.
    rerender(<Timeline state={{ ...state, turnRunning: false }} agent="Grok Build" />);
    expect(screen.queryByText(/Retrying/)).toBeNull();
  });

  it('says which retry the provider makes in Simplified Chinese too', async () => {
    const state: SessionState = {
      ...initialSessionState(),
      turnRunning: true,
      retrying: { attempt: 2, maxRetries: 10, reason: '529 overloaded' },
    };
    await act(async () => {
      switchLanguage(['zh-Hans']);
      await Promise.resolve();
    });
    try {
      render(<Timeline state={state} agent="Claude Code" />);
      expect(screen.getByText('正在重试，第 2 次，共 10 次：529 overloaded')).toBeDefined();
    } finally {
      await act(async () => {
        switchLanguage(['en-US']);
        await Promise.resolve();
      });
    }
  });

  it('shows the new messages the agent was told of as the app’s, by their senders and summaries', () => {
    const state: SessionState = {
      ...initialSessionState(),
      timeline: [
        {
          type: 'inbox',
          notices: [
            {
              id: 'n1',
              from: 'c',
              fromTitle: 'Write the tests',
              summary: 'Tests pass',
              sentAt: 1,
              status: 'queued',
            },
            { id: 'n2', from: 'd', fromTitle: 'Review', summary: 'Two findings', sentAt: 2 },
            {
              id: 'n3',
              from: 'd',
              fromTitle: 'Review',
              summary: 'Details inside',
              sentAt: 3,
              status: 'read',
            },
          ],
        },
      ],
    };
    render(<Timeline state={state} agent="Claude Code" />);
    const notices = screen.getByRole('list', { name: 'New messages from other sessions' });
    // How far each has come is said only to VoiceOver, and to the pointer over its icon.
    expect(
      within(notices)
        .getAllByRole('listitem')
        .map((row) => row.textContent),
    ).toEqual([
      'Message from Write the tests: Tests pass Waiting to reach the agent',
      'Message from Review: Two findings Summary delivered to the agent',
      'Message from Review: Details inside Message body opened by the agent',
    ]);
    expect(
      Array.from(notices.querySelectorAll('.sr-only'), (words) => words.textContent.trim()),
    ).toEqual([
      'Waiting to reach the agent',
      'Summary delivered to the agent',
      'Message body opened by the agent',
    ]);
    // Its icon shows it: in the colour of what waits, then at rest, and opened once read.
    const icons = Array.from(notices.querySelectorAll('li > span[title]'), (sign) => ({
      title: sign.getAttribute('title'),
      icon: sign.querySelector('svg')?.getAttribute('class') ?? '',
    }));
    expect(icons.map(({ title }) => title)).toEqual([
      'Waiting to reach the agent',
      'Summary delivered to the agent',
      'Message body opened by the agent',
    ]);
    expect(icons[0]?.icon).toMatch(/lucide-inbox .*text-wait/);
    expect(icons[1]?.icon).toContain('lucide-inbox');
    expect(icons[1]?.icon).not.toContain('text-wait');
    expect(icons[2]?.icon).toContain('lucide-mail-open');
  });

  it.each([false, true])(
    'continues below the same inbox row, including after an idle wake (%s)',
    (wake) => {
      const notice = {
        id: 'n1',
        from: 'review',
        fromTitle: 'Reviewer',
        summary: 'Ready',
        sentAt: 1,
      };
      let state = applyEvent(initialSessionState(), { type: 'turn-started' });
      state = applyEvent(state, {
        type: 'message',
        role: 'agent',
        id: 'before',
        text: 'First reply',
      });
      state = applyEvent(state, { type: 'inbox', notices: [{ ...notice, status: 'queued' }] });
      const { rerender } = render(<Timeline state={state} agent="Agent" />);
      const item = screen.getByRole('listitem');
      expect(item.textContent).toContain('Waiting to reach the agent');
      if (wake) {
        state = applyEvent(state, { type: 'turn-ended', outcome: 'completed' });
        rerender(<Timeline state={state} agent="Agent" />);
        expect(screen.queryByText('Working')).toBeNull();
        state = applyEvent(state, { type: 'turn-started' });
      }
      state = applyEvent(state, { type: 'inbox', notices: [{ ...notice, status: 'told' }] });
      state = applyEvent(state, {
        type: 'message',
        role: 'agent',
        id: 'after',
        text: 'Continued reply',
      });
      rerender(<Timeline state={state} agent="Agent" />);
      expect(screen.getByRole('listitem')).toBe(item);
      expect(item.textContent).toContain('Summary delivered to the agent');
      expect(
        item.compareDocumentPosition(screen.getByText('Continued reply')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(screen.getAllByText('Working')).toHaveLength(1);
      expect(screen.queryByRole('separator')).toBeNull();
    },
  );

  it('shows the app’s report on a child as the app’s, naming the child it reports on', () => {
    const state: SessionState = {
      ...initialSessionState(),
      timeline: [
        {
          type: 'inbox',
          notices: [
            {
              id: 'n1',
              from: 'c',
              fromTitle: 'Review',
              summary: 'A turn of your child session “Review” ended in an error.',
              sentAt: 1,
              report: 'failed',
            },
          ],
        },
      ],
    };
    const { rerender } = render(<Timeline state={state} agent="Claude Code" />);
    const notices = screen.getByRole('list', { name: 'New messages from other sessions' });
    expect(notices.textContent).toBe(
      'The app’s report on Review: A turn of your child session “Review” ended in an error. Summary delivered to the agent',
    );
    // An icon of what it reports, in the colour of a failed call, which shows in the colour of what
    // waits until the agent has been told of it.
    const icon = () =>
      screen
        .getByRole('list', { name: 'New messages from other sessions' })
        .querySelector('svg')
        ?.getAttribute('class') ?? '';
    expect(icon()).toContain('lucide-circle-alert');
    expect(icon()).toContain('text-del');
    const [row] = state.timeline;
    if (row?.type !== 'inbox') throw new Error('Missing inbox row');
    const waiting = row.notices.map((notice) => ({ ...notice, status: 'queued' as const }));
    rerender(
      <Timeline
        state={{ ...state, timeline: [{ type: 'inbox', notices: waiting }] }}
        agent="Claude Code"
      />,
    );
    expect(icon()).toContain('lucide-circle-alert');
    expect(icon()).toContain('text-wait');
    expect(icon()).not.toContain('text-del');
  });

  it('names a child’s first message as its parent’s, and the user’s later ones as theirs', () => {
    const state: SessionState = {
      ...initialSessionState(),
      timeline: [
        { type: 'message', id: 'u1', role: 'user', text: 'Write the tests' },
        { type: 'message', id: 'a1', role: 'agent', text: 'On it' },
        { type: 'message', id: 'u2', role: 'user', text: 'Also the lint' },
      ],
    };
    render(<Timeline state={state} agent="Codex" firstFrom="Lead" />);
    expect(screen.getByText('From Lead')).toBeDefined();
    expect(screen.getByText('Lead:')).toBeDefined();
    expect(screen.getAllByText('You:')).toHaveLength(1);
  });

  it('leaves raw HTML in an agent’s message out', () => {
    const state: SessionState = {
      ...initialSessionState(),
      timeline: [
        { type: 'message', id: 'm1', role: 'agent', text: 'Hi <img src=x onerror=alert(1)>' },
      ],
    };
    const { container } = render(<Timeline state={state} agent="Claude Code" />);
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows what whoever composes the page gives under a tool call, by the call’s id', () => {
    const state: SessionState = {
      ...initialSessionState(),
      timeline: [
        {
          type: 'tool',
          id: 't1',
          kind: 'other',
          title: 'Present',
          status: 'completed',
          output: '',
          changes: [],
        },
        {
          type: 'tool',
          id: 't2',
          kind: 'other',
          title: 'List',
          status: 'completed',
          output: '',
          changes: [],
        },
      ],
    };
    const { rerender } = render(
      <Timeline
        state={state}
        agent="Codex"
        renderToolExtra={(id) => (id === 't1' ? <span>Shown under t1</span> : null)}
      />,
    );
    expect(screen.getAllByText('Shown under t1')).toHaveLength(1);
    rerender(
      <Timeline
        state={state}
        agent="Codex"
        renderToolExtra={() => <span>Shown under each</span>}
      />,
    );
    expect(screen.getAllByText('Shown under each')).toHaveLength(2);
    // In place of a call's own entry, what whoever composes the page gives for it; undefined keeps
    // the entry.
    rerender(
      <Timeline
        state={state}
        agent="Codex"
        renderToolCall={(item) => (item.id === 't1' ? <span>In place of t1</span> : undefined)}
      />,
    );
    expect(screen.getByText('In place of t1')).toBeDefined();
    expect(screen.queryByText('Present')).toBeNull();
    expect(screen.getByText('List')).toBeDefined();
  });
});

describe('folded tool calls', () => {
  const call = (id: string, status: 'completed' | 'failed' = 'completed'): TimelineItem => ({
    type: 'tool',
    id,
    kind: 'execute',
    title: `npm run ${id}`,
    status,
    output: '',
    changes: [],
  });
  const message = (
    id: string,
    role: 'user' | 'agent' | 'thinking',
    text: string,
  ): TimelineItem => ({
    type: 'message',
    id,
    role,
    text,
  });
  const state = (timeline: TimelineItem[]): SessionState => ({
    ...initialSessionState(),
    timeline,
  });

  it('folds two or more calls, with the thinking between them, once the agent’s next message follows, and opens to show them', () => {
    const asked = message('u', 'user', 'Check it');
    const run = [
      call('lint'),
      message('t', 'thinking', 'Checking the tests'),
      call('test', 'failed'),
      call('build'),
    ];
    const { rerender } = render(<Timeline state={state([asked, ...run])} agent="Codex" />);
    // While the work goes on, the calls show as they are.
    expect(screen.getByText('npm run lint')).toBeDefined();
    expect(screen.queryByRole('button', { name: /tool calls/ })).toBeNull();

    rerender(
      <Timeline state={state([asked, ...run, message('a', 'agent', 'All done')])} agent="Codex" />,
    );
    const group = screen.getByRole('button', { name: /3 tool calls · 1 failed/ });
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('npm run lint')).toBeNull();
    expect(screen.queryByText('Checking the tests')).toBeNull();
    expect(screen.getByText('All done')).toBeDefined();

    act(() => {
      group.click();
    });
    expect(group.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('npm run lint')).toBeDefined();
    expect(screen.getByText('npm run build')).toBeDefined();
    expect(screen.getByText('Checking the tests')).toBeDefined();

    // The group the user opened stays open as the activity grows.
    rerender(
      <Timeline
        state={state([
          asked,
          ...run,
          message('a', 'agent', 'All done'),
          message('u2', 'user', 'Thanks'),
        ])}
        agent="Codex"
      />,
    );
    expect(screen.getByRole('button', { name: /3 tool calls/ }).getAttribute('aria-expanded')).toBe(
      'true',
    );
  });

  it('folds the calls before and after a notice apart, once the agent replies later in the turn', () => {
    render(
      <Timeline
        state={state([
          message('u', 'user', 'Have Grok reply ok'),
          call('start'),
          call('inbox'),
          {
            type: 'inbox',
            notices: [{ id: 'n', from: 'grok', fromTitle: 'Grok', summary: 'ok', sentAt: 1 }],
          },
          call('read'),
          call('end'),
          message('a', 'agent', 'Grok replied ok'),
        ])}
        agent="Codex"
      />,
    );
    expect(screen.getAllByRole('button', { name: /2 tool calls/ })).toHaveLength(2);
    expect(screen.getByText('Grok')).toBeDefined();
    expect(screen.queryByText('npm run start')).toBeNull();
  });

  it('leaves a single call, a run that something else ends, and a run that nothing follows yet as they are', () => {
    render(
      <Timeline
        state={state([
          call('one'),
          message('a1', 'agent', 'First'),
          call('two'),
          call('three'),
          { type: 'error', message: 'It broke' },
          message('a2', 'agent', 'Second'),
          call('four'),
          call('five'),
        ])}
        agent="Codex"
      />,
    );
    expect(screen.queryByRole('button', { name: /tool calls/ })).toBeNull();
    for (const id of ['one', 'two', 'three', 'four', 'five']) {
      expect(screen.getByText(`npm run ${id}`)).toBeDefined();
    }
  });
});

describe('a compaction', () => {
  it('replaces Working with the active compaction and settles the same line', async () => {
    const state = applyEvent(
      { ...initialSessionState(), turnRunning: true },
      {
        type: 'compaction',
        id: 'c1',
        status: 'running',
      },
    );
    const { rerender } = render(<Timeline state={state} agent="Codex" />);
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Compacting context');
    expect(screen.queryByText('Working')).toBeNull();
    expect(line.querySelector('svg')?.classList.contains('lucide-fold-vertical')).toBe(true);
    try {
      await act(async () => {
        switchLanguage(['zh-Hans']);
        await Promise.resolve();
      });
      expect(line.textContent).toBe('正在压缩上下文');
      const done = applyEvent(state, { type: 'compaction', id: 'c1' });
      rerender(<Timeline state={done} agent="Codex" />);
      expect(line.textContent).toBe('已压缩上下文');
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByText('工作中')).toBeDefined();
      const auto = applyEvent(done, { type: 'compaction', id: 'c1', trigger: 'auto' });
      rerender(<Timeline state={auto} agent="Codex" />);
      expect(line.textContent).toBe('已自动压缩上下文');
    } finally {
      await act(async () => {
        switchLanguage(['en-US']);
        await Promise.resolve();
      });
    }
  });

  it('keeps progress below approvals and tasks until it settles in its original place', () => {
    const state = applyEvent(
      {
        ...initialSessionState(),
        turnRunning: true,
        tasks: [{ text: 'Last task', status: 'pending' }],
      },
      { type: 'compaction', id: 'c', status: 'running' },
    );
    const { container, rerender } = render(
      <Timeline state={state} agent="Codex" hostRequests={<p>Awaiting approval</p>} />,
    );
    const line = screen.getByRole('status');
    expect(container.lastElementChild).toBe(line);
    expect(container.textContent).toMatch(/Awaiting approvalLast taskCompacting context/);
    rerender(<Timeline state={applyEvent(state, { type: 'compaction', id: 'c' })} agent="Codex" />);
    expect(container.firstElementChild).toBe(line);
    expect(line.textContent).toBe('Context compacted');
    expect(screen.getByText('Working')).toBeDefined();
  });

  it('distinguishes failed and cancelled compactions from completions', () => {
    render(
      <Timeline
        state={{
          ...initialSessionState(),
          timeline: [
            { type: 'compaction', id: 'a', status: 'failed', trigger: 'auto' },
            { type: 'compaction', id: 'b', status: 'cancelled' },
          ],
        }}
        agent="Grok Build"
      />,
    );
    expect(screen.getByText('Context compaction failed')).toBeDefined();
    expect(screen.getByText('Context compaction cancelled')).toBeDefined();
    expect(screen.queryByText(/Context compacted/)).toBeNull();
  });

  it('shows as a quiet line, saying whether the provider made it on its own', () => {
    render(
      <Timeline
        state={{
          ...initialSessionState(),
          timeline: [
            { type: 'compaction', id: 'c1', trigger: 'auto' },
            { type: 'compaction', id: 'c2' },
          ],
        }}
        agent="Codex"
      />,
    );
    expect(screen.getByText('Context compacted automatically')).toBeDefined();
    expect(screen.getByText('Context compacted')).toBeDefined();
  });

  // A failed resume to tell a closed session of its new messages (ADR-0047) shows in the window's
  // words, with the reason the host or the provider gave after them.
  it('words a failed resume for new messages in the window’s language, before its reason', () => {
    render(
      <Timeline
        state={{
          ...initialSessionState(),
          timeline: [
            { type: 'error', during: 'inbox-resume', message: 'Provider unavailable' },
            { type: 'error', during: 'inbox-resume' },
          ],
        }}
        agent="Claude Code"
      />,
    );
    screen.getByText(
      'The session couldn’t be resumed to receive its new messages: Provider unavailable',
    );
    screen.getByText('The session couldn’t be resumed to receive its new messages.');
  });
});
