import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_IMAGE_BYTES, type FileImage, type FilesBridge } from '../shared/files';

// The base and the policy precede all file markup, in the detached parser and in
// the final frame. The frame has an opaque origin and no sandbox exceptions. Only
// the parent can supply permitted images, as data. With this base, a link within
// the document scrolls the frame and no other relative address resolves.
// Keep the tags adjacent so repeated parses do not add a whitespace node.
const prefix = `<!doctype html><base href="about:srcdoc"><meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer">`;

interface HtmlSource {
  text: string;
  image: FilesBridge['image'] | undefined;
  resolve: (src: string) => string | null;
}

// Parse the full document to keep the language and classes on html.
function stripped(html: string) {
  const root = new DOMParser().parseFromString(prefix + html, 'text/html').documentElement;
  for (const node of root.querySelectorAll(
    'script,base,meta,link,iframe,frame,object,embed,template,source',
  ))
    node.remove();
  for (const node of root.querySelectorAll('a,area')) {
    if (!node.getAttribute('href')?.trimStart().startsWith('#')) node.removeAttribute('href');
    for (const name of ['xlink:href', 'ping', 'target']) node.removeAttribute(name);
  }
  for (const node of root.querySelectorAll('input,button,textarea,select'))
    node.setAttribute('disabled', '');
  for (const node of [root, ...root.querySelectorAll('[contenteditable],[autofocus]')]) {
    Element.prototype.removeAttribute.call(node, 'contenteditable');
    Element.prototype.removeAttribute.call(node, 'autofocus');
  }
  for (const node of root.querySelectorAll('img')) node.removeAttribute('srcset');
  return root;
}

// Serializing malformed HTML can turn text into new elements. Only frame markup
// that survives another parse and cleanup unchanged.
function settled(html: string) {
  let markup = stripped(html).outerHTML;
  for (let pass = 0; pass < 3; pass++) {
    const root = stripped(markup);
    const next = root.outerHTML;
    if (next === markup) return root;
    markup = next;
  }
  return null;
}

async function staticPage({ text, image, resolve }: HtmlSource, signal: AbortSignal) {
  const page = settled(text);
  if (!page) return null;
  // Limit reads and the total expansion of the HTML, including repeated images.
  // An image address cannot change how the settled markup parses.
  const images = new Map<string, FileImage | null>();
  let remaining = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
  for (const node of page.querySelectorAll('img')) {
    const src = node.getAttribute('src')?.trim() ?? '';
    if (/^data:image\//i.test(src)) continue;
    node.removeAttribute('src');
    if (!image || !src || /^(\/|%2f)/i.test(src) || remaining <= 0) continue;
    const path = resolve(src);
    if (path === null) continue;
    if (!images.has(path)) {
      if (images.size >= 64) continue;
      const found = await image(path).catch(() => null);
      if (signal.aborted) return null;
      if (found && found.data.length > remaining) {
        remaining = 0;
        continue;
      }
      images.set(path, found);
    }
    const loaded = images.get(path);
    if (!loaded || loaded.data.length > remaining) continue;
    remaining -= loaded.data.length;
    node.setAttribute('src', `data:${loaded.mediaType};base64,${loaded.data}`);
  }
  return prefix + page.outerHTML;
}

export function HtmlPreview({ text, image, resolve }: HtmlSource) {
  const { t } = useTranslation();
  const [page, setPage] = useState<string | null>();
  useEffect(() => {
    const abort = new AbortController();
    void staticPage({ text, image, resolve }, abort.signal)
      .catch(() => null)
      .then((next) => {
        if (!abort.signal.aborted) setPage(next);
      });
    return () => {
      abort.abort();
    };
  }, [text, image, resolve]);
  if (page === null)
    return (
      <pre className="h-full overflow-auto p-5 font-mono text-[12.5px] [overflow-wrap:anywhere] whitespace-pre-wrap text-ink select-text">
        {text}
      </pre>
    );
  return (
    // A file dragged directly from Finder reaches this box before any drag
    // event on the panel area. Ordinary pointer hover enables the document.
    <div className="flex h-full min-h-0 min-w-0 flex-col [&:not(:hover)>iframe]:pointer-events-none">
      <p className="px-4 pb-2 text-[11px] text-muted">
        {t('files.rendered.html')} · {t('files.rendered.noScripts')}
      </p>
      {page && (
        <iframe
          className="min-h-0 w-full flex-1 border-0 bg-[Canvas] [color-scheme:light]"
          aria-label={t('files.rendered.html')}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={page}
        />
      )}
    </div>
  );
}
