import { expect, it } from 'vitest';
import { effectiveWindow, modelWindows } from './context';

it('uses the installed model’s effective percentage and caps an explicit configuration at its maximum', () => {
  const model = {
    slug: 'm',
    context_window: 500_000,
    max_context_window: 872_000,
    effective_context_window_percent: 95,
  };
  const windows = modelWindows({
    models: [
      model,
      null,
      { ...model, slug: 'bad', effective_context_window_percent: 101 },
      { slug: 'missing' },
    ],
  });
  const window = windows.get('m');
  expect([...windows.keys()]).toEqual(['m']);
  if (!window) throw new Error('Missing test model');
  expect(effectiveWindow(window)).toBe(475_000);
  expect(effectiveWindow(window, 200_001)).toBe(190_000);
  expect(effectiveWindow(window, 1_000_000)).toBe(828_400);
});
