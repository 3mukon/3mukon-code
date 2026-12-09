import { randomUUID } from 'node:crypto';
import { nativeImage } from 'electron';
import { z } from 'zod';
import type { Outcome } from '../../sessions/shared/automation';
import type { BrowserLoadError, BrowserNavigation } from '../shared/browser';
import { actionOutcome, inPage, observation, viewport } from './dom-runner';
import {
  refused,
  webAddress,
  type BrowserPage,
  type PageAction,
  type PageCapture,
  type PageEvents,
  type PageObservation,
  type ScriptResult,
} from './page';
import { runPageScript } from './page-script';

const frame = z.object({
  id: z.string().min(1).max(128),
  url: z.string(),
  loaderId: z.string().max(128).optional(),
  unreachableUrl: z.string().max(4096).optional(),
});
const frameTree = z.object({ frameTree: z.object({ frame }) });
const world = z.object({ executionContextId: z.int().positive() });
const evaluation = z.object({ result: z.object({ value: z.unknown() }) });
const screenshot = z.object({ data: z.base64().max(1024 * 1024) });
const documentInfo = z.object({
  title: z.string().max(256),
  address: z.string().max(4096),
  parsing: z.boolean(),
});
const readDocumentInfo =
  "({ title: document.title.slice(0, 256), address: location.href, parsing: document.readyState === 'loading' })";
const blocked = z.object({ url: z.string().max(4096) });
const target = z.object({
  targetInfo: z.object({ type: z.literal('page'), targetId: z.string().min(1).max(128) }),
});
const navigation = z.object({
  loaderId: z.string().max(128).optional(),
  errorText: z.string().optional(),
  isDownload: z.boolean().optional(),
});
// The page Chrome commits in place of a document that failed to load.
const errorPage = 'chrome-error://chromewebdata/';
// How long a navigation waits for its document to commit, and then for it to be parsed far enough to
// have its title, and how often it looks.
const COMMIT_MS = 5000;
const PARSE_MS = 3000;
const STEP_MS = 50;
// How many of the top frame's latest commits are remembered.
const COMMITS = 16;
const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
const okay = (): Outcome<null> => ({ status: 'verified', value: null });
const dispatched = (): Outcome<null> => ({ status: 'dispatched', evidence: 'not-verified' });
const lost = (): Outcome<null> => ({
  status: 'indeterminate',
  reason: 'backend-lost',
  exclusionHeld: false,
});

// The load error Chrome's net error for a navigation names, as the app's own browser maps them; null
// where another navigation, or a response with no content, cut it short, which leaves the page as it
// was.
export function chromeLoadError(errorText: string): BrowserLoadError | null {
  const name = errorText.replace(/^net::/, '');
  if (name === 'ERR_ABORTED') return null;
  if (name.startsWith('ERR_CERT')) return 'certificate';
  if (name === 'ERR_TIMED_OUT' || name === 'ERR_CONNECTION_TIMED_OUT') return 'timed-out';
  if (name.startsWith('ERR_BLOCKED_BY_')) return 'blocked';
  return 'unreachable';
}

// The commands the app's extension accepts for its task tabs.
export type ChromeCommand =
  | 'Target.getTargetInfo'
  | 'Page.enable'
  | 'Page.getFrameTree'
  | 'Page.createIsolatedWorld'
  | 'Page.captureScreenshot'
  | 'Page.navigate'
  | 'Page.bringToFront'
  | 'Page.handleJavaScriptDialog'
  | 'Runtime.evaluate'
  | 'Runtime.terminateExecution';

export interface ChromePageDriver {
  attach(): Promise<unknown>;
  detach(): Promise<unknown>;
  command(method: ChromeCommand, params?: object): Promise<unknown>;
  close(): void;
  onPageEvent?: (method: string, value: unknown) => void;
}

