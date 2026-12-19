import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountNews } from '../../../accounts/main/source';
import type { ProviderInstall } from '../../../installs/main/install';
import type { Toolset, ToolsetAccess } from '../../../sessions/main/provider';
import { Probes } from '../../../sessions/main/provider';
import {
  applyEvent,
  initialSessionState,
  type SessionState,
} from '../../../sessions/shared/session-state';
import type { SandboxLevel, SessionEvent } from '../../../sessions/shared/events';
import { createCodexProvider } from './adapter';
import { CodexError, type Launch, type Rpc, type RpcHandlers } from './rpc';

type Params = Record<string, unknown>;

// The workspace sandbox as the fake app-server's own settings shape it, unlike Codex's default.
const WORKSPACE = {
  type: 'workspaceWrite',
  writableRoots: ['/extra'],
  networkAccess: true,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
};
const READ_ONLY = { type: 'readOnly', networkAccess: false };

const MODELS = [
  {
    model: 'gpt-default',
    inputModalities: ['text', 'image'],
    displayName: 'Default',
    description: 'The usual one',
    hidden: false,
    isDefault: true,
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }],
  },
  {
    model: 'gpt-small',
    inputModalities: ['text'],
    displayName: 'Small',
    description: '',
    hidden: false,
    isDefault: false,
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
  },
  { model: 'gpt-hidden', hidden: true, supportedReasoningEfforts: [] },
];

// What the fake app-server answers; a test can change it.
let failStart: string | undefined;
// What a thread/resume through the gateway's provider fails with.
let failResume: Error | undefined;
// A sandbox the fake's own settings hold every thread to, whatever was asked for.
let heldSandbox: Params | undefined;
// Runs while the fake handles a thread/resume, before it answers.
let duringResume: (() => void) | undefined;
// A turn/steer refused, as Codex refuses one into a turn that cannot take it.
let failSteer: string | undefined;
// The name thread/read gives a thread, the title Codex keeps for it.
let threadName: string | null;
// The model and effort Codex's own configuration names, as config/read gives them, and those a
// trusted project's own settings name in its folder.
let configured: { model: string | null; effort: string | null };
let configuredWindow: number | undefined;
let nativeProvider: string;
let project: { folder: string; model: string; effort: string } | undefined;
// The level of reasoning summaries Codex's own configuration names, as config/read gives it.
let configuredSummary: string | null;
// A config/read refused.
let failConfigRead: string | undefined;

function sandboxOf(mode: unknown): Params {
  if (heldSandbox !== undefined) return heldSandbox;
  if (mode === 'danger-full-access') return { type: 'dangerFullAccess' };
  return mode === 'read-only' ? READ_ONLY : WORKSPACE;
}

function reply(method: string, params: Params): unknown {
  const config = (params.config ?? {}) as Params;
  const own = project !== undefined && params.cwd === project.folder ? project : configured;
  // As Codex resolves them: the thread's model, else its settings over Codex's configuration, else
  // the catalog's default and its effort.
  const thread = (id: string) => ({
    thread: { id },
    model: params.model ?? config.model ?? own.model ?? 'gpt-default',
    modelProvider: params.modelProvider ?? nativeProvider,
    sandbox: sandboxOf(params.sandbox),
    reasoningEffort: config.model_reasoning_effort ?? own.effort ?? 'medium',
  });
  switch (method) {
    case 'initialize':
      return {
        userAgent: 'fake',
        codexHome: '/home/.codex',
        platformFamily: 'unix',
        platformOs: 'macos',
      };
    case 'thread/start':
      if (failStart !== undefined) throw new Error(failStart);
      return thread('th1');
    case 'thread/resume':
      duringResume?.();
      if (failResume !== undefined && params.modelProvider === 'proxy') throw failResume;
      return thread(params.threadId as string);
    case 'thread/turns/list':
      return params.cursor === undefined
        ? {
            data: [
              {
                id: 'old1',
                items: [
                  {
                    type: 'userMessage',
                    id: 'u1',
                    content: [{ type: 'text', text: 'Earlier', text_elements: [] }],
                  },
                ],
              },
            ],
            nextCursor: 'page2',
          }
        : {
            data: [{ id: 'old2', items: [{ type: 'agentMessage', id: 'a1', text: 'Reply' }] }],
            nextCursor: null,
          };
    case 'thread/read':
      return { thread: { id: params.threadId, name: threadName } };
    case 'model/list':
      return { data: MODELS, nextCursor: null };
    case 'config/read':
      if (failConfigRead !== undefined) throw new Error(failConfigRead);
      return {
        config: {
          model: own.model,
          model_reasoning_effort: own.effort,
          model_reasoning_summary: configuredSummary,
          model_context_window: configuredWindow,
        },
        origins: {},
        layers: null,
      };
    case 'turn/start':
      return {
        turn: {
          id: `turn-${String(fakes.flatMap((fake) => fake.calls).filter((call) => call.method === 'turn/start').length)}`,
        },
      };
    case 'turn/steer':
      if (failSteer !== undefined) throw new Error(failSteer);
      return { turnId: params.expectedTurnId };
    case 'thread/list':
      return {
        data: [
          {
            id: 'a',
            name: null,
            preview: 'First message',
            cwd: '/work',
            updatedAt: 100,
            parentThreadId: null,
          },
          {
            id: 'b',
            name: 'Named',
            preview: 'x',
            cwd: '/work',
            updatedAt: 50,
            parentThreadId: null,
          },
          {
            id: 'c',
            name: null,
            preview: 'subagent',
            cwd: '/work',
            updatedAt: 70,
            parentThreadId: 'a',
          },
        ],
        nextCursor: null,
      };
    case 'account/read':
      return {
        account: { type: 'chatgpt', email: null, planType: 'plus' },
        requiresOpenaiAuth: true,
      };
    case 'account/rateLimits/read':
      return {
        rateLimits: {
          primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 20 },
          secondary: null,
        },
        rateLimitResetCredits: { availableCount: 1, credits: null },
      };
    case 'account/rateLimitResetCredit/consume':
      return { outcome: 'reset' };
    default:
      return {};
  }
}

// Stands in for one app-server process. The test plays the server through emit, ask and stop.
class FakeCodex implements Rpc {
  readonly calls: { method: string; params: Params }[] = [];
  closed = false;

  constructor(
    readonly cwd: string,
    private readonly handlers: RpcHandlers,
    readonly launch: Launch | undefined,
  ) {}

  request<Result>(method: string, params: unknown): Promise<Result> {
    this.calls.push({ method, params: params as Params });
    try {
      return Promise.resolve(reply(method, params as Params) as Result);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  notify(method: string): void {
    this.calls.push({ method, params: {} });
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.handlers.exit(undefined);
    }
    return Promise.resolve();
  }

  emit(method: string, params: unknown): void {
    this.handlers.notification(method, params);
  }

  ask(method: string, params: unknown, id: string | number): Promise<unknown> {
    return this.handlers.request(method, params, id);
  }

  stop(error: string): void {
    this.handlers.exit(error);
  }

  params(method: string, index = -1): Params | undefined {
    return this.calls.filter((call) => call.method === method).at(index)?.params;
  }
}

// Stands in for the app's toolset: it keeps each session's access.
class FakeToolset implements Toolset {
  readonly result = vi.fn();
  readonly availability = vi.fn();
  readonly name = '3mukon-code';
  readonly callTimeoutMs = 86_400_000;
  readonly opened: { access: ToolsetAccess; closed: boolean }[] = [];

