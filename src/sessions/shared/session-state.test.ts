import { describe, expect, it } from 'vitest';
import type { ApprovalRequest, QuestionRequest, SessionEvent } from './events';
import {
  applyEvent,
  initialSessionState,
  openRequests,
  sessionModels,
  sessionStatus,
  timelineAnchors,
  type SessionState,
} from './session-state';

const approval: ApprovalRequest = {
  id: 'approval-1',
  action: 'command',
  command: 'pnpm test',
  cwd: '/work',
  canAllowForSession: true,
  denyByDefault: false,
  requestedAt: 2000,
};

const question: QuestionRequest = {
  id: 'question-1',
  questions: [
    {
      id: 'q1',
      header: 'Terminal',
      text: 'Keep the terminal open by default?',
      options: [{ label: 'Collapsed' }, { label: 'Expanded' }],
      multiSelect: false,
      freeText: true,
      secret: false,
    },
  ],
  requestedAt: 1000,
};

function fold(events: SessionEvent[], state = initialSessionState()): SessionState {
  return events.reduce(applyEvent, state);
}

describe('applyEvent', () => {
  it('keeps the latest count of the context the conversation takes', () => {
    expect(
      fold([
        { type: 'context', used: 1200, size: 200_000 },
        { type: 'context', used: 4800, size: null },
      ]).context,
    ).toEqual({ used: 4800, size: null });
  });

  it('keeps a measured window through startup estimates and count-only events until the selection changes', () => {
    const estimated = {
      type: 'context',
      used: null,
      size: 1_000_000,
      estimatedSize: true,
    } as const;
    const initial = fold([{ type: 'settings', model: 'one', gateway: null }, estimated]);
    expect(initial.context).toEqual({ used: null, size: 1_000_000, estimatedSize: true });
    const running = applyEvent(initial, { type: 'context', used: 12_000 });
    expect(running.context).toEqual({ used: 12_000, size: 1_000_000, estimatedSize: true });
    const resumed = fold(
      [
        { type: 'context', used: 27_000, size: 400_000 },
        { type: 'resumed' },
        { type: 'settings', model: 'one', gateway: null },
        { ...estimated, used: 3500, fallbackUsed: true },
      ],
      running,
    );
    expect(resumed.context).toEqual({ used: 27_000, size: 400_000 });
    for (const selection of [{ model: 'two' }, { gateway: 'another' }]) {
      expect(fold([{ type: 'settings', ...selection }, estimated], resumed).context).toEqual(
        initial.context,
      );
    }
    expect(applyEvent(resumed, { type: 'context', used: 9000 }).context).toEqual({
      used: 9000,
      size: 400_000,
    });
  });

  it('retires the old gateway’s catalog as soon as the new gateway takes over', () => {
    const before = fold([
      { type: 'settings', gateway: 'work' },
      { type: 'models', models: [{ id: 'project', label: 'Project', efforts: [] }] },
      { type: 'context', used: 500, size: 50_000 },
    ]);
    const after = applyEvent(before, { type: 'settings', gateway: null });
    expect(sessionModels(after)).toBeUndefined();
    expect(sessionModels(applyEvent(after, { type: 'models', models: [] }))).toEqual([]);
    expect(after.context).toEqual({ used: null, size: null });
    expect(before.models).toHaveLength(1);
  });

  it('clears a named model’s reading on a switch to an unknown default', () => {
    const state = fold([
      { type: 'settings', model: 'opus' },
      { type: 'context', used: 800, size: 400_000 },
      { type: 'settings', model: null },
      { type: 'context', used: null, size: 200_000, estimatedSize: true },
    ]);
    expect(state.context).toEqual({ used: null, size: 200_000, estimatedSize: true });
  });

  it('keeps occupancy when Default resolves to the same model and accepts fresh counts with a catalog window', () => {
    const measured = { used: 1431, size: 250_000 };
    const stored = fold([
      { type: 'settings', model: null },
      { type: 'context', ...measured },
    ]);
    const resolved = applyEvent(stored, { type: 'settings', model: 'default-id' });
    expect(resolved.context).toEqual(measured);
    const withCatalog = fold(
      [
        {
          type: 'models',
          models: [{ id: 'default-id', label: 'Default', efforts: [], default: true }],
        },
        { type: 'settings', model: null },
        { type: 'settings', model: 'default-id', effort: 'low' },
        { type: 'context', used: 1800, size: 256_000, estimatedSize: true },
      ],
      resolved,
    );
    expect(withCatalog.context).toEqual({ used: 1800, size: 250_000 });
    expect(applyEvent(withCatalog, { type: 'settings', model: 'different' }).context).toEqual({
      used: null,
      size: null,
    });
  });

  it('assembles a streamed message, and a full message replaces it', () => {
    const streamed = fold([
      { type: 'message-delta', id: 'm1', role: 'agent', text: 'Refactor' },
      { type: 'message-delta', id: 'm1', role: 'agent', text: 'ing the layout.' },
    ]);
    expect(streamed.timeline).toEqual([
      { type: 'message', id: 'm1', role: 'agent', text: 'Refactoring the layout.' },
    ]);
    const replaced = applyEvent(streamed, {
      type: 'message',
      id: 'm1',
      role: 'agent',
      text: 'Done.',
    });
    expect(replaced.timeline).toEqual([
      { type: 'message', id: 'm1', role: 'agent', text: 'Done.' },
    ]);
  });

  it('starts a tool call, updates only the fields an event names, and appends output', () => {
    const state = fold([
      {
        type: 'tool',
        id: 't1',
        kind: 'execute',
        title: 'Run tests',
        status: 'running',
        command: 'pnpm test',
      },
      { type: 'tool-output', id: 't1', text: 'ok 1\n' },
      { type: 'tool-output', id: 't1', text: 'ok 2\n' },
      { type: 'tool', id: 't1', status: 'completed' },
    ]);
    expect(state.timeline).toEqual([
      {
        type: 'tool',
        id: 't1',
        kind: 'execute',
        title: 'Run tests',
        status: 'completed',
        command: 'pnpm test',
        output: 'ok 1\nok 2\n',
        changes: [],
      },
    ]);
  });

  it('keeps a message’s images, the streamed ones added at its end, and a tool call’s', () => {
    const png = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
    const jpeg = { mediaType: 'image/jpeg', data: '/9j/4AAQ' };
    const state = fold([
      { type: 'message', id: 'u1', role: 'user', text: 'Look', images: [png] },
      { type: 'message-delta', id: 'a1', role: 'agent', text: 'Here', images: [png] },
      { type: 'message-delta', id: 'a1', role: 'agent', text: ' it is', images: [jpeg] },
      { type: 'message-delta', id: 'a1', role: 'agent', text: '.' },
      { type: 'tool', id: 't1', kind: 'read', title: 'shot.png', status: 'running' },
      { type: 'tool', id: 't1', status: 'completed', images: [png] },
    ]);
    expect(state.timeline).toEqual([
      { type: 'message', id: 'u1', role: 'user', text: 'Look', images: [png] },
      { type: 'message', id: 'a1', role: 'agent', text: 'Here it is.', images: [png, jpeg] },
      {
        type: 'tool',
        id: 't1',
        kind: 'read',
        title: 'shot.png',
        status: 'completed',
        output: '',
        changes: [],
        images: [png],
      },
    ]);
  });

  it('shows the files a tool call changed with the call, and other changes on their own', () => {
    const change = (id: string, diff: string) =>
      ({ id, path: 'src/a.ts', kind: 'update', diff }) as const;
    const state = fold([
      { type: 'tool', id: 't1', kind: 'edit', title: 'src/a.ts', status: 'running' },
      { type: 'tool', id: 't1', status: 'completed' },
      { type: 'file-change', change: change('t1:0', '@@ -1 +1 @@\n-a\n+b\n'), toolId: 't1' },
      { type: 'file-change', change: change('t1:1', '@@ -1 +1 @@\n-c\n+d\n'), toolId: 't1' },
      { type: 'file-change', change: change('t1:0', '@@ -1 +1 @@\n-a\n+e\n'), toolId: 't1' },
      { type: 'file-change', change: change('c9', '@@ -1 +1 @@\n-x\n+y\n'), toolId: 'gone' },
    ]);
    expect(state.timeline).toEqual([
      {
        type: 'tool',
        id: 't1',
        kind: 'edit',
        title: 'src/a.ts',
        status: 'completed',
        output: '',
        changes: [change('t1:0', '@@ -1 +1 @@\n-a\n+e\n'), change('t1:1', '@@ -1 +1 @@\n-c\n+d\n')],
      },
      { type: 'file-change', change: change('c9', '@@ -1 +1 @@\n-x\n+y\n') },
    ]);
  });

  it('gives a tool call first seen through its output neutral defaults', () => {
    const state = applyEvent(initialSessionState(), { type: 'tool-output', id: 't9', text: 'x' });
    expect(state.timeline).toEqual([
      {
        type: 'tool',
        id: 't9',
        kind: 'other',
        title: '',
        status: 'pending',
        output: 'x',
        changes: [],
      },
    ]);
  });

  it('keeps the timeline in the order things first happened', () => {
    const state = fold([
      { type: 'message', id: 'u1', role: 'user', text: 'Refactor the layout.' },
      { type: 'tool', id: 't1', kind: 'read', title: 'Read Workspace.tsx', status: 'running' },
      {
        type: 'file-change',
        change: {
          id: 'c1',
          path: 'src/ui/Workspace.tsx',
          kind: 'update',
          diff: '@@ -1 +1 @@\n-a\n+b\n',
        },
      },
      { type: 'tool', id: 't1', status: 'completed' },
    ]);
    expect(state.timeline.map((item) => item.type)).toEqual(['message', 'tool', 'file-change']);
  });

  it('replaces the task list as a whole', () => {
    const state = fold([
      { type: 'tasks', tasks: [{ text: 'Inspect sidebar components', status: 'in_progress' }] },
      {
        type: 'tasks',
        tasks: [
          { text: 'Inspect sidebar components', status: 'completed' },
          { text: 'Add resizable split panes', status: 'in_progress' },
        ],
      },
    ]);
    expect(state.tasks).toHaveLength(2);
    expect(state.tasks[0]?.status).toBe('completed');
  });

  it('records the title, the mode and the end of a replay', () => {
    const state = fold(
      [
        { type: 'title', title: 'layout-refactor' },
        { type: 'mode', mode: 'yolo' },
        { type: 'replay-finished' },
      ],
      initialSessionState(true),
    );
    expect(state).toMatchObject({
      title: 'layout-refactor',
      mode: 'yolo',
      loadingHistory: false,
    });
  });

  it('folds a session’s history at once, not running, and says when it could not be read', () => {
    const closed = { ...initialSessionState(true), closed: true, mode: 'yolo' as const };
    const past = applyEvent(closed, {
      type: 'history',
      events: [
        { type: 'message', id: 'm1', role: 'user', text: 'Fix the build' },
        { type: 'turn-started' },
        { type: 'message-delta', id: 'm2', role: 'agent', text: 'On ' },
        { type: 'message-delta', id: 'm2', role: 'agent', text: 'it.' },
        { type: 'approval-requested', request: approval },
        { type: 'title', title: 'Build fixes' },
      ],
    });
    expect(past).toMatchObject({
      closed: true,
      mode: 'yolo',
      title: 'Build fixes',
      turnRunning: false,
      loadingHistory: false,
      historyFailed: false,
    });
    expect(past.timeline).toEqual([
      { type: 'message', id: 'm1', role: 'user', text: 'Fix the build' },
      { type: 'message', id: 'm2', role: 'agent', text: 'On it.' },
      { type: 'approval', request: approval, resolution: 'cancelled' },
    ]);
    expect(openRequests(past)).toEqual([]);
    const unread = applyEvent(closed, { type: 'history', events: [], failed: true });
    expect(unread).toMatchObject({ loadingHistory: false, historyFailed: true, timeline: [] });
  });

  it('runs a resumed session again, its history kept', () => {
    const past = applyEvent(
      { ...initialSessionState(), closed: true, historyFailed: true },
      { type: 'message', id: 'm1', role: 'user', text: 'Fix the build' },
    );
    const resumed = applyEvent(past, { type: 'resumed' });
    expect(resumed).toMatchObject({ closed: false, historyFailed: false });
    expect(resumed.timeline).toEqual(past.timeline);
    expect(sessionStatus(resumed)).toBe('idle');
  });

  it('keeps the user’s answer with its request, an approval’s with an approval and a question’s with a question', () => {
    const state = fold([
      { type: 'approval-requested', request: approval },
      { type: 'question-asked', request: question },
      { type: 'request-answered', requestId: 'approval-1', answer: { decision: 'allow-once' } },
      { type: 'request-answered', requestId: question.id, answer: { decision: 'decline' } },
      { type: 'request-answered', requestId: question.id, answer: { decision: 'deny' } },
      { type: 'request-answered', requestId: 'nope', answer: { decision: 'decline' } },
    ]);
    expect(
      state.timeline.map((item) =>
        item.type === 'approval' || item.type === 'question' ? item.answer : undefined,
      ),
    ).toEqual([{ decision: 'allow-once' }, { decision: 'decline' }]);
  });

  it('follows the provider’s retries of a failed request until the agent goes on', () => {
    const retrying = fold([
      { type: 'turn-started' },
      { type: 'retrying', attempt: 1, maxRetries: 15, reason: 'API error (status 500)' },
      { type: 'retrying', attempt: 2, maxRetries: 15, reason: 'API error (status 503)' },
    ]);
    expect(retrying.retrying).toEqual({
      attempt: 2,
      maxRetries: 15,
      reason: 'API error (status 503)',
    });
    expect(sessionStatus(retrying)).toBe('running');
    // The user's own message, sent meanwhile, leaves the wait as it was.
    const sent = applyEvent(retrying, {
      type: 'message',
      id: 'u1',
      role: 'user',
      text: 'Still there?',
    });
    expect(sent.retrying).toEqual(retrying.retrying);
    expect(
      applyEvent(sent, { type: 'message-delta', id: 'm1', role: 'agent', text: 'Back' }),
    ).not.toHaveProperty('retrying');
  });

  it('counts the retries of a provider that does not count them, from the first it reports', () => {
    const state = fold([
      { type: 'turn-started' },
      { type: 'retrying', reason: 'Connection failed' },
      { type: 'retrying', reason: '' },
    ]);
    expect(state.retrying).toEqual({ attempt: 2 });
    // A count the provider gives stands, with only what its own notice says.
    expect(applyEvent(state, { type: 'retrying', attempt: 4, maxRetries: 5 }).retrying).toEqual({
      attempt: 4,
      maxRetries: 5,
    });
  });

  it('ends the wait for a retried request with the agent’s output, approval or question, or the turn’s or the session’s end', () => {
    const waiting = fold([
      { type: 'turn-started' },
      { type: 'retrying', attempt: 3, maxRetries: 10, reason: '529 overloaded' },
    ]);
    const goingOn: SessionEvent[] = [
      { type: 'message', id: 'm1', role: 'agent', text: 'Done' },
      { type: 'message-delta', id: 'm2', role: 'thinking', text: 'Reading the logs' },
      { type: 'tool', id: 't1', kind: 'read', title: 'a.ts', status: 'running' },
      { type: 'tool-output', id: 't1', text: 'ok' },
      { type: 'tasks', tasks: [] },
      { type: 'file-change', change: { id: 'f1', path: 'a.ts', kind: 'update', diff: '' } },
      { type: 'approval-requested', request: approval },
      { type: 'question-asked', request: question },
      { type: 'turn-ended', outcome: 'failed', error: 'Service unavailable' },
      { type: 'turn-started' },
      { type: 'history', events: [] },
      { type: 'closed' },
    ];
    for (const event of goingOn) {
      expect(applyEvent(waiting, event), event.type).not.toHaveProperty('retrying');
    }
    const aside: SessionEvent[] = [
      { type: 'context', used: 1200, size: null },
      { type: 'title', title: 'Fix the build' },
      { type: 'settings', model: 'opus' },
      { type: 'error', message: 'Rate limited' },
      { type: 'request-resolved', requestId: 'approval-1', outcome: 'answered' },
    ];
    for (const event of aside) {
      expect(applyEvent(waiting, event).retrying, event.type).toEqual(waiting.retrying);
    }
  });

  it('never changes the state it is given', () => {
    const before = fold([
      { type: 'message', id: 'm1', role: 'agent', text: 'a' },
      { type: 'approval-requested', request: approval },
      { type: 'retrying', attempt: 1, reason: 'overloaded' },
    ]);
    const snapshot = structuredClone(before);
    fold(
      [
        { type: 'message-delta', id: 'm1', role: 'agent', text: 'b' },
        { type: 'request-resolved', requestId: 'approval-1', outcome: 'answered' },
        { type: 'tasks', tasks: [] },
        { type: 'closed' },
      ],
      before,
    );
    expect(before).toEqual(snapshot);
  });

  it('holds only data that survives JSON, so the state can cross to the renderer', () => {
    const state = fold([
      { type: 'turn-started' },
      { type: 'message', id: 'm1', role: 'agent', text: 'Working' },
      { type: 'tool', id: 't1', kind: 'edit', title: 'Edit', status: 'running', paths: ['a.ts'] },
      { type: 'question-asked', request: question },
      { type: 'error', message: 'Rate limited' },
      { type: 'retrying', attempt: 2, maxRetries: 5, reason: 'stream disconnected' },
    ]);
    expect(state.retrying).toBeDefined();
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });
});

