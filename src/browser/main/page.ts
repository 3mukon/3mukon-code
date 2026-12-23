import type { BrowserWindow } from 'electron';
import type { MessageImage } from '../../sessions/shared/events';
import type { JsonValue, Outcome, RefusalDetail } from '../../sessions/shared/automation';
import type { BrowserNavigation, BrowserTabState } from '../shared/browser';
import type { BrowserViewBounds } from '../shared/view';

export type PageState = Pick<
  BrowserTabState,
  'address' | 'title' | 'loading' | 'error' | 'canGoBack' | 'canGoForward' | 'signIn'
>;

export interface PageObservation {
  width: number;
  height: number;
  text: string;
  truncated: boolean;
  elements: { ref: number; role: string; label: string }[];
}
export type PageAction =
  | { kind: 'click'; element: number }
  | { kind: 'type'; element: number; text: string }
  | { kind: 'scroll'; deltaY: number };

// What an agent's script came to in the page: its value as JSON, cut beyond the limit as text, no
// value, or the error it threw.
export type ScriptResult =
  | { kind: 'value'; value: JsonValue }
  | { kind: 'value'; truncated: true; json: string }
  | { kind: 'undefined' }
  | { kind: 'error'; message: string };

export interface PageCapture {
  image: MessageImage;
  width: number;
  height: number;
  viewport: { width: number; height: number };
  capturedAt: number;
}

export type DialogKind = 'alert' | 'confirm' | 'prompt';
export interface MountedBrowserPage {
  show(bounds: BrowserViewBounds, dim: string | null): Promise<boolean>;
  hide(): void;
  release(): void;
}

export interface BrowserPage {
  // Verified once the tab holds the navigation's own result: the page it reached, or the error it met,
  // which the page's state names.
  navigate(command: BrowserNavigation, signal: AbortSignal): Promise<Outcome<null>>;
  observe(marker: string, signal?: AbortSignal): Promise<PageObservation>;
  capture(signal?: AbortSignal): Promise<PageCapture | null>;
  action(marker: string, action: PageAction, signal?: AbortSignal): Promise<Outcome<null>>;
  // Runs an agent's script in the top-level document, in the page's own context.
  runScript(script: string, timeoutMs: number, signal: AbortSignal): Promise<Outcome<ScriptResult>>;
  openExternal?(): Promise<Outcome<null>>;
  mount?(window: BrowserWindow, focused: () => void, fileDragged: () => void): MountedBrowserPage;
  close(): Promise<void>;
}
export interface PageEvents {
  change(state: PageState, generation?: 'document' | 'geometry'): void;
  dialog(kind: DialogKind): void;
  ended(): void;
  popup?(): void;
  activated?(): void;
  userInput(): boolean;
}
// A task tab in the connected Chrome profile, opened blank: its first use is a navigation.
export interface ExternalTab {
  browser: 'chrome';
  profile: NonNullable<BrowserTabState['profile']>;
  page(events: PageEvents): Promise<BrowserPage>;
  onEnd(listener: () => void): () => void;
}
// The browser receives one snapshot and an internal address, never a filesystem path.
export interface HtmlDocument {
  address: string;
  text: string;
}
export interface EmbeddedEngine {
  page(partition: string, events: PageEvents, html?: HtmlDocument): Promise<BrowserPage>;
  clear(partition: string): Promise<void>;
}

export function webAddress(raw: string): URL | null {
  if (raw.length > 4096) return null;
  for (let index = 0; index < raw.length; index++) {
    const code = raw.charCodeAt(index);
    if (code <= 32 || code === 127) return null;
  }
  try {
    const url = new URL(raw);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password)
      return url;
  } catch {
    // Invalid addresses have no navigation target.
  }
  return null;
}

export function displayAddress(raw: string, htmlAddress?: string): string | null {
  if (htmlAddress) return raw.split(/[?#]/, 1)[0] === htmlAddress ? htmlAddress : null;
  const url = webAddress(raw);
  return url ? (url.origin + url.pathname).slice(0, 2048) : null;
}

export const refused = <T = never>(
  code: Extract<Outcome, { status: 'refused' }>['code'],
  detail?: RefusalDetail,
): Outcome<T> => ({ status: 'refused', code, dispatched: false, ...(detail ? { detail } : {}) });
