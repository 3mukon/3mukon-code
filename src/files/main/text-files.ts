import { constants, open, realpath, writeFile, type FileHandle } from 'node:fs/promises';
import {
  MAX_EDITABLE_BYTES,
  MAX_IMAGE_BYTES,
  type OpenedFile,
  type SaveResult,
} from '../shared/files';

// Read the resolved destination through one handle. Never follow a replacement link or block
// on a pipe. Keep the byte limit even when the file grows between stat and read.
export async function readContents(path: string, mediaType?: string): Promise<OpenedFile> {
  const limit = mediaType === undefined ? MAX_EDITABLE_BYTES : MAX_IMAGE_BYTES;
  const tooLarge = mediaType === undefined ? 'too-large' : 'image-too-large';
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || (await realpath(path)) !== path) return notice('unreadable');
      if (info.size > limit) return notice(tooLarge);
      const bytes = await readBytes(file, info.size, limit);
      if (bytes.length > limit) return notice(tooLarge);
      if (mediaType !== undefined) {
        return { kind: 'image', image: { mediaType, data: bytes.toString('base64') } };
      }
      return decoded(bytes) ?? notice('binary');
    } finally {
      await file.close();
    }
  } catch (error) {
    return notice(codeOf(error) === 'ENOENT' ? 'missing' : 'unreadable');
  }
}

// Grow only when the measured size was stale. One extra byte distinguishes an exact
// fit from an oversized file without reading the rest of a growing log.
export async function readBytes(
  file: FileHandle,
  measured: number,
  limit: number,
): Promise<Buffer> {
  let buffer = Buffer.alloc(Math.min(measured, limit) + 1);
  let size = 0;
  while (size <= limit) {
    if (size === buffer.length) {
      const next = Buffer.alloc(Math.min(limit + 1, Math.max(4096, size * 2)));
      buffer.copy(next);
      buffer = next;
    }
    const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
    if (bytesRead === 0) break;
    size += bytesRead;
  }
  return buffer.subarray(0, size);
}

// Writes the text as UTF-8 over what the file holds, through the file itself, so that a link keeps
// pointing to it and the file keeps its permissions; a missing file is created in its folder.
export async function writeText(path: string, text: string): Promise<SaveResult> {
  try {
    await writeFile(path, text, 'utf8');
    return { saved: true };
  } catch (error) {
    const code = codeOf(error);
    return { saved: false, reason: code === 'EACCES' || code === 'EPERM' ? 'denied' : 'failed' };
  }
}

function decoded(bytes: Buffer): OpenedFile | undefined {
  if (bytes.includes(0)) return undefined;
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bom ? bytes.subarray(3) : bytes,
    );
    return { kind: 'text', text, bom };
  } catch {
    return undefined;
  }
}

function notice(why: Extract<OpenedFile, { kind: 'notice' }>['notice']): OpenedFile {
  return { kind: 'notice', notice: why };
}

function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}