describe('sessionStatus and openRequests', () => {
  it('follows a turn from running to waiting and back, to idle', () => {
    let state = initialSessionState();
    expect(sessionStatus(state)).toBe('idle');
    state = applyEvent(state, { type: 'turn-started' });
    expect(sessionStatus(state)).toBe('running');
    state = applyEvent(state, { type: 'approval-requested', request: approval });
    expect(sessionStatus(state)).toBe('waiting');
    state = applyEvent(state, {
      type: 'request-resolved',
      requestId: 'approval-1',
      outcome: 'answered',
    });
    expect(sessionStatus(state)).toBe('running');
    state = applyEvent(state, { type: 'turn-ended', outcome: 'completed' });
    expect(sessionStatus(state)).toBe('idle');
  });

  it('lists open requests oldest first', () => {
    const state = fold([
      { type: 'approval-requested', request: approval },
      { type: 'question-asked', request: question },
    ]);
    expect(openRequests(state).map((request) => request.id)).toEqual(['question-1', 'approval-1']);
  });

  it('cancels requests left open when the turn ends, and records a failure', () => {
    const state = fold([
      { type: 'turn-started' },
      { type: 'question-asked', request: question },
      { type: 'turn-ended', outcome: 'failed', error: 'Connection lost' },
    ]);
    expect(openRequests(state)).toEqual([]);
    expect(state.timeline).toEqual([
      { type: 'question', request: question, resolution: 'cancelled' },
      { type: 'error', message: 'Connection lost' },
    ]);
    expect(sessionStatus(state)).toBe('idle');
  });

  it('keeps a question answered by message open after its turn, until the session closes', () => {
    const byMessage = { ...question, id: 'question-2', byMessage: true };
    let state = fold([
      { type: 'turn-started' },
      { type: 'question-asked', request: question },
      { type: 'question-asked', request: byMessage },
      { type: 'turn-ended', outcome: 'completed' },
    ]);
    expect(openRequests(state)).toEqual([byMessage]);
    expect(sessionStatus(state)).toBe('waiting');
    state = applyEvent(state, { type: 'closed' });
    expect(openRequests(state)).toEqual([]);
  });

  it('closes, cancelling what is still open', () => {
    const state = fold([
      { type: 'turn-started' },
      { type: 'approval-requested', request: approval },
      { type: 'closed', error: 'The provider exited' },
    ]);
    expect(sessionStatus(state)).toBe('closed');
    expect(openRequests(state)).toEqual([]);
    expect(state.turnRunning).toBe(false);
  });

  it('keeps the latest gateway, model, effort and sandbox, and the models the session can use', () => {
    const models = [{ id: 'opus', label: 'Opus', efforts: ['low', 'high'] }];
    const state = fold([
      { type: 'settings', gateway: null, model: null, effort: null, sandbox: 'workspace-write' },
      { type: 'models', models },
      { type: 'settings', model: 'claude-opus-5' },
      { type: 'settings', gateway: 'work', effort: 'high' },
      { type: 'settings', sandbox: 'read-only' },
    ]);
    expect(state).toMatchObject({
      gateway: 'work',
      model: 'claude-opus-5',
      effort: 'high',
      sandbox: 'read-only',
      models,
    });
  });

  it('ignores the resolution of a request it never saw', () => {
    const state = initialSessionState();
    expect(
      applyEvent(state, { type: 'request-resolved', requestId: 'nope', outcome: 'answered' }),
    ).toBe(state);
  });
});

