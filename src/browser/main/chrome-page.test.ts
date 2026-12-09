import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChromePage,
  chromeLoadError,
  type ChromeCommand,
  type ChromePageDriver,
} from './chrome-page';
import type { PageEvents, PageState } from './page';

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: () => ({ getSize: () => ({ width: 640, height: 480 }) }),
  },
}));

// A task tab as the app's extension relays it: the commands it answers, and Chrome's events for the
// top frame, which `commit` sends as Chrome does, just after it answers a navigation.
function fakeTab() {
  const page = { url: 'about:blank', title: '' };
  const close = vi.fn();
  let loaders = 0;
  let navigate = (url: string): object => {
    const loaderId = `loader-${String(++loaders)}`;
    tab.commit(url, 'Fixture', loaderId);
    return { loaderId };
  };
  const tab = {
    page,
    driver: {
      attach: vi.fn(() => Promise.resolve()),
      detach: vi.fn(() => Promise.resolve()),
      close,
      command: vi.fn((method: ChromeCommand, params: { url?: string } = {}) => {
        switch (method) {
          case 'Target.getTargetInfo':
            return Promise.resolve({ targetInfo: { type: 'page', targetId: 'target' } });
          case 'Page.navigate':
            return Promise.resolve(navigate(params.url ?? ''));
          case 'Page.getFrameTree':
            return Promise.resolve({ frameTree: { frame: { id: 'top', url: page.url } } });
          case 'Page.createIsolatedWorld':
            return Promise.resolve({ executionContextId: 4 });
          case 'Runtime.evaluate':
            return Promise.resolve({
              result: { value: { title: page.title, address: page.url, parsing: false } },
            });
          default:
            return Promise.resolve({});
        }
      }),
    } satisfies ChromePageDriver as ChromePageDriver,
    // The driver's close, which ends the tab.
    close,
    // Answers each navigation with `answer`, in place of a plain commit at its address.
    answer(answer: (url: string, loaderId: string) => object) {
      navigate = (url) => answer(url, `loader-${String(++loaders)}`);
    },
    // Commits a document in the top frame, after the answer that is under way.
    commit(url: string, title: string, loaderId: string, unreachableUrl?: string) {
      setTimeout(() => {
        page.url = url;
        page.title = title;
        tab.driver.onPageEvent?.('Page.frameNavigated', {
          frame: { id: 'top', url, loaderId, ...(unreachableUrl ? { unreachableUrl } : {}) },
        });
      }, 1);
    },
  };
  return tab;
}

function events() {
  const changes: PageState[] = [];
  const page: PageEvents = {
    change: (state) => changes.push(state),
    dialog: vi.fn(),
    ended: vi.fn(),
    userInput: () => false,
  };
  return { changes, page };
}

const navigation = (url: string) => ({ kind: 'navigate', url }) as const;
const signal = () => new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
});