export class ChromePage implements BrowserPage {
  private readonly worldName = 'app-browser-' + randomUUID();
  private revision = 0;
  private closed = false;
  private refresh?: Promise<void>;
  private capturing?: Promise<PageCapture | null>;
  // The top frame's latest commits, newest last, as Chrome reports them: each one's loader, and
  // whether Chrome's error page took the place of its document.
  private readonly commits: { loader: string; failed: boolean }[] = [];
  // The error the latest navigation met, by its loader, which the error page it commits shows, and
  // the address of the latest document the extension blocked.
  private failure: { loader: string | undefined; error: BrowserLoadError } | null = null;
  private blocked: string | null = null;
  // The error the page Chrome shows in place of a document names; null while it shows a document.
  private error: BrowserLoadError | null = null;
  // Whether the latest read asked of the top frame's document, at a web address, has been told.
  private showing = false;
  // The change a read the tab drops for a newer one leaves to that one to tell.
  private untold?: 'document' | 'geometry';

  private constructor(
    private readonly driver: ChromePageDriver,
    private readonly events: PageEvents,
    private readonly activate: () => Promise<void>,
  ) {}

  // A task tab the extension opens for the page, blank until its first navigation.
  static async connect(
    driver: ChromePageDriver,
    events: PageEvents,
    activate: () => Promise<void>,
  ): Promise<ChromePage> {
    const page = new ChromePage(driver, events, activate);
    try {
      await driver.attach();
      target.parse(await driver.command('Target.getTargetInfo'));
      driver.onPageEvent = (method, value) => {
        page.pageEvent(method, value);
      };
      await driver.command('Page.enable');
      return page;
    } catch {
      driver.close();
      throw new Error('The Chrome task tab is unavailable.');
    }
  }

  // Verified once the tab holds the navigation's own result: the document it committed, read after
  // its redirects, or Chrome's error page for it, with the error its net error names; dispatched where
  // neither came within the bounds, or another navigation cut it short.
  async navigate(command: BrowserNavigation, signal: AbortSignal): Promise<Outcome<null>> {
    if (command.kind !== 'navigate' || !webAddress(command.url)) return refused('invalid-request');
    if (signal.aborted) return { status: 'cancelled-before-dispatch', effects: 'none' };
    if (this.closed) return refused('connection-lost');
    try {
      this.revision++;
      const response = navigation.parse(
        await this.driver.command('Page.navigate', { url: command.url }),
      );
      if (response.isDownload) return lost();
      const loader = response.loaderId;
      if (response.errorText !== undefined) {
        const error = chromeLoadError(response.errorText);
        if (error === null) return dispatched();
        // The tab keeps the error page Chrome commits for the navigation, which the error names.
        this.failure = { loader, error };
        this.failed(command.url, error);
        return okay();
      }
      // Chrome answers just before the document commits; one within the document keeps its loader.
      if (loader !== undefined) {
        const commit = await this.committed(loader, signal);
        if (commit === null) return dispatched();
        // Chrome's error page in its place is the navigation's result, which names its error.
        if (commit.failed) return okay();
      }
      await this.parsed(signal);
      await this.updateDocument();
      await this.settled();
      return this.showing ? okay() : dispatched();
    } catch {
      return lost();
    }
  }

  async observe(marker: string): Promise<PageObservation> {
    await this.refresh;
    return observation.parse(await this.run({ kind: 'observe', marker }));
  }

  capture(signal?: AbortSignal): Promise<PageCapture | null> {
    if (signal?.aborted) return Promise.resolve(null);
    this.capturing ??= this.captureFrame(signal).finally(() => {
      this.capturing = undefined;
    });
    return this.capturing;
  }

  private async captureFrame(signal?: AbortSignal): Promise<PageCapture | null> {
    const unavailable = () => this.closed || signal?.aborted === true;
    try {
      await this.refresh;
      if (unavailable()) return null;
      const revision = this.revision;
      const box = viewport.parse(await this.run({ kind: 'viewport' }, signal));
      if (unavailable() || revision !== this.revision) return null;
      const { data } = screenshot.parse(
        await this.driver.command('Page.captureScreenshot', {
          format: 'jpeg',
          quality: 60,
          fromSurface: true,
          captureBeyondViewport: false,
          clip: { ...box, scale: Math.min(1, 1600 / box.width, 1000 / box.height) },
        }),
      );
      if (unavailable() || revision !== this.revision) return null;
      const { width, height } = nativeImage.createFromBuffer(Buffer.from(data, 'base64')).getSize();
      if (!width || !height) return null;
      return {
        image: { data, mediaType: 'image/jpeg' },
        width,
        height,
        viewport: { width: box.width, height: box.height },
        capturedAt: Date.now(),
      };
    } catch {
      return null;
    }
  }

