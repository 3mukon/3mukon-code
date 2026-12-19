import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initI18n } from '../../i18n/renderer/i18n';
import type { FilesBridge, OpenedFile, SaveResult } from '../shared/files';
import { FileEditor, type EditorHandle } from './file-editor';
import { FilePreview } from './file-preview';

beforeAll(() => {
  initI18n(['en-US']);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const path = '/Users/me/web/src/a.ts';

function fakeBridge(file: OpenedFile) {
  let onDisk = file;
  const bridge = {
    open: vi.fn<FilesBridge['open']>(() => Promise.resolve(onDisk)),
    followLink: vi.fn<FilesBridge['followLink']>(() => Promise.resolve('open')),
    save: vi.fn<FilesBridge['save']>(() => Promise.resolve({ saved: true })),
    watch: vi.fn<FilesBridge['watch']>(() => Promise.resolve()),
    onChange: () => () => undefined,
    confirmClose: vi.fn<FilesBridge['confirmClose']>(() => Promise.resolve('cancel')),
    image: vi.fn<FilesBridge['image']>(() => Promise.resolve(null)),
  } satisfies FilesBridge;
  return {
    bridge,
    write: (next: OpenedFile) => {
      onDisk = next;
    },
  };
}

async function show(file: OpenedFile, filePath = path) {
  const { bridge, write } = fakeBridge(file);
  const onUnsavedChange = vi.fn<(unsaved: boolean) => void>();
  let handle: EditorHandle | null = null;
  const { container } = render(
    <FileEditor
      bridge={bridge}
      path={filePath}
      view="raw"
      onFormat={vi.fn()}
      onUnsavedChange={onUnsavedChange}
      onHandle={(given) => {
        handle = given;
      }}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  const element = container.querySelector<HTMLElement>('.cm-editor');
  const view = element === null ? null : EditorView.findFromDOM(element);
  const reread = async () => {
    await act(async () => {
      handle?.reread();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  return { bridge, write, onUnsavedChange, view, reread, handle: () => handle, container };
}

const text = (value: string): OpenedFile => ({ kind: 'text', text: value, bom: false });

describe('FilePreview', () => {
  it('shows the original text if format detection fails, with a useful notice only for explicit formats', () => {
    const { rerender, container } = render(
      <FilePreview path="/tmp/NOTES" file={text('[INFO] Started')} />,
    );
    expect(container.textContent).toBe('[INFO] Started');
    rerender(<FilePreview path="/tmp/README" file={text('<label>')} />);
    expect(container.textContent).toBe('<label>');
    rerender(<FilePreview path="/tmp/data.json" file={text('{bad')} />);
    expect(screen.getByText(/Couldn’t parse JSON at line/)).toBeDefined();
    expect(container.querySelector('pre')?.textContent).toBe('{bad');
    expect(container.textContent).not.toContain('Switch to Raw');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('opens only the target of a linked image without fetching a neighbour', () => {
    const open = vi.fn();
    const { container } = render(
      <FilePreview
        path="/outside/notes.md"
        file={text('[![logo](icon.png)](guide.md)')}
        onOpenFile={open}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'logo' }));
    expect(open).toHaveBeenCalledExactlyOnceWith('/outside/guide.md');
  });

  it('offers the image menu for the approved bytes', () => {
    const menu = vi.fn();
    const image = { mediaType: 'image/png', data: 'aW1n' };
    render(
      <FilePreview path="/tmp/image.png" file={{ kind: 'image', image }} onImageMenu={menu} />,
    );
    fireEvent.contextMenu(screen.getByRole('button', { name: 'image.png' }));
    expect(menu).toHaveBeenCalledExactlyOnceWith(image);
  });
});

describe('FileEditor', () => {
  it('shows an image without an editor and follows image changes including decode errors', async () => {
    const image = (data: string): OpenedFile => ({
      kind: 'image',
      image: { mediaType: 'image/png', data },
    });
    const { container, write, reread, bridge, view } = await show(
      image('aW1n'),
      '/project/photo.png',
    );
    expect(view).toBeNull();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aW1n');
    write({ kind: 'notice', notice: 'missing' });
    await reread();
    expect(screen.getByText('photo.png no longer exists.')).toBeDefined();
    write(image('YmFk'));
    await reread();
    const changed = container.querySelector('img');
    if (changed === null) throw new Error('Missing image after reload.');
    expect(changed.getAttribute('src')).toBe('data:image/png;base64,YmFk');
    fireEvent.error(changed);
    expect(screen.getByText('photo.png couldn’t be displayed as an image.')).toBeDefined();
    expect(bridge.save).not.toHaveBeenCalled();
  });

  it('keeps following a missing image through a retry, and offers a retry only while it shows a notice', async () => {
    const image: OpenedFile = { kind: 'image', image: { mediaType: 'image/png', data: 'aW1n' } };
    const { bridge, write } = fakeBridge(image);
    const retries: ((() => void) | null)[] = [];
    let handle: EditorHandle | null = null;
    const { container } = render(
      <FileEditor
        bridge={bridge}
        path="/project/photo.png"
        view="raw"
        onFormat={vi.fn()}
        onUnsavedChange={vi.fn()}
        onHandle={(given) => {
          handle = given;
        }}
        onUnavailable={(retry) => {
          retries.push(retry);
        }}
      />,
    );
    const settle = (action?: () => void) =>
      act(async () => {
        action?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await settle();
    expect(retries).toEqual([]);
    write({ kind: 'notice', notice: 'missing' });
    await settle(() => handle?.reread());
    const retry = retries.at(-1);
    if (typeof retry !== 'function') throw new Error('Expected a retry for the notice.');
    await settle(retry);
    expect(bridge.open).toHaveBeenCalledTimes(3);
    expect(screen.getByText('photo.png no longer exists.')).toBeDefined();
    expect(handle).not.toBeNull();
    write(image);
    await settle(() => handle?.reread());
    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aW1n');
    expect(retries.at(-1)).toBeNull();
  });

  it('reports the image limit separately from the text limit', async () => {
    const { container } = await show({ kind: 'notice', notice: 'image-too-large' });
    expect(container.textContent).toContain('10 MB');
  });

  it('shows the file’s text in an editor named by the file’s name', async () => {
    const { view, bridge } = await show(text('export const a = 1;\n'));
    expect(bridge.open).toHaveBeenCalledWith(path);
    expect(view?.state.doc.toString()).toBe('export const a = 1;\n');
    screen.getByRole('textbox', { name: 'a.ts' });
  });

  it('saves with ⌘S from anywhere in the panel, and reports its unsaved changes', async () => {
    const { view, bridge, onUnsavedChange } = await show({
      kind: 'text',
      text: 'a\r\n',
      bom: true,
    });
    act(() => {
      view?.dispatch({ changes: { from: view.state.doc.length, insert: 'b\n' } });
    });
    expect(onUnsavedChange).toHaveBeenLastCalledWith(true);
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'a.ts' }), {
        key: 's',
        metaKey: true,
      });
      await Promise.resolve();
    });
    expect(bridge.save).toHaveBeenCalledWith(path, '﻿a\r\nb\r\n');
    expect(onUnsavedChange).toHaveBeenLastCalledWith(false);
  });

  it('shows a change on disk at once while it holds no unsaved changes', async () => {
    const { view, write, reread } = await show(text('one'));
    write(text('two'));
    await reread();
    expect(view?.state.doc.toString()).toBe('two');
    expect(screen.queryByText('This file changed on disk.')).toBeNull();
  });

  it('offers to reload a file changed under unsaved changes, or to keep editing, after which saving overwrites it', async () => {
    // happy-dom reports a focused editor's selection while the editor still updates, which a browser
    // does afterwards.
    vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => undefined);
    const { view, write, reread, bridge, handle } = await show(text('one'));
    act(() => {
      view?.dispatch({ changes: { from: 3, insert: ' mine' } });
    });
    write(text('one theirs'));
    await reread();
    screen.getByText('This file changed on disk.');
    expect(view?.state.doc.toString()).toBe('one mine');
    fireEvent.click(screen.getByRole('button', { name: 'Keep Editing' }));
    expect(screen.queryByText('This file changed on disk.')).toBeNull();
    expect(handle()?.unsaved()).toBe(true);
    await act(async () => {
      await handle()?.save();
    });
    expect(bridge.save).toHaveBeenLastCalledWith(path, 'one mine');

    act(() => {
      view?.dispatch({ changes: { from: 0, insert: '> ' } });
    });
    write(text('three'));
    await reread();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(view?.state.doc.toString()).toBe('three');
    expect(handle()?.unsaved()).toBe(false);
  });

  it('says when the file was removed, and when saving fails', async () => {
    const { write, reread, bridge, handle } = await show(text('one'));
    write({ kind: 'notice', notice: 'missing' });
    await reread();
    screen.getByText('This file was removed from disk. Saving writes it again.');
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    bridge.save.mockResolvedValueOnce({ saved: false, reason: 'denied' } satisfies SaveResult);
    let saved: boolean | undefined;
    await act(async () => {
      saved = await handle()?.save();
    });
    expect(saved).toBe(false);
    screen.getByText('The file couldn’t be saved: you don’t have permission to write it.');
  });

  it('opens a file it cannot edit as a notice that names it', async () => {
    const { container, handle } = await show({ kind: 'notice', notice: 'too-large' });
    expect(container.textContent).toBe('a.ts is larger than 5 MB, too large to edit here.');
    expect(handle()).toBeNull();
    cleanup();
    const binary = await show({ kind: 'notice', notice: 'binary' });
    expect(binary.container.textContent).toBe(
      'a.ts isn’t a text file, so it can’t be edited here.',
    );
  });
});