describe('a Chrome task tab’s navigation', () => {
  it('is verified once the document Chrome committed for it is read, at its address after redirects', async () => {
    const tab = fakeTab();
    tab.answer((_url, loaderId) => {
      tab.commit('https://fixture.test/final', 'Final', loaderId);
      return { loaderId };
    });
    const { changes, page } = events();
    const chrome = await ChromePage.connect(tab.driver, page, () => Promise.resolve());
    expect(await chrome.navigate(navigation('https://fixture.test/moved'), signal())).toEqual({
      status: 'verified',
      value: null,
    });
    expect(changes.at(-1)).toMatchObject({
      address: 'https://fixture.test/final',
      title: 'Final',
      error: null,
    });
  });

  it('keeps Chrome’s error page in the tab, with the error its navigation met', async () => {
    const tab = fakeTab();
    tab.answer((url, loaderId) => {
      tab.commit('chrome-error://chromewebdata/', '', loaderId, url);
      return { loaderId, errorText: 'net::ERR_NAME_NOT_RESOLVED' };
    });
    const { changes, page } = events();
    const chrome = await ChromePage.connect(tab.driver, page, () => Promise.resolve());
    expect(await chrome.navigate(navigation('https://nowhere.test/'), signal())).toEqual({
      status: 'verified',
      value: null,
    });
    expect(changes.at(-1)).toMatchObject({
      address: 'https://nowhere.test/',
      error: 'unreachable',
    });
    // The error page commits after the answer: it stays the tab's, which stays open.
    await vi.waitFor(() => {
      expect(changes).toHaveLength(2);
    });
    expect(changes.at(-1)).toMatchObject({
      address: 'https://nowhere.test/',
      error: 'unreachable',
    });
    expect(tab.close).not.toHaveBeenCalled();
    // A later navigation leaves it for a document.
    tab.answer((url, loaderId) => {
      tab.commit(url, 'Back', loaderId);
      return { loaderId };
    });
    expect(await chrome.navigate(navigation('https://fixture.test/'), signal())).toMatchObject({
      status: 'verified',
    });
    expect(changes.at(-1)).toMatchObject({ address: 'https://fixture.test/', error: null });
  });

  it('gives back the error page Chrome commits for a navigation whose answer names no error', async () => {
    const tab = fakeTab();
    const { changes, page } = events();
    const chrome = await ChromePage.connect(tab.driver, page, () => Promise.resolve());
    tab.answer((url, loaderId) => {
      tab.commit('chrome-error://chromewebdata/', '', loaderId, url);
      return { loaderId };
    });
    expect(await chrome.navigate(navigation('https://nowhere.test/'), signal())).toEqual({
      status: 'verified',
      value: null,
    });
    expect(changes.at(-1)).toMatchObject({
      address: 'https://nowhere.test/',
      error: 'unreachable',
    });
    expect(tab.close).not.toHaveBeenCalled();
  });

  it('names the error page of a document the extension blocked, which the page itself opened', async () => {
    const tab = fakeTab();
    const { changes, page } = events();
    await ChromePage.connect(tab.driver, page, () => Promise.resolve());
    tab.driver.onPageEvent?.('app.document-blocked', { url: 'https://fixture.test/file.pdf' });
    tab.commit('chrome-error://chromewebdata/', '', 'clicked', 'https://fixture.test/file.pdf');
    await vi.waitFor(() => {
      expect(changes.at(-1)).toMatchObject({
        address: 'https://fixture.test/file.pdf',
        error: 'blocked',
      });
    });
    // Another non-web page still ends the tab.
    tab.commit('chrome://settings/', '', 'other');
    await vi.waitFor(() => {
      expect(tab.close).toHaveBeenCalledOnce();
    });
  });

  it('is dispatched where its document does not commit in time, or another navigation cut it short', async () => {
    const tab = fakeTab();
    const { page } = events();
    const chrome = await ChromePage.connect(tab.driver, page, () => Promise.resolve());
    tab.answer(() => ({ loaderId: 'never' }));
    vi.useFakeTimers();
    const navigating = chrome.navigate(navigation('https://fixture.test/slow'), signal());
    await vi.advanceTimersByTimeAsync(5000);
    expect(await navigating).toEqual({ status: 'dispatched', evidence: 'not-verified' });
    vi.useRealTimers();
    tab.answer((_url, loaderId) => ({ loaderId, errorText: 'net::ERR_ABORTED' }));
    expect(await chrome.navigate(navigation('https://fixture.test/'), signal())).toEqual({
      status: 'dispatched',
      evidence: 'not-verified',
    });
  });

  it('maps Chrome’s net errors as the app’s own browser does', () => {
    expect(chromeLoadError('net::ERR_ABORTED')).toBeNull();
    expect(chromeLoadError('net::ERR_CERT_AUTHORITY_INVALID')).toBe('certificate');
    expect(chromeLoadError('net::ERR_CONNECTION_TIMED_OUT')).toBe('timed-out');
    expect(chromeLoadError('net::ERR_BLOCKED_BY_CLIENT')).toBe('blocked');
    expect(chromeLoadError('net::ERR_FAILED')).toBe('unreachable');
  });
});
