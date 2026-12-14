// The largest file the editor opens, in bytes; a larger one opens as a notice.
export const MAX_EDITABLE_BYTES = 5 * 1024 * 1024;

// Why a panel shows a notice instead of text or an image.
export type FileNotice =
  | 'binary'
  | 'too-large'
  | 'image-too-large'
  | 'invalid-image'
  | 'missing'
  | 'unreadable'
  | 'outside';

// Text keeps its line breaks and records any initial byte order mark separately.
export type OpenedFile =
  | { kind: 'text'; text: string; bom: boolean }
  | { kind: 'image'; image: FileImage }
  | { kind: 'notice'; notice: FileNotice };

// An ordinary panel, a cancelled request, or one read-only snapshot for the requesting panel.
export type FileLinkResult = 'open' | 'cancel' | OpenedFile;

// Whether a save wrote the file, and if not why: the user may not write it, it lies in no workspace
// and was not dropped on the window, or writing failed otherwise.
export type SaveResult =
  { saved: true } | { saved: false; reason: 'denied' | 'outside' | 'failed' };

// The largest image a panel or rendered Markdown file shows, in bytes.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// An image for a panel or Markdown view, as its media type and its bytes in base64.
export interface FileImage {
  mediaType: string;
  data: string;
}

// The user's answer when a panel with unsaved changes closes.
export type CloseAnswer = 'save' | 'discard' | 'cancel';

// Paths are absolute. Only followLink can ask for one read outside the editor's permissions.
export interface FilesBridge {
  open(path: string): Promise<OpenedFile>;
  followLink(path: string): Promise<FileLinkResult>;
  // Writes the text as UTF-8, over what the file holds.
  save(path: string, text: string): Promise<SaveResult>;
  // The files the window's editors show, whose changes on disk it hears of; each call replaces the
  // last one's list.
  watch(paths: readonly string[]): Promise<void>;
  // A watched file changed on disk, was replaced or was removed.
  onChange(listener: (path: string) => void): () => void;
  // Asks whether to save a file's changes before its panel closes.
  confirmClose(name: string): Promise<CloseAnswer>;
  // An image a rendered Markdown file shows, where the editors may read it, of a type the window
  // draws and of at most MAX_IMAGE_BYTES; null otherwise.
  image(path: string): Promise<FileImage | null>;
}
