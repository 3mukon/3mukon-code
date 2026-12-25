import { basename } from 'node:path';
import { z } from 'zod';
import type { ChromeProfileConnection } from '../../browser/main/chrome-profile';
import {
  EmbeddedBrowser,
  type BrowserIncident,
  type BrowserResources,
} from '../../browser/main/embedded';
import { displayAddress, refused, webAddress, type EmbeddedEngine } from '../../browser/main/page';
import { SCRIPT_LIMITS } from '../../browser/main/page-script';
import type { BrowserTabRef } from '../../browser/shared/browser';
import type { FileService } from '../../files/main/files';
import type { ArgumentReason } from '../../sessions/shared/automation';
import type { AutomationBroker } from '../../toolset/main/broker';
import type {
  AutomationTool,
  ExecutionContext,
  ExecutionPlan,
  ToolEffects,
} from '../../toolset/main/execution';

const target = z
  .strictObject({
    kind: z.literal('browser-tab'),
    id: z.uuid(),
    generation: z.int().positive(),
  })
  .describe('The tab, by the handle browser_open gave.');
// Where an address of Chrome's own pages goes instead, which a tab never opens.
const ownPages = 'Chrome’s own pages, such as chrome://settings, are for the computer tools.';
const url = z
  .string()
  .max(4096)
  .refine((value) => webAddress(value) !== null, {
    message: 'Use an HTTP or HTTPS URL without embedded credentials.',
    // Given back with the argument, so that the refusal says why.
    params: { reason: 'not-web-address' satisfies ArgumentReason },
  })
  .describe(`The page’s address: an HTTP or HTTPS URL. ${ownPages}`);
const element = z.int().min(1).max(64);
const script = z
  .string()
  .min(1)
  .refine((value) => Buffer.byteLength(value) <= SCRIPT_LIMITS.sourceBytes, {
    message: 'Keep the script within 32 KiB.',
  })
  .describe('The JavaScript to run, as you would type it into the developer console.');
const action = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('click'), element }),
    z.strictObject({ kind: z.literal('type'), element, text: z.string().max(4096) }),
    z.strictObject({ kind: z.literal('scroll'), deltaY: z.int().min(-4000).max(4000) }),
  ])
  .describe(
    'What to do: click an element, or replace a text field’s contents, by its reference in that snapshot; or scroll the page by deltaY pixels.',
  );
const metadata: ExecutionPlan = {
  operation: null,
  effect: 'metadata',
  delivery: 'background',
  mayActivate: false,
};
function tabPlan(
  ref: BrowserTabRef,
  effect: 'observe' | 'navigate' | 'mutate',
  inPanel: boolean,
): ExecutionPlan {
  return {
    target: ref,
    operation: 'browser-tab',
    effect,
    delivery: 'background',
    mayActivate: false,
    ...(inPanel ? { inPanel: true } : {}),
  };
}
// What each browser tool does to its surroundings: every one but closing reaches the web; reading a
// page changes nothing, and acting on it or running a script in it may change what the site holds.
const EFFECTS = {
  browser_open: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  browser_navigate: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  browser_snapshot: { readOnlyHint: true, openWorldHint: true },
  browser_screenshot: { readOnlyHint: true, openWorldHint: true },
  browser_act: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  browser_evaluate: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  browser_close: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
} satisfies Record<string, ToolEffects>;

function define<S extends z.ZodObject>(
  name: keyof typeof EFFECTS,
  description: string,
  inputSchema: S,
  plan: (args: z.output<S>, owner: string) => ExecutionPlan,
  execute: (args: z.output<S>, context: ExecutionContext) => ReturnType<AutomationTool['execute']>,
): AutomationTool {
  return {
    name,
    family: 'browser',
    description,
    annotations: EFFECTS[name],
    inputSchema,
    availability: { tools: 'ready', images: 'supported' },
    plan: (args, owner) => plan(inputSchema.parse(args), owner),
    execute: (args, context) => execute(inputSchema.parse(args), context),
  };
}
function incidents(context: ExecutionContext) {
  return (incident: BrowserIncident) => {
    if (incident === 'popup-activated' || incident === 'target-activated') {
      context.report({
        kind: 'target-self-activated',
        cause: incident === 'popup-activated' ? 'popup' : 'unknown',
      });
    } else {
      context.report({ kind: 'dialog-dismissed', dialog: incident });
    }
  };
}