  open(): ToolsetAccess {
    const entry = {
      closed: false,
      access: {
        url: 'http://127.0.0.1:4000/mcp',
        credential: `credential-${String(this.opened.length + 1)}`,
        tools: ['panel_list'],
        result: this.result,
        availability: this.availability,
        close: () => {
          entry.closed = true;
        },
      },
    };
    this.opened.push(entry);
    return entry.access;
  }
}

it('merges queued presentation state once, acknowledging only the latest notices that fit the final block', async () => {
  const { session } = await startSession();
  await session.send('Start');
  failSteer = 'Turn cannot be steered';
  const notices = Array.from({ length: 50 }, (_, n) => ({
    noticeId: `n${String(n)}`,
    owner: 'owner',
    reuseKey: `r${String(n)}`,
    presentation: {
      id: `p${String(n)}`,
      version: 1,
      title: 'Synthetic',
      items: [{ content: { kind: 'file' as const, path: `/${'界'.repeat(1000)}` }, box: null }],
    },
  }));
  const first = { accepted: vi.fn(), failed: vi.fn() };
  const second = { accepted: vi.fn(), failed: vi.fn() };
  await session.send('First', [], { presentationNotices: notices }, first);
  const newer = notices.map((notice) => ({
    ...notice,
    presentation: { ...notice.presentation, version: 2 },
  }));
  await session.send('Second', [], { presentationNotices: newer }, second);
  expect(first.accepted).not.toHaveBeenCalled();
  current().emit('turn/completed', completed('turn-1'));
  await waitFor(() => second.accepted.mock.calls.length === 1);
  const input = current().params('turn/start')?.input as { text: string }[];
  const context = input[0]?.text ?? '';
  const selected = second.accepted.mock.calls[0]?.[0] as typeof newer;
  expect(Buffer.byteLength(context)).toBeLessThanOrEqual(64 * 1024);
  expect(selected.length).toBeLessThan(newer.length);
  expect(selected.every((notice) => notice.presentation.version === 2)).toBe(true);
  expect(new Set(selected.map((notice) => notice.presentation.id)).size).toBe(selected.length);
  expect(JSON.parse(context)).toMatchObject({ presentations: selected });
  expect(first.accepted).toHaveBeenCalledExactlyOnceWith(selected);
  expect(input[1]?.text).toBe('First\n\nSecond');
  await session.close();
});

it('correlates only this toolset’s live native result and acknowledges a separately marked context block', async () => {
  const { session, events } = await startSession();
  const notice = {
    noticeId: 'n',
    owner: 'owner',
    reuseKey: 'r',
    presentation: {
      id: 'p',
      title: 'Fixture',
      version: 1,
      items: [{ content: { kind: 'file' as const, path: '/work/a.md' }, box: null }],
    },
  };
  const delivery = { accepted: vi.fn(), failed: vi.fn() };
  await session.send('Original text', [], { presentationNotices: [notice] }, delivery);
  expect(current().params('turn/start')?.input).toEqual([
    expect.objectContaining({
      type: 'text',
      text_elements: [expect.objectContaining({ placeholder: '3mukon-code:presentation-state' })],
    }),
    { type: 'text', text: 'Original text', text_elements: [] },
  ]);
  expect(events).toContainEqual(expect.objectContaining({ role: 'user', text: 'Original text' }));
  expect(delivery.accepted).toHaveBeenCalledOnce();
  const envelope = {
    automation: { schemaVersion: 1, callId: 'receipt' },
    outcome: { status: 'verified', value: null },
    presentationNotices: [],
  };
  const item = {
    type: 'mcpToolCall',
    id: 'entry',
    server: 'other',
    tool: 'panel_list',
    status: 'completed',
    result: { structuredContent: envelope, content: [] },
    error: null,
  };
  current().emit('item/completed', { threadId: 'th1', item });
  expect(toolset.result).not.toHaveBeenCalled();
  current().emit('item/completed', { threadId: 'th1', item: { ...item, server: '3mukon-code' } });
  expect(toolset.result).toHaveBeenCalledExactlyOnceWith(
    'panel_list',
    'entry',
    envelope.automation,
  );
  await session.close();
});

it('delivers pending presentation state with an async-question reply as separate context', async () => {
  const { session } = await startSession();
  current().emit(
    'item/completed',
    asyncQuestions('reply', [{ title: 'Continue?', options: ['Yes'] }]),
  );
  const notice = {
    noticeId: 'n',
    owner: 'owner',
    reuseKey: 'r',
    presentation: {
      id: 'p',
      title: 'Fixture',
      version: 1,
      items: [{ content: { kind: 'file' as const, path: '/work/a.md' }, box: null }],
    },
  };
  const delivery = { accepted: vi.fn(), failed: vi.fn() };
  await session.answerQuestion(
    'async-reply',
    { decision: 'answer', answers: { '0': { selected: ['Yes'], text: '' } } },
    { presentationNotices: [notice] },
    delivery,
  );
  await waitFor(() => delivery.accepted.mock.calls.length === 1);
  expect(current().params('turn/start')?.input).toEqual([
    expect.objectContaining({
      text_elements: [expect.objectContaining({ placeholder: '3mukon-code:presentation-state' })],
    }),
    { type: 'text', text: 'Yes', text_elements: [] },
  ]);
  await session.close();
});

it('reports modalities for the actual thread model rather than a different gateway catalog default', async () => {
  const gateway = await startSession({ gateway: 'work' });
  expect(toolset.availability).toHaveBeenLastCalledWith({ tools: 'ready', images: 'unknown' });
  await gateway.session.close();
  const normal = await startSession();
  expect(toolset.availability).toHaveBeenLastCalledWith({ tools: 'ready', images: 'supported' });
  await normal.session.setModel('gpt-small');
  await normal.session.send('Synthetic prompt');
  expect(toolset.availability).toHaveBeenLastCalledWith({ tools: 'ready', images: 'unsupported' });
  await normal.session.close();
});

let fakes: FakeCodex[] = [];
let toolset: FakeToolset;
let gatewaysDir: string;
beforeEach(() => {
  fakes = [];
  toolset = new FakeToolset();
  failStart = undefined;
  failResume = undefined;
  heldSandbox = undefined;
  duringResume = undefined;
  failSteer = undefined;
  threadName = null;
  configured = { model: null, effort: null };
  project = undefined;
  configuredSummary = null;
  configuredWindow = undefined;
  nativeProvider = 'openai';
  vi.spyOn(Probes.prototype, 'readJson').mockResolvedValue({ models: [] });
  failConfigRead = undefined;
  gatewaysDir = mkdtempSync(join(tmpdir(), 'codex-gateways-'));
  writeFileSync(
    join(gatewaysDir, 'work.toml'),
    [
      'model_provider = "proxy"',
      'model = "gpt-proxy"',
      '[model_providers.proxy]',
      'base_url = "https://proxy.example.com/v1"',
      'experimental_bearer_token = "secret-token-value"',
    ].join('\n'),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(gatewaysDir, { recursive: true, force: true });
});

// The app's copy of Codex that a sign-in runs; the sessions and probes run the fake app-servers.
const binary = { path: '/test/codex', version: '0.171.0', source: 'app' } as const;
const install: ProviderInstall = {
  provider: 'codex-cli',
  current: () => Promise.resolve(binary),
  prepare: () => Promise.resolve(binary),
  view: () => Promise.resolve({ runs: { source: 'app', version: '0.171.0' }, pinned: '0.171.0' }),
  onChange: () => () => undefined,
};

function provider() {
  return createCodexProvider({
    toolset,
    gatewaysDir,
    install,
    startRpc: (cwd, handlers, launch) => {
      const fake = new FakeCodex(cwd, handlers, launch);
      fakes.push(fake);
      return fake;
    },
  });
}

function current(): FakeCodex {
  const fake = fakes.at(-1);
  if (fake === undefined) throw new Error('No app-server was started.');
  return fake;
}

async function startSession(
  options: {
    gateway?: string;
    model?: string;
    effort?: string;
    mode?: 'auto' | 'yolo';
    sandbox?: SandboxLevel;
  } = {},
) {
  const events: SessionEvent[] = [];
  const session = await provider().start({ cwd: '/work', ...options }, (event) => {
    events.push(event);
  });
  return { session, events };
}

const catalog = {
  models: [
    {
      slug: 'gpt-default',
      context_window: 500_000,
      max_context_window: 872_000,
      effective_context_window_percent: 95,
    },
    {
      slug: 'gpt-small',
      context_window: 100_000,
      max_context_window: 100_000,
      effective_context_window_percent: 90,
    },
  ],
};

it('reads the bundled window for first-party threads and follows model switches and scoped reroutes', async () => {
  const read = vi.spyOn(Probes.prototype, 'readJson').mockResolvedValue(catalog);
  configuredWindow = 200_000;
  const { events, session } = await startSession();
  const windowsSeen = () =>
    events.filter((event) => event.type === 'context').map((event) => event.size);
  await waitFor(() => windowsSeen().length > 0);
  expect(windowsSeen()).toEqual([190_000]);
  expect(read).toHaveBeenCalledWith(
    binary.path,
    ['debug', 'models', '--bundled'],
    expect.stringContaining('codex-windows-'),
    undefined,
    expect.any(Number),
  );
  await session.setModel('gpt-small');
  expect(windowsSeen()).toEqual([190_000, 90_000]);
  current().emit('model/rerouted', { threadId: 'other', toModel: 'gpt-default' });
  expect(windowsSeen()).toEqual([190_000, 90_000]);
  current().emit('model/rerouted', { threadId: 'th1', toModel: 'gpt-default' });
  await waitFor(() => windowsSeen().length === 3);
  expect(windowsSeen()).toEqual([190_000, 90_000, 190_000]);
  const resumed: SessionEvent[] = [];
  await provider().resume({ cwd: '/work', sessionId: 'th1' }, (event) => {
    resumed.push(event);
  });
  await waitFor(() => resumed.some((event) => event.type === 'context'));
  const stored: SessionState = {
    ...initialSessionState(),
    model: null,
    context: { used: 13000, size: 185000 },
  };
  expect(resumed.reduce(applyEvent, stored).context).toEqual(stored.context);
  read.mockClear();
  const gateway = await startSession({ gateway: 'work' });
  expect(gateway.events.some((event) => event.type === 'context')).toBe(false);
  nativeProvider = 'another';
  const thirdParty = await startSession();
  expect(thirdParty.events.some((event) => event.type === 'context')).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

it('opens and resumes while a shared catalog is pending and uses only the current selection', async () => {
  const pending = Promise.withResolvers<unknown>();
  const read = vi.spyOn(Probes.prototype, 'readJson').mockReturnValue(pending.promise);
  const codex = provider();
  const switched: SessionEvent[] = [];
  const session = await codex.start({ cwd: '/work' }, (event) => switched.push(event));
  await session.setModel('gpt-small');
  const measured: SessionEvent[] = [];
  await codex.resume({ cwd: '/other', sessionId: 'th2' }, (event) => measured.push(event));
  current().emit('thread/tokenUsage/updated', {
    threadId: 'th2',
    tokenUsage: { last: { totalTokens: 42 }, modelContextWindow: 123_000 },
  });
  const closed: SessionEvent[] = [];
  const stopped = await codex.start({ cwd: '/work' }, (event) => closed.push(event));
  await stopped.close();
  const gateway: SessionEvent[] = [];
  const moved = await codex.start({ cwd: '/work' }, (event) => gateway.push(event));
  await moved.setGateway('work');
  expect(read).toHaveBeenCalledOnce();
  expect(switched.some((event) => event.type === 'context')).toBe(false);
  pending.resolve(catalog);
  await waitFor(() => switched.some((event) => event.type === 'context'));
  expect(switched.filter((event) => event.type === 'context')).toEqual([
    { type: 'context', used: null, size: 90_000, estimatedSize: true },
  ]);
  expect(measured.filter((event) => event.type === 'context')).toEqual([
    { type: 'context', used: 42, size: 123_000 },
  ]);
  expect([...closed, ...gateway].some((event) => event.type === 'context')).toBe(false);
});

it('reuses a failed catalog lookup briefly and retries it on a later open', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  const read = vi
    .spyOn(Probes.prototype, 'readJson')
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue(catalog);
  const codex = provider();
  const events: SessionEvent[] = [];
  const collect = (event: SessionEvent) => events.push(event);
  await codex.start({ cwd: '/work' }, collect);
  const cwd = read.mock.calls[0]?.[2];
  if (!cwd) throw new Error('No catalog probe was started.');
  await waitFor(() => !existsSync(cwd));
  // The folder can be gone before its removal's callback runs, and the fakes answer in microtasks:
  // let that callback settle the failed lookup before the next open looks at it.
  await new Promise((resolve) => setImmediate(resolve));
  await codex.resume({ cwd: '/work', sessionId: 'th1' }, collect);
  expect(read).toHaveBeenCalledOnce();
  expect(events.some((event) => event.type === 'context')).toBe(false);
  now.mockReturnValue(61_001);
  await codex.start({ cwd: '/work' }, collect);
  await waitFor(() => events.some((event) => event.type === 'context'));
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps a pending model switch across reroutes and ignores notifications from older turns', async () => {
  vi.spyOn(Probes.prototype, 'readJson').mockResolvedValue(catalog);
  const { session, events } = await startSession();
  const state = () => events.reduce(applyEvent, initialSessionState());
  const reroute = (turnId: string, toModel: string) => {
    current().emit('model/rerouted', { threadId: 'th1', turnId, toModel });
  };
  const usage = (turnId: string, used: number) => {
    current().emit('thread/tokenUsage/updated', {
      threadId: 'th1',
      turnId,
      tokenUsage: { last: { totalTokens: used }, modelContextWindow: 85_000 },
    });
  };
  await waitFor(() => state().context?.size === 475_000);
  await session.send('First');
  await session.setModel('gpt-small');
  reroute('turn-1', 'gpt-rerouted');
  usage('turn-1', 900);
  expect(state().model).toBe('gpt-small');
  expect(state().context).toEqual({ used: null, size: 90_000, estimatedSize: true });
  current().emit('turn/completed', completed('turn-1'));
  await session.send('Next');
  expect(current().params('turn/start')?.model).toBe('gpt-small');
  usage('turn-2', 1300);
  reroute('turn-1', 'gpt-default');
  expect(state().model).toBe('gpt-small');
  expect(state().context).toEqual({ used: 1300, size: 85_000 });
  reroute('turn-2', 'gpt-default');
  await waitFor(() => state().context?.size === 475_000);
  expect(state().model).toBe('gpt-default');
  usage('turn-2', 2500);
  current().emit('turn/completed', completed('turn-2'));
  reroute('turn-2', 'gpt-small');
  usage('turn-1', 999);
  expect(state().model).toBe('gpt-default');
  expect(state().context?.used).toBe(2500);
});

it('checks model notifications arriving during turn/start against the new turn id', async () => {
  const { session, events } = await startSession();
  await session.send('First');
  current().emit('turn/completed', completed('turn-1'));
  const starting = session.send('Second');
  current().emit('model/rerouted', { threadId: 'th1', turnId: 'turn-1', toModel: 'old' });
  current().emit('model/rerouted', { threadId: 'th1', turnId: 'turn-2', toModel: 'gpt-small' });
  current().emit('thread/tokenUsage/updated', {
    threadId: 'th1',
    turnId: 'turn-2',
    tokenUsage: { last: { totalTokens: 33 }, modelContextWindow: 85_000 },
  });
  await starting;
  expect(events).not.toContainEqual({ type: 'settings', model: 'old' });
  expect(events.reduce(applyEvent, initialSessionState())).toMatchObject({
    model: 'gpt-small',
    context: { used: 33, size: 85_000 },
  });
});

it('only takes live occupancy from the current thread and model selection', async () => {
  const { events, session } = await startSession();
  const tokenUsage = {
    last: { totalTokens: 13_000 },
    total: { totalTokens: 90_000 },
    modelContextWindow: 475_000,
  };
  current().emit('thread/tokenUsage/updated', { threadId: 'other', tokenUsage });
  current().emit('thread/tokenUsage/updated', { threadId: 'th1', tokenUsage });
  await session.send('Start the turn');
  await session.setModel('gpt-small');
  current().emit('thread/tokenUsage/updated', { threadId: 'th1', turnId: 'turn-1', tokenUsage });
  expect(events.filter((event) => event.type === 'context')).toEqual([
    { type: 'context', used: 13_000, size: 475_000 },
  ]);
});

// One of the fake's models as an option, with the effort it runs when the session chooses none.
function option(id: 'gpt-default' | 'gpt-small', defaultEffort: string, isDefault = false) {
  return {
    ...(id === 'gpt-default'
      ? { id, label: 'Default', description: 'The usual one', efforts: ['low', 'medium'] }
      : { id, label: 'Small', efforts: ['low'] }),
    ...(isDefault ? { default: true } : {}),
    defaultEffort,
  };
}

const completed = (turnId: string) => ({
  threadId: 'th1',
  turn: { id: turnId, items: [], status: 'completed', error: null },
});

const approvalParams = {
  threadId: 'th1',
  turnId: 'turn-1',
  itemId: 'c1',
  startedAtMs: 1,
  kind: 'command',
  environmentId: null,
  command: 'rm -rf build',
  cwd: '/work',
};

// An agent message that carries async questions, as Codex completes it for a call of
// request_user_input_async.
const asyncQuestions = (id: string, questions: { title: string; options: string[] | null }[]) => ({
  threadId: 'th1',
  turnId: 'turn-1',
  item: {
    type: 'agentMessage',
    id,
    text: questions.map((question) => question.title).join('\n'),
    phase: 'final_answer',
    memoryCitation: null,
    delivery: 'async',
    questions,
  },
});

// The text of the turn's message, by the turn's place among those started.
const turnText = (index: number) =>
  (current().params('turn/start', index)?.input as { text?: string }[] | undefined)?.[0]?.text;

const turnsStarted = () => current().calls.filter((call) => call.method === 'turn/start').length;

async function waitFor(condition: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !condition(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  expect(condition()).toBe(true);
}

describe('the Codex provider', () => {
  it('starts a thread in auto with the gateway’s settings, and reports the mode, settings and models', async () => {
    const { session, events } = await startSession({ gateway: 'work', effort: 'high' });
    expect(
      current()
        .calls.slice(0, 2)
        .map((call) => call.method),
    ).toEqual(['initialize', 'initialized']);
    expect(current().params('thread/start')).toEqual({
      cwd: '/work',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandbox: 'workspace-write',
      modelProvider: 'proxy',
      config: {
        model_provider: 'proxy',
        model: 'gpt-proxy',
        model_providers: {
          proxy: {
            base_url: 'https://proxy.example.com/v1',
            experimental_bearer_token: 'secret-token-value',
          },
        },
      },
    });
    // Codex takes the thread's messages through the provider its command line names, which the
    // app-server's command line gives by its id alone; the file's settings go only with the thread.
    expect(current().launch?.args.slice(-4)).toEqual([
      '-c',
      'model_provider="proxy"',
      '-c',
      'model_providers.proxy.name="proxy"',
    ]);
    expect(JSON.stringify(current().launch)).not.toMatch(/secret-token-value|proxy\.example\.com/);
    expect(session.id).toBe('th1');
    expect(events).toEqual([
      { type: 'mode', mode: 'auto' },
      {
        type: 'settings',
        gateway: 'work',
        model: 'gpt-proxy',
        effort: 'high',
        sandbox: 'workspace-write',
      },
      {
        type: 'models',
        models: [
          // The gateway's own model, which the thread runs when it chooses none, since the file's
          // settings go with the thread; Codex does not offer it, so it leads.
          { id: 'gpt-proxy', label: 'gpt-proxy', efforts: [], default: true },
          // Each model's own effort, as nothing names one.
          {
            id: 'gpt-default',
            label: 'Default',
            description: 'The usual one',
            efforts: ['low', 'medium'],
            defaultEffort: 'medium',
          },
          { id: 'gpt-small', label: 'Small', efforts: ['low'], defaultEffort: 'low' },
        ],
      },
    ]);
    expect(current().params('config/read')).toEqual({ cwd: '/work' });
  });

  it('starts a thread on the sandbox level chosen, whatever the mode', async () => {
    await startSession({ mode: 'yolo' });
    expect(current().params('thread/start')).toMatchObject({
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandbox: 'workspace-write',
    });
    await startSession({ sandbox: 'full-access' });
    expect(current().params('thread/start')).toMatchObject({
      approvalPolicy: 'on-request',
      sandbox: 'danger-full-access',
    });
    await startSession({ mode: 'yolo', sandbox: 'read-only' });
    expect(current().params('thread/start')).toMatchObject({
      approvalPolicy: 'never',
      sandbox: 'read-only',
    });
  });

  it('reports the sandbox that Codex’s own settings hold the thread to', async () => {
    heldSandbox = READ_ONLY;
    const { events } = await startSession({ sandbox: 'full-access' });
    expect(events).toContainEqual(expect.objectContaining({ sandbox: 'read-only' }));
  });

  it('keeps a level switched to while a gateway switch resumes the thread', async () => {
    const { session, events } = await startSession();
    duringResume = () => void session.setSandbox('full-access');
    await session.setGateway('work');
    expect(current().params('thread/resume')).toMatchObject({ sandbox: 'workspace-write' });
    expect(events.at(-2)).toMatchObject({ type: 'settings', sandbox: 'full-access' });
    await session.send('hi');
    expect(current().params('turn/start')).toMatchObject({
      sandboxPolicy: { type: 'dangerFullAccess' },
    });
  });

  it('tells Codex’s errors without the gateway file’s text', async () => {
    failStart = 'bad provider secret-token-value';
    await expect(startSession({ gateway: 'work' })).rejects.toThrow('bad provider [hidden]');
    expect(current().closed).toBe(true);
    expect(toolset.opened[0]?.closed).toBe(true);
  });

  it('starts no app-server for a gateway whose provider Codex cannot take from its command line', async () => {
    writeFileSync(
      join(gatewaysDir, 'dotted.toml'),
      ['model_provider = "my.proxy"', '[model_providers."my.proxy"]', 'base_url = "x"'].join('\n'),
    );
    await expect(startSession({ gateway: 'dotted' })).rejects.toThrow(
      'The gateway "dotted" defines a provider whose id Codex CLI cannot take',
    );
    expect(fakes).toHaveLength(0);
    expect(toolset.opened[0]?.closed).toBe(true);
  });

  it('passes gateway MCP servers individually on start, resume and gateway switches', async () => {
    const path = join(gatewaysDir, 'tools.toml');
    const source = [
      'model = "gpt-test"',
      '[mcp_servers.calendar]',
      'command = "fixture-command"',
      'args = ["--local"]',
      '[mcp_servers.calendar.env]',
      'ZONE = "fixture-zone"',
      '[mcp_servers.docs-site]',
      'url = "https://fixture.example.com/mcp"',
      'enabled = false',
      '["mcp_servers.legacy"]',
      'command = "fixture-legacy"',
    ].join('\n');
    writeFileSync(path, source);
    const expected = {
      model: 'gpt-test',
      'mcp_servers.calendar': {
        command: 'fixture-command',
        args: ['--local'],
        env: { ZONE: 'fixture-zone' },
      },
      'mcp_servers.docs-site': { url: 'https://fixture.example.com/mcp', enabled: false },
      'mcp_servers.legacy': { command: 'fixture-legacy' },
    };
    const { session, events } = await startSession({ gateway: 'tools' });
    expect(current().params('thread/start')?.config).toEqual(expected);
    expect(current().launch?.args).toContain('mcp_servers.3mukon-code.required=true');
    expect(JSON.stringify([current().launch, events])).not.toContain('fixture-');
    await session.close();
    const resumed = await provider().resume(
      { sessionId: session.id, cwd: '/work', gateway: 'tools' },
      () => undefined,
    );
    expect(current().params('thread/resume')?.config).toEqual(expected);
    await resumed.setGateway(null);
    expect(current().params('thread/resume')).not.toHaveProperty('config');
    await resumed.setGateway('tools');
    expect(current().params('thread/resume')?.config).toEqual(expected);
    expect(readFileSync(path, 'utf8')).toBe(source);
    await resumed.close();
  });

  it('keeps the app server with an empty table and with literal dots in a gateway server name', async () => {
    const path = join(gatewaysDir, 'tools.toml');
    writeFileSync(path, '[mcp_servers]\n');
    const empty = await startSession({ gateway: 'tools' });
    expect(current().params('thread/start')?.config).toEqual({});
    await empty.session.close();

    writeFileSync(path, '[mcp_servers."my.calendar"]\ncommand = "fixture-command"\n');
    const { session } = await startSession({ gateway: 'tools' });
    const config = current().params('thread/start')?.config;
    expect(config).toEqual({
      mcp_servers: {
        'my.calendar': { command: 'fixture-command' },
        '3mukon-code': {
          url: 'http://127.0.0.1:4000/mcp',
          bearer_token_env_var: 'TOOLSET_3MUKON_CODE_TOKEN',
          default_tools_approval_mode: 'approve',
          required: true,
          tool_timeout_sec: 86400,
        },
      },
    });
    expect(JSON.stringify(config)).not.toContain('credential-');
    await session.close();
  });

  it.each([
    '[mcp_servers.3mukon-code]\nurl = "fixture-value"',
    '["mcp_servers.3mukon-code"]\ncommand = "fixture-value"',
    '"mcp_servers.3mukon-code.url" = "fixture-value"',
  ])('refuses a gateway override of the bound toolset before switching (%#)', async (source) => {
    writeFileSync(join(gatewaysDir, 'conflict.toml'), source);
    const { session } = await startSession();
    const first = current();
    await expect(session.setGateway('conflict')).rejects.toThrow(/reserved.*3mukon-code/);
    expect(first.closed).toBe(false);
    expect(current()).toBe(first);
    await session.close();
  });

  it('starts each session’s app-server with the toolset, its credential in the environment only, and Codex’s bundled computer use off', async () => {
    await startSession();
    const server = 'mcp_servers.3mukon-code';
    expect(current().launch).toEqual({
      args: [
        'plugins.unified-computer-use@openai-bundled.enabled=false',
        `${server}.url="http://127.0.0.1:4000/mcp"`,
        `${server}.bearer_token_env_var="TOOLSET_3MUKON_CODE_TOKEN"`,
        `${server}.default_tools_approval_mode="approve"`,
        `${server}.required=true`,
        `${server}.tool_timeout_sec=86400`,
      ].flatMap((setting) => ['-c', setting]),
      env: { TOOLSET_3MUKON_CODE_TOKEN: 'credential-1' },
    });
    await provider().listSessions('/work', 10);
    expect(current().launch).toBeUndefined();
  });

  it('lists threads newest first without subagents’ threads, and models with the gateway’s own', async () => {
    const codex = provider();
    expect(await codex.listSessions('/work', 10)).toEqual([
      { id: 'a', title: 'First message', cwd: '/work', updatedAt: 100_000 },
      { id: 'b', title: 'Named', cwd: '/work', updatedAt: 50_000 },
    ]);
    expect(current().params('thread/list')).toMatchObject({
      cwd: '/work',
      limit: 10,
      sortKey: 'updated_at',
    });
    expect(current().closed).toBe(true);
    expect((await codex.listModels('work')).map((model) => model.id)).toEqual([
      'gpt-proxy',
      'gpt-default',
      'gpt-small',
    ]);
    expect(current().closed).toBe(true);
    expect(await codex.listGateways()).toEqual(['work']);
  });

  it('marks the model and effort that Codex’s configuration names as the defaults before a session starts', async () => {
    configured = { model: 'gpt-small', effort: 'high' };
    expect(await provider().listModels(null)).toEqual([
      option('gpt-default', 'high'),
      option('gpt-small', 'high', true),
    ]);
    // Before a session has a folder, so without a project's settings.
    expect(current().params('config/read')).toEqual({});
    expect(current().closed).toBe(true);
  });

  it('reads Codex’s configuration for the folder a page would start a session in', async () => {
    configured = { model: 'gpt-small', effort: 'high' };
    project = { folder: '/Users/me/web', model: 'gpt-default', effort: 'low' };
    expect(await provider().listModels(null, '/Users/me/web')).toEqual([
      option('gpt-default', 'low', true),
      option('gpt-small', 'low'),
    ]);
    expect(current().params('config/read')).toEqual({ cwd: '/Users/me/web' });
    // The probe itself runs in a throwaway folder.
    expect(current().cwd).not.toBe('/Users/me/web');
  });

  it('marks a gateway’s own model and effort over Codex’s configuration', async () => {
    configured = { model: 'gpt-small', effort: 'high' };
    writeFileSync(
      join(gatewaysDir, 'quick.toml'),
      ['model = "gpt-default"', 'model_reasoning_effort = "low"'].join('\n'),
    );
    expect(await provider().listModels('quick')).toEqual([
      option('gpt-default', 'low', true),
      option('gpt-small', 'low'),
    ]);
    expect((await provider().listModels('work'))[0]).toEqual({
      id: 'gpt-proxy',
      label: 'gpt-proxy',
      efforts: [],
      default: true,
      defaultEffort: 'high',
    });
  });

  it('puts a configured model that Codex does not offer first, and keeps the catalog’s defaults where Codex does not answer', async () => {
    configured = { model: 'gpt-unlisted', effort: null };
    expect(await provider().listModels(null)).toEqual([
      { id: 'gpt-unlisted', label: 'gpt-unlisted', efforts: [], default: true },
      option('gpt-default', 'medium'),
      option('gpt-small', 'low'),
    ]);
    failConfigRead = 'config/read is not supported';
    expect(await provider().listModels(null)).toEqual([
      option('gpt-default', 'medium', true),
      option('gpt-small', 'low'),
    ]);
  });

  it('reads a thread’s history page by page from a short-lived app-server, with the name Codex keeps for it', async () => {
    const codex = provider();
    expect(await codex.history('th1', '/work')).toEqual([
      { type: 'message', id: 'u1', role: 'user', text: 'Earlier' },
      { type: 'message', id: 'a1', role: 'agent', text: 'Reply' },
    ]);
    expect(current().params('thread/read')).toEqual({ threadId: 'th1', includeTurns: false });
    expect(current().closed).toBe(true);
    threadName = 'Build fixes';
    expect((await codex.history('th1', '/work')).at(-1)).toEqual({
      type: 'title',
      title: 'Build fixes',
    });
  });

  it('writes a title in an ephemeral thread of a short-lived app-server, read-only and never asking, with the model and effort given', async () => {
    const codex = provider();
    const writing = codex.writeTitle?.({
      gateway: null,
      model: 'gpt-small',
      effort: 'low',
      prompt: 'Title this: …',
    });
    await waitFor(() => fakes.length === 1 && current().params('turn/start') !== undefined);
    const probe = current();
    expect(probe.params('thread/start')).toMatchObject({
      ephemeral: true,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      model: 'gpt-small',
      cwd: probe.cwd,
    });
    expect(probe.params('turn/start')).toEqual({
      threadId: 'th1',
      input: [{ type: 'text', text: 'Title this: …', text_elements: [] }],
      effort: 'low',
    });
    probe.emit('item/completed', {
      item: { type: 'agentMessage', id: 'a1', text: 'Fix the build' },
    });
    probe.emit('turn/completed', completed('turn-1'));
    expect(await writing).toBe('Fix the build');
    expect(probe.closed).toBe(true);
  });

  it('writes a title through the gateway’s provider, and fails one whose turn fails, without the file’s text', async () => {
    const codex = provider();
    const writing = codex.writeTitle?.({ gateway: 'work', model: null, effort: null, prompt: 'x' });
    await waitFor(() => fakes.length === 1 && current().params('turn/start') !== undefined);
    const probe = current();
    expect(probe.launch?.args).toEqual(expect.arrayContaining(['model_provider="proxy"']));
    expect(probe.params('thread/start')).toMatchObject({ modelProvider: 'proxy' });
    expect(probe.params('thread/start')).not.toHaveProperty('model');
    expect(probe.params('turn/start')).not.toHaveProperty('effort');
    probe.emit('turn/completed', {
      threadId: 'th1',
      turn: { id: 'turn-1', items: [], status: 'failed', error: { message: 'Overloaded' } },
    });
    await expect(writing).rejects.toThrow('Overloaded');
    await expect(writing).rejects.not.toThrow('secret-token-value');
  });

  it('fails a title whose thread starts a tool, and stops its app-server', async () => {
    const codex = provider();
    const writing = codex.writeTitle?.({ gateway: null, model: null, effort: null, prompt: 'x' });
    await waitFor(() => fakes.length === 1 && current().params('turn/start') !== undefined);
    current().emit('item/started', {
      item: { type: 'commandExecution', id: 'c1', command: 'ls', status: 'inProgress' },
    });
    await expect(writing).rejects.toThrow('started a tool');
    expect(current().closed).toBe(true);
  });

  it('resumes a thread and replays its history, page by page', async () => {
    const events: SessionEvent[] = [];
    const session = await provider().resume(
      { cwd: '/work', sessionId: 'th1', sandbox: 'read-only' },
      (event) => {
        events.push(event);
      },
    );
    expect(session.id).toBe('th1');
    expect(current().params('thread/resume')).toMatchObject({
      threadId: 'th1',
      excludeTurns: true,
      sandbox: 'read-only',
    });
    expect(current().params('thread/turns/list', 1)).toMatchObject({
      cursor: 'page2',
      itemsView: 'full',
    });
    expect(events.slice(0, 3)).toEqual([
      { type: 'message', id: 'u1', role: 'user', text: 'Earlier' },
      { type: 'message', id: 'a1', role: 'agent', text: 'Reply' },
      { type: 'replay-finished' },
    ]);
  });
});

describe('a Codex session', () => {
  it('sends a message’s images as data URLs after its text, and shows them with it', async () => {
    const { session, events } = await startSession();
    const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
    await session.send('Look', [image]);
    expect(current().params('turn/start')).toMatchObject({
      input: [
        { type: 'text', text: 'Look', text_elements: [] },
        { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=' },
      ],
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'message', role: 'user', images: [image] }),
    );
  });

  it('sends a chosen effort and the reasoning summaries with the first turn, and ends the turn when Codex says so', async () => {
    const { session, events } = await startSession({ effort: 'high' });
    await session.send('hi');
    expect(current().params('turn/start')).toEqual({
      threadId: 'th1',
      input: [{ type: 'text', text: 'hi', text_elements: [] }],
      effort: 'high',
      summary: 'auto',
    });
    current().emit('turn/completed', completed('turn-1'));
    expect(events.at(-1)).toEqual({ type: 'turn-ended', outcome: 'completed' });
    await session.send('again');
    expect(current().params('turn/start')).toEqual({
      threadId: 'th1',
      input: [{ type: 'text', text: 'again', text_elements: [] }],
    });
  });

  it('asks for reasoning summaries at Codex’s automatic level with the first turn on each app-server without a gateway', async () => {
    const { session } = await startSession();
    const summaries = () => current().params('turn/start')?.summary;
    const turn = async (text: string, id: string) => {
      await session.send(text);
      const asked = summaries();
      current().emit('turn/completed', completed(id));
      return asked;
    };
    expect(await turn('one', 'turn-1')).toBe('auto');
    expect(await turn('two', 'turn-2')).toBeUndefined();
    await session.setGateway('work');
    expect(await turn('three', 'turn-3')).toBeUndefined();
    await session.setGateway(null);
    expect(await turn('four', 'turn-4')).toBe('auto');
    expect(await turn('five', 'turn-5')).toBeUndefined();
    // Resumed on its earlier gateway after the new one failed, the thread is on a new app-server too.
    failResume = new Error('cannot reach the gateway');
    await expect(session.setGateway('work')).rejects.toThrow('cannot reach the gateway');
    expect(await turn('six', 'turn-6')).toBe('auto');
  });

  it('leaves reasoning summaries to a level Codex’s configuration names, and asks for none through a gateway', async () => {
    configuredSummary = 'none';
    const named = await startSession();
    await named.session.send('one');
    expect(current().params('turn/start')).not.toHaveProperty('summary');
    await named.session.close();
    configuredSummary = null;
    const gateway = await startSession({ gateway: 'work' });
    await gateway.session.send('one');
    expect(current().params('turn/start')).not.toHaveProperty('summary');
  });

  it('carries a switched model, effort and mode with the next turn, defaults included', async () => {
    const { session } = await startSession();
    await session.setModel('gpt-small');
    await session.setEffort('low');
    await session.setMode('yolo');
    await session.send('one');
    expect(current().params('turn/start')).toMatchObject({
      model: 'gpt-small',
      effort: 'low',
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
    });
    expect(current().params('turn/start')).not.toHaveProperty('sandboxPolicy');
    current().emit('turn/completed', completed('turn-1'));
    await session.setModel(null);
    await session.setEffort(null);
    await session.setMode('auto');
    await session.send('two');
    expect(current().params('turn/start')).toMatchObject({
      model: 'gpt-default',
      effort: 'medium',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
    });
  });

  it('marks the defaults Codex’s configuration names for the session’s folder, and sends them back as the defaults', async () => {
    configured = { model: 'gpt-small', effort: 'high' };
    const { session, events } = await startSession();
    expect(current().params('config/read')).toEqual({ cwd: '/work' });
    expect(events).toContainEqual({
      type: 'models',
      models: [option('gpt-default', 'high'), option('gpt-small', 'high', true)],
    });
    await session.setModel('gpt-default');
    await session.setEffort('low');
    await session.send('one');
    current().emit('turn/completed', completed('turn-1'));
    await session.setModel(null);
    await session.setEffort(null);
    await session.send('two');
    expect(current().params('turn/start')).toMatchObject({ model: 'gpt-small', effort: 'high' });
  });

  it('marks the gateway’s defaults as a switch moves the thread to it', async () => {
    configured = { model: 'gpt-small', effort: 'high' };
    const { session, events } = await startSession();
    await session.setGateway('work');
    expect(events.at(-1)).toEqual({
      type: 'models',
      models: [
        { id: 'gpt-proxy', label: 'gpt-proxy', efforts: [], default: true, defaultEffort: 'high' },
        option('gpt-default', 'high'),
        option('gpt-small', 'high'),
      ],
    });
    await session.setModel(null);
    await session.send('one');
    expect(current().params('turn/start')).toMatchObject({ model: 'gpt-proxy' });
  });

  it('carries a switched sandbox with the next turn, without the mode, as Codex shaped it', async () => {
    const { session, events } = await startSession();
    await session.send('one');
    await session.setSandbox('read-only');
    expect(events.at(-1)).toEqual({ type: 'settings', sandbox: 'read-only' });
    expect(current().calls.filter((call) => call.method === 'turn/start')).toHaveLength(1);
    current().emit('turn/completed', completed('turn-1'));
    await session.send('two');
    expect(current().params('turn/start')).toMatchObject({ sandboxPolicy: READ_ONLY });
    expect(current().params('turn/start')).not.toHaveProperty('approvalPolicy');
    current().emit('turn/completed', completed('turn-2'));
    await session.setSandbox('full-access');
    await session.send('three');
    expect(current().params('turn/start')).toMatchObject({
      sandboxPolicy: { type: 'dangerFullAccess' },
    });
    current().emit('turn/completed', completed('turn-3'));
    // The thread started in workspace-write, so the policy Codex gave it then comes back.
    await session.setSandbox('workspace-write');
    await session.send('four');
    expect(current().params('turn/start')).toMatchObject({ sandboxPolicy: WORKSPACE });
    current().emit('turn/completed', completed('turn-4'));
    await session.send('five');
    expect(current().params('turn/start')).not.toHaveProperty('sandboxPolicy');
  });

  it('sends Codex’s default policy for a level the thread never had', async () => {
    const { session } = await startSession({ sandbox: 'read-only' });
    await session.setSandbox('workspace-write');
    await session.send('one');
    expect(current().params('turn/start')).toMatchObject({
      sandboxPolicy: { ...WORKSPACE, writableRoots: [], networkAccess: false },
    });
  });

  it('shows the parent’s subagent activity and keeps the subagent’s own work out of the session', async () => {
    const { session, events } = await startSession();
    await session.send('Review');
    const parent = { threadId: session.id, turnId: 'turn-1' };
    const child = { threadId: 'child', turnId: 'child-turn' };
    const before = events.length;
    current().emit('item/completed', {
      ...parent,
      item: {
        type: 'subAgentActivity',
        id: 'start',
        kind: 'started',
        model: null,
        agentThreadId: child.threadId,
      },
    });
    current().emit('item/reasoning/summaryTextDelta', {
      ...child,
      itemId: 'thought',
      summaryIndex: 0,
      delta: 'Checking',
    });
    current().emit('item/started', {
      ...child,
      item: { type: 'commandExecution', id: 'cmd', command: 'pwd', commandActions: [] },
    });
    current().emit('item/commandExecution/outputDelta', {
      ...child,
      itemId: 'cmd',
      delta: '/work',
    });
    current().emit('item/agentMessage/delta', { ...child, itemId: 'reply', delta: 'Found' });
    current().emit('item/completed', {
      ...child,
      item: { type: 'agentMessage', id: 'reply', text: 'Found it', questions: null },
    });
    current().emit('item/completed', {
      ...asyncQuestions('ask', [{ title: 'Continue?', options: null }]),
      ...child,
    });
    current().emit('item/agentMessage/delta', { ...parent, itemId: 'main', delta: 'Reviewing' });
    expect(events.slice(before)).toMatchObject([
      { type: 'tool', title: 'subagent started' },
      { type: 'message-delta', role: 'agent', text: 'Reviewing' },
    ]);
    await session.close();
  });

  it('retains edit details for child approvals without mixing activity or reusing parent diffs', async () => {
    const { session, events } = await startSession();
    const changes = (name: string) => [
      { path: '/work/' + name, kind: { type: 'add' }, diff: name + '\n' },
    ];
    const item = { type: 'fileChange', id: 'same', status: 'inProgress' };
    const parent = { threadId: session.id, turnId: 't', itemId: item.id };
    const child = { ...parent, threadId: 'child' };
    current().emit('item/started', {
      ...parent,
      item: { ...item, changes: changes('parent.txt') },
    });
    const before = events.length;
    current().emit('item/started', { ...child, item: { ...item, changes: changes('draft.txt') } });
    current().emit('item/fileChange/patchUpdated', { ...child, changes: changes('final.txt') });
    expect(events).toHaveLength(before);
    for (const [params, name] of [
      [child, 'final.txt'],
      [parent, 'parent.txt'],
    ] as const) {
      const answer = current().ask('item/fileChange/requestApproval', params, name);
      const approval = events.at(-1);
      if (approval?.type !== 'approval-requested') throw new Error('Expected an edit request.');
      expect(approval.request.paths).toEqual([name]);
      expect(approval.request.diff).toContain('+' + name);
      await session.answerApproval(name, { decision: 'deny' });
      await answer;
    }
    current().emit('turn/completed', { ...completed('t'), threadId: child.threadId });
    const late = current().ask('item/fileChange/requestApproval', child, 'late');
    expect(events.at(-1)).toMatchObject({ type: 'approval-requested' });
    expect(events.at(-1)).not.toHaveProperty('request.paths');
    await session.close();
    await late;
  });

  it('keeps steering the parent turn after a subagent finishes', async () => {
    const { session, events } = await startSession();
    await session.send('Start');
    current().emit('turn/completed', { ...completed('child-turn'), threadId: 'child' });
    await session.send('Also check the tests');
    expect(current().params('turn/steer')).toMatchObject({
      threadId: session.id,
      expectedTurnId: 'turn-1',
    });
    expect(turnsStarted()).toBe(1);
    current().emit('turn/completed', completed('turn-1'));
    expect(events.filter((event) => event.type === 'turn-ended')).toEqual([
      { type: 'turn-ended', outcome: 'completed' },
    ]);
    await session.close();
  });

  it('asks the user for approvals in auto and allows them by itself in yolo', async () => {
    const { session, events } = await startSession();
    const first = current().ask('item/commandExecution/requestApproval', approvalParams, 5);
    expect(events.at(-1)).toMatchObject({
      type: 'approval-requested',
      request: { id: '5', command: 'rm -rf build' },
    });
    await session.answerApproval('5', { decision: 'allow-for-session' });
    expect(await first).toEqual({ decision: 'acceptForSession' });
    const waiting = current().ask('item/commandExecution/requestApproval', approvalParams, 6);
    await session.setMode('yolo');
    expect(await waiting).toEqual({ decision: 'accept' });
    expect(events).toContainEqual({
      type: 'request-resolved',
      requestId: '6',
      outcome: 'answered',
    });
    const count = events.length;
    expect(
      await current().ask(
        'item/fileChange/requestApproval',
        { ...approvalParams, reason: null },
        7,
      ),
    ).toEqual({
      decision: 'accept',
    });
    expect(events).toHaveLength(count);
  });

  it('asks Codex’s questions and cancels what Codex resolves by itself', async () => {
    const { session, events } = await startSession();
    const question = current().ask(
      'item/tool/requestUserInput',
      {
        threadId: 'th1',
        turnId: 'turn-1',
        itemId: 'q',
        isBlocking: true,
        autoResolutionMs: null,
        questions: [
          {
            id: 'style',
            header: '',
            question: 'Tabs?',
            isOther: false,
            isSecret: false,
            options: [{ label: 'Tabs', description: '' }],
          },
        ],
      },
      'q-1',
    );
    expect(events.at(-1)).toMatchObject({ type: 'question-asked', request: { id: 'q-1' } });
    await session.answerQuestion('q-1', {
      decision: 'answer',
      answers: { style: { selected: ['Tabs'] } },
    });
    expect(await question).toEqual({ answers: { style: { answers: ['Tabs'] } } });
    const approval = current().ask('item/commandExecution/requestApproval', approvalParams, 8);
    current().emit('serverRequest/resolved', { threadId: 'th1', requestId: 8 });
    expect(await approval).toEqual({ decision: 'decline' });
    expect(events.at(-1)).toEqual({
      type: 'request-resolved',
      requestId: '8',
      outcome: 'cancelled',
    });
    expect(await current().ask('mcpServer/elicitation/request', {}, 9)).toMatchObject({
      action: 'decline',
    });
    await expect(current().ask('attestation/generate', {}, 10)).rejects.toThrow('does not answer');
  });

  it('asks Codex’s async questions, and sends the answer given during the turn into it', async () => {
    const { session, events } = await startSession();
    await session.send('Ask me');
    current().emit(
      'item/completed',
      asyncQuestions('call-1', [{ title: 'Which?', options: ['A', 'B'] }]),
    );
    expect(events.at(-1)).toEqual({
      type: 'question-asked',
      request: {
        id: 'async-call-1',
        questions: [
          {
            id: '0',
            text: 'Which?',
            options: [{ label: 'A' }, { label: 'B' }],
            multiSelect: false,
            freeText: true,
            secret: false,
          },
        ],
        requestedAt: expect.any(Number) as number,
        byMessage: true,
      },
    });
    await session.answerQuestion('async-call-1', {
      decision: 'answer',
      answers: { '0': { selected: ['B'], text: ' in blue ' } },
    });
    expect(events).toContainEqual({
      type: 'request-resolved',
      requestId: 'async-call-1',
      outcome: 'answered',
    });
    await waitFor(() => current().params('turn/steer') !== undefined);
    expect(current().params('turn/steer')).toMatchObject({
      threadId: 'th1',
      expectedTurnId: 'turn-1',
      input: [{ type: 'text', text: 'B\nin blue', text_elements: [] }],
    });
    expect(turnsStarted()).toBe(1);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'message', role: 'user', text: 'B\nin blue' }),
    );
  });

  it('sends a message during a turn into it, with its images, and one Codex takes into no turn with the next', async () => {
    const { session, events } = await startSession();
    await session.send('Fix the build');
    await session.send('Also the lint', [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }]);
    expect(current().params('turn/steer')).toMatchObject({
      expectedTurnId: 'turn-1',
      input: [
        { type: 'text', text: 'Also the lint', text_elements: [] },
        { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=' },
      ],
    });
    expect(events.filter((event) => event.type === 'turn-started')).toHaveLength(1);
    // Codex refuses a message into a turn that cannot take one; it starts the next turn.
    failSteer = 'The active turn cannot be steered.';
    await session.send('And the docs');
    expect(turnsStarted()).toBe(1);
    current().emit('turn/completed', completed('turn-1'));
    await waitFor(() => turnsStarted() === 2);
    expect(turnText(-1)).toBe('And the docs');
    expect(events.flatMap((event) => (event.type === 'message' ? [event.text] : []))).toEqual([
      'Fix the build',
      'Also the lint',
      'And the docs',
    ]);
    // Once the turn has ended, a message starts a turn of its own.
    current().emit('turn/completed', completed('turn-2'));
    await session.send('Thanks');
    expect(turnsStarted()).toBe(3);
  });

  it('keeps async questions open after their turn, and takes a message of the user’s own as the reply', async () => {
    const { session, events } = await startSession();
    await session.send('Ask me');
    current().emit(
      'item/completed',
      asyncQuestions('call-1', [
        { title: 'Name?', options: null },
        { title: 'Colour?', options: ['Red'] },
      ]),
    );
    current().emit(
      'item/completed',
      asyncQuestions('call-2', [{ title: 'Sure?', options: ['Yes'] }]),
    );
    current().emit('item/completed', asyncQuestions('call-3', [{ title: 'Skip?', options: null }]));
    current().emit('turn/completed', completed('turn-1'));
    expect(events.filter((event) => event.type === 'request-resolved')).toEqual([]);
    await session.answerQuestion('async-call-1', {
      decision: 'answer',
      answers: { '0': { selected: [], text: 'Ada' }, '1': { selected: ['Red'] } },
    });
    expect(turnText(-1)).toBe('Name?\nAda\n\nColour?\nRed');
    current().emit('turn/completed', completed('turn-2'));
    await session.answerQuestion('async-call-3', { decision: 'decline' });
    expect(turnsStarted()).toBe(2);
    await session.send('Never mind');
    expect(events).toContainEqual({
      type: 'request-resolved',
      requestId: 'async-call-2',
      outcome: 'answered',
    });
    await expect(session.answerQuestion('async-call-2', { decision: 'decline' })).rejects.toThrow(
      'No question async-call-2 is waiting.',
    );
    current().emit(
      'item/completed',
      asyncQuestions('call-4', [{ title: 'Later?', options: null }]),
    );
    await session.close();
    expect(events).toContainEqual({
      type: 'request-resolved',
      requestId: 'async-call-4',
      outcome: 'cancelled',
    });
  });

  it('switches the gateway between turns by resuming the thread on a new app-server', async () => {
    const { session, events } = await startSession();
    await session.send('hi');
    current().emit('turn/completed', completed('turn-1'));
    const first = current();
    await session.setSandbox('read-only');
    await session.setGateway('work');
    expect(fakes).toHaveLength(2);
    expect(first.closed).toBe(true);
    expect(current().params('thread/resume')).toMatchObject({
      threadId: 'th1',
      excludeTurns: true,
      sandbox: 'read-only',
      modelProvider: 'proxy',
      config: { model: 'gpt-proxy' },
    });
    expect(events).toContainEqual({
      type: 'settings',
      gateway: 'work',
      model: 'gpt-proxy',
      sandbox: 'read-only',
    });
    expect(events.some((event) => event.type === 'closed' || event.type === 'error')).toBe(false);
    // The new process rotates the transport access while keeping the app owner.
    expect(toolset.opened).toHaveLength(2);
    expect(toolset.opened[0]?.closed).toBe(true);
    expect(toolset.opened[1]?.closed).toBe(false);
    expect(current().launch).toEqual({
      args: [
        ...(first.launch?.args ?? []),
        '-c',
        'model_provider="proxy"',
        '-c',
        'model_providers.proxy.name="proxy"',
      ],
      env: { TOOLSET_3MUKON_CODE_TOKEN: 'credential-2' },
    });
    await session.send('again');
    expect(current().params('turn/start')).toMatchObject({ threadId: 'th1' });
  });

  it('resumes the thread on its earlier gateway when the new one fails', async () => {
    failResume = new Error('cannot reach secret-token-value');
    const { session, events } = await startSession();
    await expect(session.setGateway('work')).rejects.toThrow('cannot reach [hidden]');
    expect(fakes).toHaveLength(3);
    expect(fakes.slice(0, 2).every((fake) => fake.closed)).toBe(true);
    expect(current().params('thread/resume')).not.toHaveProperty('modelProvider');
    expect(current().launch?.args).not.toContain('model_provider="proxy"');
    expect(events.some((event) => event.type === 'closed' || event.type === 'error')).toBe(false);
    await session.send('still here');
    expect(current().params('turn/start')).toMatchObject({ threadId: 'th1' });
  });

  it('stays on its gateway, and says why, when Codex keeps the thread on the provider it started with', async () => {
    failResume = new CodexError(
      'This chat uses openai, but your current provider is proxy. Switch to openai to continue.',
      'modelProviderMismatch',
    );
    const { session, events } = await startSession();
    const why =
      'Codex CLI keeps this session on the model provider it started with, so it stays on Codex CLI\'s own configuration; the gateway "work" applies to new sessions.';
    await expect(session.setGateway('work')).rejects.toThrow(why);
    expect(fakes).toHaveLength(3);
    expect(current().launch?.args).not.toContain('model_provider="proxy"');
    expect(events).toContainEqual({ type: 'error', message: why });
    expect(events.some((event) => event.type === 'closed')).toBe(false);
    expect(events.some((event) => event.type === 'settings' && event.gateway === 'work')).toBe(
      false,
    );
    await session.send('still here');
    expect(current().params('turn/start')).toMatchObject({ threadId: 'th1' });
  });

  it('switches a gateway asked for during a turn once the turn has ended', async () => {
    const { session, events } = await startSession();
    await session.send('hi');
    await session.setGateway('work');
    expect(fakes).toHaveLength(1);
    current().emit('turn/completed', completed('turn-1'));
    await waitFor(() =>
      events.some((event) => event.type === 'settings' && event.gateway === 'work'),
    );
    expect(fakes).toHaveLength(2);
  });

  it('tells the agent of new messages in an input of its own, beside a message or in a turn of the app’s own', async () => {
    const { session, events } = await startSession();
    const notice = { id: 'n1', from: 'child', fromTitle: 'Tests', summary: 'Done', sentAt: 1 };
    const context = { presentationNotices: [], inboxNotices: [notice] };
    await session.send('Go on', [], context, {
      messageId: 'u1',
      accepted: vi.fn(),
      failed: vi.fn(),
    });
    expect(events).toContainEqual({ type: 'message', id: 'u1', role: 'user', text: 'Go on' });
    expect(current().params('turn/start')?.input).toEqual([
      expect.objectContaining({
        type: 'text',
        text_elements: [expect.objectContaining({ placeholder: '3mukon-code:inbox' })],
      }),
      { type: 'text', text: 'Go on', text_elements: [] },
    ]);
    const input = current().params('turn/start')?.input as { text: string }[];
    expect(JSON.parse(input[0]?.text ?? '')).toMatchObject({ messages: [notice] });
    const delivery = { accepted: vi.fn(), failed: vi.fn() };
    await expect(session.deliverContext?.(context, delivery)).rejects.toThrow('turn is running');
    current().emit('turn/completed', completed('turn-1'));
    await waitFor(() => events.filter((event) => event.type === 'turn-ended').length === 1);
    const messages = events.filter((event) => event.type === 'message').length;
    await session.deliverContext?.(context, delivery);
    expect(delivery.accepted).toHaveBeenCalledOnce();
    expect(current().params('turn/start')?.input).toEqual([
      expect.objectContaining({
        text_elements: [expect.objectContaining({ placeholder: '3mukon-code:inbox' })],
      }),
    ]);
    expect(events.filter((event) => event.type === 'message')).toHaveLength(messages);
    expect(events.filter((event) => event.type === 'turn-started')).toHaveLength(2);
  });

  it('steers with a marked summary only and releases a refused steer to the host', async () => {
    const { session, events } = await startSession();
    await session.send('Continue the task');
    const notice = { id: 'n1', from: 'child', fromTitle: 'Review', summary: 'Ready', sentAt: 1 };
    const context = { presentationNotices: [], inboxNotices: [notice] };
    const delivery = { accepted: vi.fn(), failed: vi.fn() };
    await session.steerContext?.(context, delivery);
    expect(current().params('turn/steer')).toMatchObject({
      expectedTurnId: 'turn-1',
      input: [{ text_elements: [{ placeholder: '3mukon-code:inbox' }] }],
    });
    expect(delivery.accepted).toHaveBeenCalledOnce();
    failSteer = 'The turn cannot be steered';
    await session.steerContext?.(context, delivery);
    expect(delivery.failed).toHaveBeenCalledOnce();
    expect(turnsStarted()).toBe(1);
    expect(events.filter((e) => e.type === 'message' && e.role === 'user')).toHaveLength(1);
  });

  it('gives the thread a name, which Codex keeps as the session’s title', async () => {
    const { session } = await startSession();
    await session.setTitle?.('Build fixes');
    expect(current().params('thread/name/set')).toEqual({ threadId: 'th1', name: 'Build fixes' });
  });

  it('closes when closed, and reports an unexpected exit, cancelling what was open', async () => {
    const closing = await startSession();
    await closing.session.close();
    expect(closing.events.at(-1)).toEqual({ type: 'closed' });
    const failing = await startSession();
    const approval = current().ask('item/commandExecution/requestApproval', approvalParams, 11);
    current().stop('Codex CLI stopped unexpectedly (exit code 1).');
    expect(await approval).toEqual({ decision: 'decline' });
    expect(failing.events.slice(-2)).toEqual([
      { type: 'request-resolved', requestId: '11', outcome: 'cancelled' },
      { type: 'closed', error: 'Codex CLI stopped unexpectedly (exit code 1).' },
    ]);
  });
});

describe('Codex’s account through the adapter', () => {
  it('asks a running session’s app-server, or else a short-lived one, and passes on what turns report of the account', async () => {
    const codex = provider();
    const news: AccountNews[] = [];
    codex.onAccountNews((heard) => {
      news.push(heard);
    });
    expect(await codex.readAccount(true)).toEqual({
      signIn: { state: 'signed-in', method: 'subscription' },
      usage: { windows: [{ span: 'five-hour', used: 40, resetsAt: 20_000 }], resets: 1 },
    });
    const probe = current();
    expect(probe.closed).toBe(true);
    expect(probe.cwd).toContain('codex-account-');
    const session = await codex.start({ cwd: '/work' }, () => undefined);
    const running = current();
    await codex.readAccount(false);
    expect(await codex.resetLimits?.()).toBe('reset');
    expect(current()).toBe(running);
    expect(running.calls.map((call) => call.method)).toEqual(
      expect.arrayContaining(['account/read', 'account/rateLimitResetCredit/consume']),
    );
    running.emit('account/rateLimits/updated', {
      rateLimits: {
        primary: { usedPercent: 91, windowDurationMins: 300, resetsAt: 30 },
        secondary: null,
      },
    });
    running.emit('error', {
      error: { message: 'Unauthorized', codexErrorInfo: 'unauthorized', additionalDetails: null },
      willRetry: false,
      threadId: 'th1',
      turnId: 'turn-1',
    });
    expect(news).toEqual([
      { type: 'usage', windows: [{ span: 'five-hour', used: 91, resetsAt: 30_000 }] },
      { type: 'signed-out' },
    ]);
    await session.close();
    await codex.readAccount(false);
    expect(current()).not.toBe(running);
    expect(await codex.signInCommand()).toEqual({ file: '/test/codex', args: ['login'] });
  });
});

// An app-server whose model list runs until it stops, and which exits only once the test lets it,
// as Codex takes its time to.
class SlowCodex extends FakeCodex {
  private stopListing: (error: Error) => void = () => undefined;

