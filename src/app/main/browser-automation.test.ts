import { describe, expect, it, vi } from 'vitest';
import type { NavigatedPage } from '../../browser/main/embedded';
import type { Outcome } from '../../sessions/shared/automation';
import type { ExecutionContext } from '../../toolset/main/execution';
import { browserTools } from './browser-automation';

const TAB = {
  kind: 'browser-tab' as const,
  id: '00000000-0000-4000-8000-000000000001',
  generation: 1,
};

function fakeBrowser() {
  return {
    open: vi.fn(() => ({ status: 'verified' as const, value: TAB })),
    navigate: vi.fn((): Promise<Outcome<NavigatedPage>> =>
      Promise.resolve({
        status: 'verified',
        value: { address: 'https://example.com/', title: 'Example' },
      }),
    ),
    closeTab: vi.fn(() => Promise.resolve({ status: 'verified' as const, value: null })),
    isExternal: vi.fn(() => false),
  };
}

function context(): ExecutionContext {
  return {
    callId: 'call',
    signal: new AbortController().signal,
    owner: 'owner',
    turnId: 'turn',
    operationId: null,
    report: () => ({ status: 'verified', value: null }),
  } as unknown as ExecutionContext;
}

describe('browser_open with an address (ADR-0045)', () => {
  it('opens the tab, then hands the broker its navigation as the call’s second step, which gives back the page', async () => {
    const browser = fakeBrowser();
    const open = browserTools(browser as never).find((tool) => tool.name === 'browser_open');
    if (open === undefined) throw new Error('No browser_open.');
    const result = await open.execute({ url: 'https://example.com' }, context());
    expect(result.outcome).toEqual({ status: 'verified', value: TAB });
    expect(result.next?.plan).toMatchObject({ target: TAB, effect: 'navigate' });
    expect(browser.navigate).not.toHaveBeenCalled();
    const second = await result.next?.execute(context());
    expect(browser.navigate).toHaveBeenCalledWith(
      'owner',
      TAB,
      'https://example.com',
      expect.anything(),
      expect.anything(),
    );
    expect(second?.outcome).toEqual({
      status: 'verified',
      value: { ...TAB, address: 'https://example.com/', title: 'Example' },
    });
    await result.next?.undo();
    expect(browser.closeTab).toHaveBeenCalledWith('owner', TAB);
  });

  it('gives back the tab where its navigation went out, with the error its page met or as unverified where it had not settled, and leaves the tab to be closed where it did not go out', async () => {
    const browser = fakeBrowser();
    const open = browserTools(browser as never).find((tool) => tool.name === 'browser_open');
    const second = async (navigated: Outcome<NavigatedPage>) => {
      browser.navigate.mockResolvedValueOnce(navigated);
      const result = await open?.execute({ url: 'https://example.com' }, context());
      return (await result?.next?.execute(context()))?.outcome;
    };
    const failed: NavigatedPage = {
      address: 'https://example.com/',
      title: 'Browser tab',
      loadError: 'unreachable',
    };
    expect(await second({ status: 'verified', value: failed })).toEqual({
      status: 'verified',
      value: { ...TAB, ...failed },
    });
    expect(await second({ status: 'dispatched', evidence: 'not-verified' })).toEqual({
      status: 'verified',
      value: { ...TAB, navigation: 'unverified' },
    });
    // Refused, the step is left as it is, which the broker answers by closing the tab again.
    const refused = { status: 'refused', code: 'denied', dispatched: false } as const;
    expect(await second(refused)).toEqual(refused);
  });

  it('opens a tab with no page, and no second step, without an address', async () => {
    const browser = fakeBrowser();
    const open = browserTools(browser as never).find((tool) => tool.name === 'browser_open');
    const result = await open?.execute({}, context());
    expect(result?.outcome).toEqual({ status: 'verified', value: TAB });
    expect(result?.next).toBeUndefined();
  });
});

describe('an address the browser tools refuse', () => {
  it('is named not a web address, which the broker gives back with the argument', () => {
    const tools = browserTools(fakeBrowser() as never);
    const tried = [
      { name: 'browser_open', args: { url: 'chrome://settings' } },
      { name: 'browser_navigate', args: { target: TAB, url: 'chrome://settings' } },
    ];
    for (const { name, args } of tried) {
      const parsed = tools.find((tool) => tool.name === name)?.inputSchema.safeParse(args);
      expect(parsed?.success, name).toBe(false);
      expect(parsed?.error?.issues, name).toContainEqual(
        expect.objectContaining({ path: ['url'], params: { reason: 'not-web-address' } }),
      );
    }
  });
});