// Whether a panel of the session shows its tab, which a call records as it is made.
type InPanel = (owner: string, tab: BrowserTabRef) => boolean;
type ReadHtml = FileService['browserHtml'];
const htmlPath = /^\/.*\.[hH][tT][mM][lL]?$/;
// Why a file cannot open, so that the agent knows its next step.
const htmlReasons = {
  outside: 'html-outside-workspaces',
  binary: 'html-requires-utf8-text',
  'too-large': 'html-too-large',
} satisfies Record<string, ArgumentReason>;

export function embeddedBrowser(
  engine: EmbeddedEngine,
  getBroker: () => AutomationBroker,
  chrome?: ChromeBrowser,
  inPanel: InPanel = () => false,
  readHtml?: ReadHtml,
) {
  const resources: BrowserResources = {
    register: (owner, spec) => getBroker().register(owner, spec),
    changed: (owner, tab, change) => {
      getBroker().targetChanged(owner, tab, change);
    },
    describe: (owner, tab, name, address) => {
      getBroker().describeBrowserTab(owner, tab, name, address);
    },
    observation: (owner, tab) => getBroker().observation(owner, tab),
    ended: (owner, tab, reason) => getBroker().targetEnded(owner, tab, reason),
    takeover: (owner, tab) => getBroker().takeover(owner, tab),
    handBack: (owner, tab) => getBroker().handBack(owner, tab),
  };
  const browser = new EmbeddedBrowser(engine, resources);
  return { browser, tools: browserTools(browser, chrome, inPanel, readHtml) };
}

type ChromeBrowser = Pick<ChromeProfileConnection, 'liveTab' | 'requirement'>;
const chromeSetup = {
  kind: 'setup',
  requirement: { kind: 'browser', browser: 'chrome', step: 'connect' },
} as const;

