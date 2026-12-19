import { createContext, memo, useContext, useMemo, type ReactNode } from 'react';
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type ExtraProps,
  type UrlTransform,
} from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';
import './markdown.css';
import { withMathDelimiters } from './math-delimiters';

// An image carried in a data URL.
const dataImage = /^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/]+={0,2}$/;

// The window hands new-window requests to the browser without starting a navigation of the app.
const webLink = /^https?:/i;

// An image inside a link is its label. It must not add a second interactive target.
const InsideLink = createContext(false);

export interface MarkdownProps {
  text: string;
  // Draws local or embedded images. An image left undrawn or on the web becomes a link.
  image?: (src: string, alt: string, linked: boolean) => ReactNode;
  // Opens a file path. Without this callback a file link shows as text.
  onLink?: (href: string) => void;
  // A document's look, as a file shows: headings each a size of its own, and text at a readable width
  // beside tables that may take the whole width; otherwise the activity's, at the text's size.
  document?: boolean;
  // Draws a code block, given its text and the language it names and the block as drawn, such as with
  // actions beside it; without it, or where it gives the block back, the block shows as it is.
  codeBlock?: (
    block: { code: string; language: string | undefined },
    drawn: ReactNode,
  ) => ReactNode;
}

// How each element looks, in the type of whatever holds the text.
function componentsFor({
  image,
  onLink,
  document = false,
  codeBlock,
}: Omit<MarkdownProps, 'text'>): Components {
  const link = (href: string | undefined, children: ReactNode) => {
    if (!href || href.startsWith('//')) return children;
    const web = webLink.test(href);
    const file = !web && !href.startsWith('#');
    if (file && (onLink === undefined || /^[a-z][\w+.-]*:/i.test(href))) return children;
    return (
      <a
        href={href}
        {...(web ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        onClick={(event) => {
          if (!file) return;
          event.preventDefault();
          onLink?.(href);
        }}
        className="text-accent underline underline-offset-2"
      >
        <InsideLink value={true}>{children}</InsideLink>
      </a>
    );
  };
  return {
    p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
    ...(document
      ? {
          h1: ({ children }) => (
            <h1 className="mt-6 mb-3 text-[20px] leading-tight font-bold first:mt-0">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-5 mb-2 text-[16px] leading-snug font-bold first:mt-0">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-4 mb-2 text-[14px] font-bold first:mt-0">{children}</h3>
          ),
          h4: ({ children }) => <h4 className="mt-3 mb-1.5 font-bold first:mt-0">{children}</h4>,
        }
      : {
          h1: ({ children }) => <h3 className="mt-4 mb-2 font-medium first:mt-0">{children}</h3>,
          h2: ({ children }) => <h3 className="mt-4 mb-2 font-medium first:mt-0">{children}</h3>,
          h3: ({ children }) => <h3 className="mt-3 mb-1.5 font-medium first:mt-0">{children}</h3>,
          h4: ({ children }) => <h4 className="mt-3 mb-1.5 font-medium first:mt-0">{children}</h4>,
        }),
    ul: ({ children }) => <ul className="my-2 list-disc pl-5">{children}</ul>,
    ol: ({ children }) => <ol className="my-2 list-decimal pl-5">{children}</ol>,
    li: ({ children }) => <li className="my-0.5">{children}</li>,
    a: ({ children, href }) => link(href, children),
    blockquote: ({ children }) => (
      <blockquote className="my-2 rounded-sm border-l-[3px] border-line paper-well py-1 pr-2 pl-3 text-muted">
        {children}
      </blockquote>
    ),
    pre: ({ children, node }) => {
      const drawn = (
        <pre className="my-2 overflow-x-auto rounded-md border border-dashed border-line paper-well px-3 py-2">
          {children}
        </pre>
      );
      if (codeBlock === undefined) return drawn;
      const code = node?.children.find(
        (child): child is Element => child.type === 'element' && child.tagName === 'code',
      );
      return codeBlock(
        { code: textOf(code).replace(/\n$/, ''), language: languageOf(code) },
        drawn,
      );
    },
    code: ({ children, className }) => (
      <code className={className === undefined ? 'markdown-code' : `markdown-code ${className}`}>
        {children}
      </code>
    ),
    table: ({ children }) => (
      <div className="markdown-table my-2 overflow-x-auto">
        <table className="border-collapse">{children}</table>
      </div>
    ),
    // A column's alignment comes in its cells' style.
    th: ({ children, style }) => (
      <th style={style} className="border border-line paper-well px-2 py-1 text-left font-medium">
        {children}
      </th>
    ),
    td: ({ children, style }) => (
      <td style={style} className="border border-line px-2 py-1">
        {children}
      </td>
    ),
    hr: () => <hr className="my-3 border-line" />,
    img: function Image({ src, alt }) {
      const linked = useContext(InsideLink);
      const address = typeof src === 'string' ? src : '';
      if (address === '') return null;
      const drawn = webLink.test(address) ? undefined : image?.(address, alt ?? '', linked);
      const label = alt === undefined || alt === '' ? address : alt;
      return drawn ?? (linked ? label : link(address, label));
    },
  };
}

// The rendered tree's elements and their children, as react-markdown gives a block's node.
type Element = NonNullable<ExtraProps['node']>;
type ElementContent = Element['children'][number];

// The text a node of the rendered tree holds, highlighting's spans and all.
function textOf(node: ElementContent | Element | undefined): string {
  if (node === undefined) return '';
  if (node.type === 'text') return node.value;
  if (node.type !== 'element') return '';
  return node.children.map((child) => textOf(child)).join('');
}

// The language a code element names in its class, as a fence's info string gives it.
function languageOf(code: Element | undefined): string | undefined {
  const names = code?.properties.className;
  const list = Array.isArray(names) ? names : [];
  const named = list.find((name) => typeof name === 'string' && name.startsWith('language-'));
  return typeof named === 'string' ? named.slice('language-'.length) : undefined;
}

// A local file URL supplies only its absolute path to the file handler. Never allow a host,
// pass a file scheme to the window or enable file URLs as image sources.
const urlTransform: UrlTransform = (url, key, node) => {
  if (key === 'href' && node.tagName === 'a' && /^file:\/\/\/(?!\/)/i.test(url)) {
    return url.slice('file://'.length);
  }
  if (key === 'src' && node.tagName === 'img' && dataImage.test(url)) return url;
  return defaultUrlTransform(url);
};

// Math set by KaTeX: an error shows in place, in the removed lines' red, rather than stopping the
// text, and commands that would load or link anything are refused (KaTeX's trust stays off).
const katex = { throwOnError: false, strict: 'ignore', errorColor: 'var(--del)' } as const;
// Code highlighted by highlight.js where its block names its language; a block that names none, or a
// language it does not know, stays plain.
const highlight = { detect: false, plainText: ['text', 'txt', 'plain', 'plaintext'] };

// Text as Markdown (ADR-0010, ADR-0018), with GitHub's tables, task lists, strikethrough and
// footnotes, math in any of the delimiters models write (withMathDelimiters), and highlighted code.
// Raw HTML in it is left out rather than rendered, and unsafe link addresses are dropped; a web link
// opens in the default browser, as the app's other links do.
export const Markdown = memo(function Markdown({
  text,
  image,
  onLink,
  document,
  codeBlock,
}: MarkdownProps) {
  const components = useMemo(
    () =>
      componentsFor({
        ...(image === undefined ? {} : { image }),
        ...(onLink === undefined ? {} : { onLink }),
        ...(document === undefined ? {} : { document }),
        ...(codeBlock === undefined ? {} : { codeBlock }),
      }),
    [image, onLink, document, codeBlock],
  );
  const blocks = (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[
        [rehypeKatex, katex],
        [rehypeHighlight, highlight],
      ]}
      components={components}
      urlTransform={urlTransform}
    >
      {withMathDelimiters(text)}
    </ReactMarkdown>
  );
  // A document's blocks sit in a box of their own, whose style gives their widths (markdown.css).
  return document === true ? <div className="markdown-document">{blocks}</div> : blocks;
});