describe('an MCP tool’s call', () => {
  it('keeps the server and tool it was named by as its later updates leave them out', () => {
    const mcp = { server: '3mukon-code', tool: 'session_list', app: true as const };
    const state = [
      { type: 'tool', id: 't1', kind: 'other', title: 'mcp__3mukon-code__session_list', mcp },
      { type: 'tool', id: 't1', status: 'completed', output: 'lead: Lead' },
    ].reduce((folded, event) => applyEvent(folded, event as SessionEvent), initialSessionState());
    expect(state.timeline).toMatchObject([{ type: 'tool', id: 't1', status: 'completed', mcp }]);
  });
});

describe('a compaction', () => {
  const start = { type: 'compaction', id: 'c1', status: 'running' } as const;

  it('settles in place and accepts a later trigger without reopening on late progress', () => {
    const active = fold([{ type: 'turn-started' }, { type: 'retrying' }, start, start]);
    expect(active.timeline).toEqual([start]);
    expect(active.retrying).toBeUndefined();
    const message = { type: 'message', id: 'u1', role: 'user', text: 'Also check this' } as const;
    const state = fold(
      [
        message,
        { type: 'compaction', id: 'c1' },
        { type: 'compaction', id: 'c1', trigger: 'auto' },
        start,
      ],
      active,
    );
    expect(state.timeline).toEqual([{ type: 'compaction', id: 'c1', trigger: 'auto' }, message]);
    expect(state.turnRunning).toBe(true);
    expect(active.timeline).toEqual([start]);
  });

  it('keeps separate outcomes and the trigger reported at the start', () => {
    const state = fold([
      { ...start, trigger: 'auto' },
      { ...start, id: 'c2' },
      { type: 'compaction', id: 'c2', status: 'failed' },
      { type: 'compaction', id: 'c1', status: 'cancelled' },
      { type: 'turn-ended', outcome: 'interrupted' },
    ]);
    expect(state.timeline).toEqual([
      { type: 'compaction', id: 'c1', status: 'cancelled', trigger: 'auto' },
      { type: 'compaction', id: 'c2', status: 'failed' },
    ]);
  });

  it('drops unmatched starts at turn end, closure and replay without claiming success', () => {
    for (const end of [
      { type: 'turn-ended', outcome: 'completed' },
      { type: 'turn-ended', outcome: 'interrupted' },
      { type: 'turn-ended', outcome: 'failed' },
      { type: 'closed' },
      { type: 'replay-finished' },
    ] as const) {
      expect(fold([start, end]).timeline.some((item) => item.type === 'compaction')).toBe(false);
    }
    const done = { type: 'compaction', id: 'earlier' } as const;
    expect(fold([{ type: 'history', events: [done, start] }]).timeline).toEqual([done]);
  });

  it('stands once in the timeline however often the provider reports it', () => {
    let state = initialSessionState();
    for (let pass = 0; pass < 2; pass += 1) {
      state = applyEvent(state, { type: 'compaction', id: 'c1', trigger: 'auto' });
    }
    expect(state.timeline).toEqual([{ type: 'compaction', id: 'c1', trigger: 'auto' }]);
  });
});