export function browserTools(
  browser: EmbeddedBrowser,
  chrome?: ChromeBrowser,
  inPanel: InPanel = () => false,
  readHtml?: ReadHtml,
): AutomationTool[] {
  return [
    define(
      'browser_open',
      "Open a website, localhost app or interactive local HTML file in a background browser tab. To show it to the user, call panel_present with kind browser and the returned id as tabId. For static HTML, other UTF-8 text and supported images use panel_present with kind file. The file argument here accepts only self-contained HTML. Pass url to navigate immediately with the same approvals as browser_navigate. Check loadError and use browser_snapshot if navigation is unverified. Prefer the app's own browser with sharing none for isolated work or app for shared sign-ins. Global uses the connected Chrome profile. Each shared tab needs its own operation grant. Verify the user's account on the page. If sign-in is needed, never enter credentials yourself. Present the tab at once with panel_present and ask the user to sign in and hand it back.",
      z
        .strictObject({
          sharing: z
            .enum(['none', 'app', 'global'])
            .optional()
            .describe(
              'Whose sign-ins the tab shares: none, a profile of its own, when left out; app, the app profile’s; global, the connected Chrome profile’s.',
            ),
          url: url
            .optional()
            .describe(
              `An HTTP or HTTPS address, including a local development server. Use file for a self-contained interactive HTML document. Omit both url and file for a blank tab. ${ownPages}`,
            ),
          file: z
            .string()
            .max(4096)
            // JSON Schema preserves the pattern but drops JavaScript's /i flag.
            .regex(htmlPath)
            .refine((path) => htmlPath.test(path) && !path.includes('\0'), {
              params: { reason: 'absolute-html-path-required' satisfies ArgumentReason },
            })
            .optional()
            .describe(
              'Absolute path to a saved .html or .htm file in the session folder, or with full access in any of the app’s workspaces (UTF-8, up to 5 MB). Use without url, with sharing none. Requires workspace write or full access. Inline scripts run offline. Other files and pages, eval, new Function, workers, blob URLs, cookies and IndexedDB are unavailable. localStorage and sessionStorage reset on reload. Use a new actionId to reopen in the same turn after edits, creation or closing. Close old tabs with browser_close when finished (8 tabs per session).',
            ),
        })
        .refine(
          ({ file, url, sharing }) =>
            file === undefined || (url === undefined && (sharing ?? 'none') === 'none'),
          {
            path: ['file'],
            params: { reason: 'file-requires-no-url-or-sharing' satisfies ArgumentReason },
            message: 'Open a local HTML file without url or shared sign-ins.',
          },
        ),
      ({ sharing }) => {
        const setup = sharing === 'global' ? chrome?.requirement() : undefined;
        return setup ? { ...metadata, setup } : metadata;
      },
      async ({ sharing, url, file }, { owner, signal }) => {
        // A saved connection that is coming back, as after the app starts, is waited for.
        const connected = sharing === 'global' ? await chrome?.liveTab(signal) : undefined;
        if (signal.aborted)
          return { outcome: { status: 'cancelled-before-dispatch', effects: 'none' } };
        // No connection came back: Chrome needs the user, as the session's setup notice says.
        if (sharing === 'global' && chrome && !connected)
          return {
            outcome: {
              status: 'refused',
              code: 'setup-required',
              dispatched: false,
              detail: chromeSetup,
            },
          };
        const outcome = browser.open(owner, sharing ?? 'none', signal, connected ?? undefined);
        if (outcome.status !== 'verified') return { outcome };
        const tab = outcome.value;
        const result = { status: 'verified' as const, value: { ...tab } };
        if (url === undefined && file === undefined) return { outcome: result };

        // The broker checks the new tab before it gets a page (ADR-0045). A local
        // document supplies executable code, so apply both script and file-pick policy.
        const plan: ExecutionPlan = {
          ...tabPlan(tab, file === undefined ? 'navigate' : 'mutate', inPanel(owner, tab)),
          mayActivate: browser.isExternal(owner, tab),
        };
        if (file !== undefined) plan.files = [{ kind: 'pick', path: file }];
        else if (url !== undefined) plan.browserAddress = displayAddress(url) ?? undefined;

        return {
          outcome: result,
          next: {
            plan,
            execute: async (context: ExecutionContext) => {
              let destination: string | { name: string; text: string };
              if (url !== undefined) destination = url;
              else {
                const [checked] = context.paths;
                if (!file || !checked || !readHtml)
                  return { outcome: refused('file-scope-unverifiable') };
                const text = await readHtml(file, checked);
                if (text === null) return { outcome: refused('not-found') };
                if (typeof text !== 'string')
                  return {
                    outcome: refused('invalid-request', {
                      kind: 'argument',
                      field: 'file',
                      reason: htmlReasons[text.notice],
                    }),
                  };
                destination = { name: basename(file), text };
              }
              const navigated = await browser.navigate(
                context.owner,
                tab,
                destination,
                context.signal,
                incidents(context),
              );
              // A dispatched navigation keeps the tab even if its page has not settled.
              if (navigated.status === 'dispatched') {
                return {
                  outcome: { status: 'verified', value: { ...tab, navigation: 'unverified' } },
                };
              }
              if (navigated.status !== 'verified') return { outcome: navigated };
              return { outcome: { status: 'verified', value: { ...tab, ...navigated.value } } };
            },
            undo: async () => {
              await browser.closeTab(owner, tab);
            },
          },
        };
      },
    ),
    define(
      'browser_navigate',
      'Navigate an existing web tab to an HTTP or HTTPS address. Its open panel follows the tab. Use browser_open for a new tab and panel_present to show a background tab. Returns the final address and title after redirects or a loadError. Check a dispatched navigation with browser_snapshot.',
      z.strictObject({ target, url }),
      ({ target, url }, owner) => ({
        ...tabPlan(target, 'navigate', inPanel(owner, target)),
        mayActivate: browser.isExternal(owner, target),
        browserAddress: displayAddress(url) ?? undefined,
      }),
      async ({ target, url }, context) => {
        const outcome = await browser.navigate(
          context.owner,
          target,
          url,
          context.signal,
          incidents(context),
        );
        return {
          outcome:
            outcome.status === 'verified'
              ? { status: 'verified', value: { ...outcome.value } }
              : outcome,
        };
      },
    ),
    define(
      'browser_snapshot',
      'Read a bounded semantic snapshot of the top-level document in an owned tab. Element references belong to this observation and expire when the page or view changes.',
      z.strictObject({ target }),
      ({ target }, owner) => tabPlan(target, 'observe', inPanel(owner, target)),
      async ({ target }, context) => {
        const outcome = await browser.observe(
          context.owner,
          target,
          context.signal,
          incidents(context),
        );
        return {
          outcome:
            outcome.status === 'verified'
              ? { status: 'verified', value: { ...outcome.value } }
              : outcome,
        };
      },
    ),
    define(
      'browser_screenshot',
      'Capture a bounded screenshot of an owned tab’s current viewport without bringing it forward.',
      z.strictObject({ target }),
      ({ target }, owner) => ({
        ...tabPlan(target, 'observe', inPanel(owner, target)),
        requiresImages: true,
      }),
      async ({ target }, context) => {
        const frame = await browser.capture(
          context.owner,
          target,
          context.signal,
          incidents(context),
        );
        return frame.status === 'verified'
          ? { outcome: { status: 'verified', value: null }, frames: [frame.value] }
          : { outcome: frame };
      },
    ),
    define(
      'browser_act',
      'Click a visible control, replace an editable text field’s contents, or scroll the top-level page. Use an element reference from the latest browser_snapshot. Take a fresh snapshot after each action. A dispatched result does not verify what the site did.',
      z.strictObject({
        target,
        observationId: z
          .uuid()
          .describe(
            'The observationId of the tab’s latest browser_snapshot, whose references the action uses.',
          ),
        action,
      }),
      ({ target, observationId, action }, owner) => ({
        ...tabPlan(target, 'mutate', inPanel(owner, target)),
        mayActivate: browser.isExternal(owner, target),
        observationId,
        requiresObservation: true,
        browserAction:
          action.kind === 'scroll'
            ? { kind: action.kind }
            : {
                kind: action.kind,
                label: browser.actionLabel(owner, target, observationId, action.element),
              },
      }),
      async ({ target, observationId, action }, context) => ({
        outcome: await browser.action(
          context.owner,
          target,
          observationId,
          action,
          context.signal,
          incidents(context),
        ),
      }),
    ),
    define(
      'browser_evaluate',
      "Run a script in an owned tab's top-level document, in the page's own context, as the browser's developer console runs what is typed into it: its last expression is its value, it may await at its top level, and a promise it ends with is awaited. Returns the value as JSON, cut at 32 KiB, or the error it threw. It runs for 10 seconds unless timeoutMs asks for up to 30, then it is stopped. A script makes element references stale: take a fresh browser_snapshot before the next browser_act. In a tab with shared sign-ins it reads what the page can, so use it only for the task. Refused at read-only.",
      z.strictObject({
        target,
        script,
        timeoutMs: z
          .int()
          .min(100)
          .max(SCRIPT_LIMITS.maxMs)
          .optional()
          .describe(
            'How long the script may run, in milliseconds: 10000 when left out, at most 30000.',
          ),
      }),
      ({ target, script }, owner) => ({
        ...tabPlan(target, 'mutate', inPanel(owner, target)),
        mayActivate: browser.isExternal(owner, target),
        browserAction: { kind: 'script', script },
      }),
      async ({ target, script, timeoutMs }, context) => {
        const outcome = await browser.runScript(
          context.owner,
          target,
          script,
          timeoutMs ?? SCRIPT_LIMITS.defaultMs,
          context.signal,
          incidents(context),
        );
        return {
          outcome:
            outcome.status === 'verified'
              ? { status: 'verified', value: { ...outcome.value } }
              : outcome,
        };
      },
    ),
    define(
      'browser_close',
      'Release a session tab and its operation. Tabs created for the session close. External tabs already open before the session or handed to the user stay open.',
      z.strictObject({ target }),
      () => metadata,
      async ({ target }, { owner, signal }) => ({
        outcome: signal.aborted
          ? { status: 'cancelled-before-dispatch', effects: 'none' }
          : await browser.closeTab(owner, target),
      }),
    ),
  ];
}