  async action(marker: string, action: PageAction): Promise<Outcome<null>> {
    if (this.closed) return refused('connection-lost');
    try {
      return actionOutcome.parse(
        await this.run({ kind: 'action', marker, action, outsideApp: true }),
      );
    } catch {
      return lost();
    }
  }

  // Runs the script through the extension's debugger session for the task tab, in the top-level
  // document's own context, and reads the document again, which makes earlier observations stale.
  async runScript(
    script: string,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<Outcome<ScriptResult>> {
    // The tab may close while the script runs, which reading the flag through a function shows.
    const gone = () => this.closed;
    if (gone()) return refused('connection-lost');
    await this.refresh;
    const outcome = await runPageScript(
      {
        evaluate: (params) => this.driver.command('Runtime.evaluate', params),
        terminate: () => this.driver.command('Runtime.terminateExecution'),
        gone,
      },
      script,
      timeoutMs,
      signal,
    );
    if (outcome.status !== 'cancelled-before-dispatch' && !gone()) void this.updateDocument();
    return outcome;
  }

  async openExternal(): Promise<Outcome<null>> {
    if (this.closed) return refused('connection-lost');
    try {
      // Chrome's error page has no document to check the focus in.
      const failed = this.error !== null;
      if (!failed) await this.context();
      await this.driver.command('Page.bringToFront');
      await this.activate();
      if (failed) return dispatched();
      for (let attempt = 0; attempt < 5; attempt++) {
        if (await this.evaluate("document.hasFocus() && document.visibilityState === 'visible'"))
          return okay();
        await delay(80);
      }
      return dispatched();
    } catch {
      return lost();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.driver.onPageEvent = undefined;
    try {
      await this.driver.detach();
    } catch {
      this.driver.close();
    }
  }

  private async context(signal?: AbortSignal): Promise<number> {
    if (this.closed) throw new Error('Chrome tab closed.');
    signal?.throwIfAborted();
    const { frameTree: tree } = frameTree.parse(await this.driver.command('Page.getFrameTree'));
    if (!webAddress(tree.frame.url)) throw new Error('Chrome page is unavailable.');
    signal?.throwIfAborted();
    const created = world.parse(
      await this.driver.command('Page.createIsolatedWorld', {
        frameId: tree.frame.id,
        worldName: this.worldName,
      }),
    );
    return created.executionContextId;
  }

  private async evaluate(expression: string, signal?: AbortSignal): Promise<unknown> {
    const contextId = await this.context(signal);
    if (this.closed) throw new Error('Chrome tab closed.');
    signal?.throwIfAborted();
    const response = await this.driver.command('Runtime.evaluate', {
      contextId,
      expression,
      returnByValue: true,
    });
    return evaluation.parse(response).result.value;
  }

  private run(input: Parameters<typeof inPage>[0], signal?: AbortSignal): Promise<unknown> {
    return this.evaluate('(' + inPage.toString() + ')(' + JSON.stringify(input) + ')', signal);
  }

  private pageEvent(method: string, value: unknown): void {
    if (method === 'app.tab-ended') {
      this.events.ended();
      return;
    }
    if (method === 'Page.javascriptDialogOpening') {
      const dialog = z.object({ type: z.enum(['alert', 'confirm', 'prompt']) }).safeParse(value);
      if (dialog.success) this.events.dialog(dialog.data.type);
      void this.driver.command('Page.handleJavaScriptDialog', { accept: false }).catch(() => {
        this.driver.close();
      });
      return;
    }
    if (method === 'app.active-popup') {
      this.events.popup?.();
      return;
    }
    if (method === 'app.document-blocked') {
      const document = blocked.safeParse(value);
      if (document.success) this.blocked = document.data.url;
      return;
    }
    if (method === 'Page.frameNavigated') {
      const top = z
        .object({ frame: frame.extend({ parentId: z.undefined().optional() }) })
        .safeParse(value);
      if (!top.success) return;
      const { url, loaderId, unreachableUrl } = top.data.frame;
      if (url === 'about:blank') return;
      if (loaderId !== undefined) {
        this.commits.push({ loader: loaderId, failed: url === errorPage });
        if (this.commits.length > COMMITS) this.commits.shift();
      }
      // Chrome's error page for a document that failed to load stays the tab's, as a page that names
      // the error its navigation met: the one the navigation's answer gave, or else a document the
      // extension blocked.
      if (url === errorPage) {
        this.failed(
          unreachableUrl,
          this.failure !== null && this.failure.loader === loaderId
            ? this.failure.error
            : unreachableUrl !== undefined && unreachableUrl === this.blocked
              ? 'blocked'
              : 'unreachable',
        );
        return;
      }
      if (!webAddress(url)) {
        this.driver.close();
        return;
      }
    } else if (method !== 'Page.navigatedWithinDocument' && method !== 'Page.frameResized') {
      return;
    }
    void this.updateDocument(method === 'Page.frameResized' ? 'geometry' : 'document');
  }

  // Waits, within a bound, for the top frame to commit the navigation with this loader; null where it
  // did not.
  private async committed(
    loader: string,
    signal: AbortSignal,
  ): Promise<{ loader: string; failed: boolean } | null> {
    const until = Date.now() + COMMIT_MS;
    for (;;) {
      const commit = this.commits.find((each) => each.loader === loader);
      if (commit !== undefined) return commit;
      if (this.closed || signal.aborted || Date.now() >= until) return null;
      await delay(STEP_MS);
    }
  }

  // Waits, within a bound, while the committed document is still being parsed.
  private async parsed(signal: AbortSignal): Promise<void> {
    const until = Date.now() + PARSE_MS;
    try {
      while (!this.closed && !signal.aborted && Date.now() < until) {
        if (!documentInfo.parse(await this.evaluate(readDocumentInfo)).parsing) return;
        await delay(STEP_MS);
      }
    } catch {
      // A document that cannot be read is told as the read after this finds it.
    }
  }

  // Waits for the reads of the document under way, the newest of which tells what the tab shows.
  private async settled(): Promise<void> {
    for (let pass = 0; pass < 5; pass++) {
      const refresh = this.refresh;
      await refresh;
      if (refresh === this.refresh) return;
    }
  }

  // Shows the error page Chrome committed in place of the address, as a new document of the tab's.
  private failed(address: string | undefined, error: BrowserLoadError): void {
    if (this.closed) return;
    this.revision++;
    this.error = error;
    this.showing = false;
    this.untold = undefined;
    this.events.change(
      {
        address: address !== undefined && webAddress(address) ? address : null,
        title: '',
        loading: false,
        error,
        canGoBack: false,
        canGoForward: false,
        signIn: 'unknown',
      },
      'document',
    );
  }

  private updateDocument(generation: 'document' | 'geometry' = 'document'): Promise<void> {
    this.revision++;
    this.showing = false;
    this.untold = generation === 'document' ? 'document' : (this.untold ?? 'geometry');
    this.refresh = this.readDocument().catch(() => undefined);
    return this.refresh;
  }

  private async readDocument(): Promise<void> {
    const revision = this.revision;
    const { title, address } = documentInfo.parse(await this.evaluate(readDocumentInfo));
    if (this.closed || revision !== this.revision) return;
    const generation = this.untold;
    this.untold = undefined;
    this.error = null;
    this.showing = true;
    this.events.change(
      {
        address,
        title,
        loading: false,
        error: null,
        canGoBack: false,
        canGoForward: false,
        signIn: 'unknown',
      },
      generation,
    );
  }
}
