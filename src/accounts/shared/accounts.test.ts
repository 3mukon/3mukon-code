import { describe, expect, it } from 'vitest';
import { mostUsed, orderWindows, problemOf, type UsageWindow } from './accounts';

const window = (used: number | null): UsageWindow => ({ span: 'week', used, resetsAt: null });

describe('the accounts’ contract', () => {
  it('finds the window most used from 80%, and none below it or without a share', () => {
    expect(mostUsed({ windows: [window(79), window(null)], readAt: 0 })).toBeUndefined();
    expect(mostUsed({ windows: [window(85), window(100), window(null)], readAt: 0 })).toEqual(
      window(100),
    );
    expect(mostUsed(undefined)).toBeUndefined();
  });

  it('orders all-model windows first and shorter spans before longer ones within each model group', () => {
    const antigravity: UsageWindow[] = [
      { model: 'Gemini Models', span: 'week', used: 14, resetsAt: 2 },
      { model: 'Gemini Models', span: 'five-hour', used: 0, resetsAt: 1 },
      { model: 'Claude and GPT models', span: 'week', used: 5, resetsAt: 4 },
      { model: 'Claude and GPT models', span: 'five-hour', used: 1, resetsAt: 3 },
    ];
    expect(orderWindows(antigravity)).toEqual([
      { model: 'Gemini Models', span: 'five-hour', used: 0, resetsAt: 1 },
      { model: 'Gemini Models', span: 'week', used: 14, resetsAt: 2 },
      { model: 'Claude and GPT models', span: 'five-hour', used: 1, resetsAt: 3 },
      { model: 'Claude and GPT models', span: 'week', used: 5, resetsAt: 4 },
    ]);

    const mixed: UsageWindow[] = [
      { model: 'Fable', span: 'week', used: 10, resetsAt: null },
      { span: null, used: 1, resetsAt: null },
      { span: 'month', used: 2, resetsAt: null },
      { span: 'week', used: 3, resetsAt: null },
      { span: 'day', used: 4, resetsAt: null },
      { span: 720, used: 5, resetsAt: null },
      { span: 'five-hour', used: 6, resetsAt: null },
      { span: 90, used: 7, resetsAt: null },
      { span: null, used: 8, resetsAt: null },
      { model: 'Fable', span: 'five-hour', used: 9, resetsAt: null },
    ];
    expect(
      orderWindows(mixed).map((entry) => [entry.model ?? 'all', entry.span, entry.used]),
    ).toEqual([
      ['all', 90, 7],
      ['all', 'five-hour', 6],
      ['all', 720, 5],
      ['all', 'day', 4],
      ['all', 'week', 3],
      ['all', 'month', 2],
      ['all', null, 1],
      ['all', null, 8],
      ['Fable', 'five-hour', 9],
      ['Fable', 'week', 10],
    ]);
  });

  it('reads a failed request as the sign-in refused when it speaks of access, and as the provider unreachable otherwise', () => {
    expect(problemOf(new Error('unexpected status 401 Unauthorized'))).toBe('refused');
    expect(problemOf(new Error('Authentication required to fetch billing data'))).toBe('refused');
    expect(problemOf('403 Forbidden')).toBe('refused');
    expect(problemOf(new Error('Codex did not start in time.'))).toBe('unreachable');
  });
});