  constructor(
    cwd: string,
    handlers: RpcHandlers,
    launch: Launch | undefined,
    private readonly exited: Promise<void>,
  ) {
    super(cwd, handlers, launch);
  }

  override request<Result>(method: string, params: unknown): Promise<Result> {
    if (method !== 'model/list') return super.request(method, params);
    this.calls.push({ method, params: params as Params });
    return new Promise<Result>((_resolve, reject) => {
      this.stopListing = reject;
    });
  }

  override async close(): Promise<void> {
    await this.exited;
    this.stopListing(new Error('Codex CLI has stopped.'));
    await super.close();
  }
}

describe('closing the Codex provider', () => {
  it('stops a short-lived app-server as it closes, waits for it to exit, and starts no more', async () => {
    let exit: () => void = () => undefined;
    const exited = new Promise<void>((resolve) => {
      exit = resolve;
    });
    const codex = createCodexProvider({
      toolset,
      gatewaysDir,
      startRpc: (cwd, handlers, launch) => {
        const fake = new SlowCodex(cwd, handlers, launch, exited);
        fakes.push(fake);
        return fake;
      },
    });
    const listing = codex.listModels(null);
    await waitFor(() => fakes.at(-1)?.calls.some((call) => call.method === 'model/list') === true);
    let closed = false;
    const closing = codex.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(closed).toBe(false);
    exit();
    await closing;
    await expect(listing).rejects.toThrow('stopped');
    expect(current().closed).toBe(true);
    await expect(codex.listModels(null)).rejects.toThrow('closed');
    expect(fakes).toHaveLength(1);
  });
});