describe('a search of the agent’s tools', () => {
  it('keeps its mark through the call’s later updates', () => {
    let state = applyEvent(initialSessionState(), {
      type: 'tool',
      id: 't1',
      kind: 'search',
      title: 'select:Monitor',
      status: 'running',
      toolSearch: true,
    });
    state = applyEvent(state, { type: 'tool', id: 't1', status: 'completed' });
    expect(state.timeline).toMatchObject([{ type: 'tool', id: 't1', toolSearch: true }]);
  });
});

describe('a message’s notice', () => {
  const notice = (id: string, status: 'queued' | 'told' | 'read' = 'told') => ({
    id,
    from: 'c',
    fromTitle: 'Review',
    summary: id,
    sentAt: 1,
    status,
  });
  const order = (state: SessionState) =>
    state.timeline.map((item) =>
      item.type === 'inbox'
        ? item.notices.map((shown) => shown.id).join('+')
        : item.type === 'message' || item.type === 'tool'
          ? item.id
          : item.type,
    );
  const reopened = fold([
    { type: 'message', id: 'u1', role: 'user', text: 'Start' },
    { type: 'tool', id: 't1', title: 'Read' },
    { type: 'message', id: 'a1', role: 'agent', text: 'Read it' },
    { type: 'message', id: 'u2', role: 'user', text: 'Next' },
  ]);

  it('stands after the nearest of the items it followed that the timeline still has', () => {
    const state = applyEvent(reopened, {
      type: 'inbox',
      notices: [notice('n1'), notice('n2', 'read'), notice('n3')],
      // The first followed an item the history gives another id; the second followed the first.
      after: { n1: ['streamed', 't1', 'u1'], n2: ['n1', 'a1'] },
    });
    expect(order(state)).toEqual(['u1', 't1', 'n1', 'n2', 'a1', 'u2', 'n3']);
  });

  it('goes before the message that carried it, or at the end, where it names no item the timeline has', () => {
    const state = applyEvent(reopened, {
      type: 'inbox',
      notices: [notice('n1'), notice('n2')],
      after: { n1: ['gone'] },
      beforeMessage: 'u2',
    });
    expect(order(state)).toEqual(['u1', 't1', 'a1', 'n1+n2', 'u2']);
  });

  it('keeps its place as it advances', () => {
    const shown = applyEvent(reopened, {
      type: 'inbox',
      notices: [notice('n1', 'queued')],
      after: { n1: ['t1'] },
    });
    const read = applyEvent(shown, {
      type: 'inbox',
      notices: [notice('n1', 'read')],
      after: { n1: ['u2'] },
    });
    expect(order(read)).toEqual(['u1', 't1', 'n1', 'a1', 'u2']);
    expect(read.timeline[2]).toMatchObject({ notices: [{ status: 'read' }] });
  });

  it('records the latest items as it arrives, the latest first, an inbox item by its latest notice', () => {
    const state = fold(
      [
        { type: 'inbox', notices: [notice('n1'), notice('n2')] },
        { type: 'error', message: 'Overloaded' },
        ...Array.from({ length: 12 }, (_, index) => ({
          type: 'tool' as const,
          id: `t${String(index)}`,
          title: 'Read',
        })),
      ],
      reopened,
    );
    expect(timelineAnchors(state)).toEqual([
      't11',
      't10',
      't9',
      't8',
      't7',
      't6',
      't5',
      't4',
      't3',
      't2',
    ]);
    expect(
      timelineAnchors(
        applyEvent(reopened, { type: 'inbox', notices: [notice('n1'), notice('n2')] }),
      ),
    ).toEqual(['n2', 'u2', 'a1', 't1', 'u1']);
    expect(timelineAnchors(fold([{ type: 'error', message: 'Overloaded' }], reopened))).toEqual([
      'u2',
      'a1',
      't1',
      'u1',
    ]);
  });
});
