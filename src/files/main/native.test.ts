import { describe, expect, it, vi } from 'vitest';
import { mainTranslator } from '../../i18n/main/i18n';
import type { Prompts } from '../../ui/shared/prompts';
import { windowFilesUi } from './native';

describe('windowFilesUi', () => {
  it('asks about just the resolved path and defaults to Cancel', async () => {
    const ask = vi.fn<Prompts['ask']>(() => Promise.resolve('cancel'));
    const ui = windowFilesUi({ menu: vi.fn(), ask }, mainTranslator(['zh-Hans']));
    expect(await ui.confirmPreview('/tmp/截图.png')).toBe(false);
    expect(ask.mock.calls[0]?.[0].detail).toContain('/tmp/截图.png');
    expect(ask.mock.calls[0]?.[0]).toMatchObject({
      answers: [
        { id: 'preview', label: '仅预览一次' },
        { id: 'cancel', label: '取消' },
      ],
      defaultId: 'cancel',
      cancelId: 'cancel',
    });
    ask.mockResolvedValueOnce('preview');
    expect(await ui.confirmPreview('/tmp/截图.png')).toBe(true);
  });

  it('asks whether to save a file’s changes before its panel closes, in macOS’s order, Save being the default answer', async () => {
    const ask = vi.fn<Prompts['ask']>(() => Promise.resolve('discard'));
    const ui = windowFilesUi({ menu: vi.fn(), ask }, mainTranslator(['en-US']));
    expect(await ui.confirmClose('notes.ts')).toBe('discard');
    expect(ask.mock.calls[0]?.[0]).toMatchObject({
      message: 'Do you want to save the changes you made to “notes.ts”?',
      answers: [
        { id: 'save', label: 'Save' },
        { id: 'cancel', label: 'Cancel' },
        { id: 'discard', label: 'Don’t Save' },
      ],
      defaultId: 'save',
      cancelId: 'cancel',
    });
    ask.mockResolvedValue('cancel');
    expect(await ui.confirmClose('notes.ts')).toBe('cancel');
  });
});
