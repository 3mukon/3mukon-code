import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, normalize } from 'node:path';
import type { FileImage, FileLinkResult, OpenedFile, SaveResult } from '../shared/files';
import { readContents, writeText } from './text-files';
import { FileWatcher } from './watch';

// The images a rendered Markdown or HTML file shows, by their extensions.
const imageTypes: Record<string, string | undefined> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

// Keep SVG editable in a file panel. The other image formats have no text view.
function readPanelFile(path: string): Promise<OpenedFile> {
  const type = imageTypes[extname(path).toLowerCase()];
  return readContents(path, type === 'image/svg+xml' ? undefined : type);
}

// The files the window's editors read, write and watch. Only some files are open to them: those
// inside a workspace's folder, those dropped on the window from the Finder, and those an editor has
// opened, which stay open to it for the app's run, should their workspace be removed meanwhile. A path
// must be absolute and in its plain form, without . or .. parts, so that none reaches elsewhere.
export class FileService {
  private readonly granted = new Set<string>();
  private readonly watching = new Map<number, ReadonlySet<string>>();
  private readonly listeners = new Set<(path: string) => void>();
  private readonly watcher: FileWatcher;

  // The folders of the user's workspaces, absolute and with links resolved.
  constructor(
    private readonly workspaceFolders: () => readonly string[],
    settleMs?: number,
  ) {
    this.watcher = new FileWatcher((path) => {
      for (const listener of this.listeners) listener(path);
    }, settleMs);
  }

  // Files dropped on the window from the Finder, which its editors may then open.
  grant(paths: readonly string[]): void {
    for (const path of paths) if (plain(path)) this.granted.add(path);
  }

  async open(path: string): Promise<OpenedFile> {
    if (!this.allows(path)) return { kind: 'notice', notice: 'outside' };
    const target = await realpath(path).catch(() => path);
    if (!this.allows(target)) return { kind: 'notice', notice: 'outside' };
    const file = await readPanelFile(target);
    if (file.kind !== 'notice') this.granted.add(path);
    return file;
  }

  // Only an explicit link action reaches this question. Never add the answer to granted:
  // editors, embedded images and the presentation host all consult that set.
  async followLink(
    path: string,
    confirm: (target: string) => Promise<boolean>,
  ): Promise<FileLinkResult> {
    if (!plain(path)) return { kind: 'notice', notice: 'unreadable' };
    let target: string;
    try {
      target = await realpath(path);
      if (this.allows(path) && this.allows(target)) return 'open';
      if (!(await stat(target)).isFile()) return { kind: 'notice', notice: 'unreadable' };
    } catch (error) {
      if (this.allows(path)) return 'open';
      const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
      return { kind: 'notice', notice: missing ? 'missing' : 'unreadable' };
    }
    if (!(await confirm(target))) return 'cancel';
    // A link changed while the question was up. Its new destination was never approved.
    if ((await realpath(path).catch(() => null)) !== target) {
      return { kind: 'notice', notice: 'unreadable' };
    }
    return readPanelFile(target);
  }

  // Agent-directed presentation uses the editor's existing permission, after resolving links too.
  // It grants nothing, opens no viewer and reads no file contents.
  async presentationPath(path: string): Promise<string | null> {
    if (!this.allows(path)) return null;
    try {
      const canonical = await realpath(path);
      if (!this.allows(canonical) || !(await stat(canonical)).isFile()) return null;
      return canonical;
    } catch {
      return null;
    }
  }

  // Recheck both names after the broker has checked the destination. A symlink
  // cannot turn another file type into HTML. This read never grants a path. Only
  // the paths decide that a file is outside, whether or not it exists.
  async browserHtml(
    path: string,
    checked: string,
  ): Promise<string | { notice: 'outside' | 'binary' | 'too-large' } | null> {
    if (!/\.html?$/i.test(path) || !/\.html?$/i.test(checked)) return null;
    if (!this.allows(path) || !this.allows(checked)) return { notice: 'outside' };
    if ((await this.presentationPath(path)) !== checked) return null;
    const file = await readContents(checked);
    if (file.kind === 'notice' && (file.notice === 'binary' || file.notice === 'too-large'))
      return { notice: file.notice };
    return file.kind === 'text' ? file.text : null;
  }

  // An image a rendered Markdown or HTML file shows: one the editors may read, of a type the window
  // draws, of at most 10 MB, as data; null for any other.
  async image(path: string): Promise<FileImage | null> {
    const mediaType = imageTypes[extname(path).toLowerCase()];
    if (mediaType === undefined || !this.allows(path)) return null;
    const target = await realpath(path).catch(() => null);
    if (target === null || !this.allows(target)) return null;
    const result = await readContents(target, mediaType);
    return result.kind === 'image' ? result.image : null;
  }

  async save(path: string, text: string): Promise<SaveResult> {
    if (!this.allows(path)) return { saved: false, reason: 'outside' };
    const target = await realpath(path).catch(() => path);
    if (!this.allows(target)) return { saved: false, reason: 'outside' };
    return writeText(path, text);
  }

  // The files a window's editors show, by the window's id; each call replaces that window's last
  // list. Files not open to the editors are left out.
  watch(windowId: number, paths: readonly string[]): void {
    this.watching.set(windowId, new Set(paths.filter((path) => this.allows(path))));
    this.updateWatcher();
  }

  // A window closed, or its page loaded again: its files are watched no more.
  forget(windowId: number): void {
    if (this.watching.delete(windowId)) this.updateWatcher();
  }

  // Hears of each change on disk to a file some window watches.
  onChange(listener: (path: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.watcher.close();
  }

  private allows(path: string): boolean {
    if (!plain(path)) return false;
    return (
      this.granted.has(path) ||
      this.workspaceFolders().some((folder) =>
        path.startsWith(folder.endsWith('/') ? folder : `${folder}/`),
      )
    );
  }

  private updateWatcher(): void {
    this.watcher.set(new Set([...this.watching.values()].flatMap((paths) => [...paths])));
  }
}

function plain(path: string): boolean {
  return (
    isAbsolute(path) && normalize(path) === path && !path.endsWith('/') && !path.includes('\0')
  );
}
