import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from './markdown';

afterEach(cleanup);

// The TeX of each formula KaTeX set, from the MathML it adds for VoiceOver.
const formulas = (container: HTMLElement) =>
  [...container.querySelectorAll('annotation[encoding="application/x-tex"]')].map(
    (annotation) => annotation.textContent,
  );

describe('Markdown', () => {
  it('sets math in each delimiter models write, inline and on its own', () => {
    const { container } = render(
      <Markdown
        text={'Let $x^2$ and \\(a+b\\) be.\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n\\[ E = mc^2 \\]'}
      />,
    );
    expect(formulas(container)).toEqual(['x^2', 'a+b', '\\int_0^1 x\\,dx', 'E = mc^2']);
    expect(container.querySelectorAll('.katex-display')).toHaveLength(2);
  });

  it('leaves prices as text, and shows a formula KaTeX cannot read in place', () => {
    const { container } = render(<Markdown text={'It costs $5, or $6.\n\n$\\frac{1}{$'} />);
    expect(container.textContent).toContain('It costs $5, or $6.');
    expect(container.querySelector('.katex-error')).not.toBeNull();
  });

  it('highlights code whose block names its language, and leaves other code plain', () => {
    const { container } = render(
      <Markdown
        text={'```ts\nconst answer = 42;\n```\n\n```\nconst plain = 1;\n```\n\n`const inline`'}
      />,
    );
    const [named, unnamed] = [...container.querySelectorAll('pre code')];
    expect(named?.querySelector('.hljs-keyword')?.textContent).toBe('const');
    expect(named?.querySelector('.hljs-number')?.textContent).toBe('42');
    expect(unnamed?.querySelector('[class^="hljs-"]')).toBeNull();
    // Inline code takes its inset and fill from markdown.css, which leaves a block's code to its pre.
    const inline = screen.getByText('const inline');
    expect(inline.className).toBe('markdown-code');
    expect(inline.closest('pre')).toBeNull();
  });

  it('keeps a table column’s alignment', () => {
    render(<Markdown text={'| Name | Count |\n| :-- | --: |\n| a | 1 |'} />);
    expect(screen.getByText('1').style.textAlign).toBe('right');
  });

  it('draws images as it is told, links to them by default, and hands links that are not web links to whoever follows them', () => {
    const onLink = vi.fn();
    const { container, rerender } = render(
      <Markdown
        text={'![chart](img/chart.png) [guide](docs/guide.md) [site](https://example.com)'}
        onLink={onLink}
      />,
    );
    // Without a way to draw it, an image is a link to it, never fetched.
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('link', { name: 'chart' }).getAttribute('href')).toBe('img/chart.png');
    fireEvent.click(screen.getByRole('link', { name: 'guide' }));
    expect(onLink).toHaveBeenCalledWith('docs/guide.md');
    // The window opens the web address without navigating the current page.
    const web = screen.getByRole('link', { name: 'site' });
    expect(web.getAttribute('target')).toBe('_blank');
    expect(web.getAttribute('rel')).toBe('noopener noreferrer');
    // Stand in for the window so the test browser never loads the site.
    const follow = vi.fn();
    const intercept = (event: MouseEvent) => {
      if (!event.defaultPrevented) follow();
      event.preventDefault();
    };
    document.addEventListener('click', intercept, { once: true });
    fireEvent.click(web);
    expect(follow).toHaveBeenCalledOnce();
    expect(onLink).toHaveBeenCalledOnce();
    rerender(
      <Markdown
        text="![chart](img/chart.png)"
        image={(src, alt) => <span data-testid="drawn">{`${alt}:${src}`}</span>}
      />,
    );
    expect(screen.getByTestId('drawn').textContent).toBe('chart:img/chart.png');
  });

  it('uses the outer destination once when an image labels a link', () => {
    const onLink = vi.fn();
    const { container } = render(
      <Markdown
        text="[![Thumb](../NOTES)](../doc.md) [![Badge](https://example.com/badge.png)](https://example.com/docs)"
        onLink={onLink}
      />,
    );
    expect(container.querySelector('a a')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(2);
    fireEvent.click(screen.getByRole('link', { name: 'Thumb' }));
    expect(onLink).toHaveBeenCalledExactlyOnceWith('../doc.md');
    expect(screen.getByRole('link', { name: 'Badge' }).getAttribute('href')).toBe(
      'https://example.com/docs',
    );
  });

  it('leaves unsupported addresses as text and keeps fragments on the page', () => {
    const onLink = vi.fn();
    render(
      <Markdown
        text="[unsafe](javascript:alert) [email](mailto:you@example.com) [network](//host/file) [remote](file://host/path) [note](#note)"
        onLink={onLink}
      />,
    );
    const note = screen.getByRole('link');
    expect(note.getAttribute('href')).toBe('#note');
    expect(note.hasAttribute('target')).toBe(false);
    fireEvent.click(note);
    expect(onLink).not.toHaveBeenCalled();
  });

  it('hands only the path of a local file URL to the caller and never loads it as an image', () => {
    const onLink = vi.fn();
    const image = vi.fn();
    const text = '[Guide](file:///project/guide%20book.md#intro) ![Photo](file:///project/a.png)';
    const { rerender } = render(<Markdown text={text} image={image} onLink={onLink} />);
    expect(image).not.toHaveBeenCalled();
    const guide = screen.getByRole('link', { name: 'Guide' });
    expect(guide.getAttribute('href')).toBe('/project/guide%20book.md#intro');
    expect(fireEvent.click(guide)).toBe(false);
    expect(onLink).toHaveBeenCalledExactlyOnceWith('/project/guide%20book.md#intro');
    rerender(<Markdown text={text} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Guide')).toBeDefined();
  });

  it('sets a document’s blocks in a box whose style keeps its text at a readable width beside its tables', () => {
    const text = 'Text\n\n| a |\n| - |\n| b |';
    const { container, rerender } = render(<Markdown text={text} document />);
    const box = container.firstElementChild;
    expect(box?.className).toBe('markdown-document');
    expect(Array.from(box?.children ?? []).map((block) => block.className)).toEqual([
      'my-2 first:mt-0 last:mb-0',
      'markdown-table my-2 overflow-x-auto',
    ]);
    // The activity's text has no such box: its blocks sit in whatever holds them.
    rerender(<Markdown text={text} />);
    expect(container.querySelector('.markdown-document')).toBeNull();
    expect(container.firstElementChild?.tagName).toBe('P');
  });

  it('sets headings at a document’s sizes when asked, and at the activity’s otherwise', () => {
    const { rerender } = render(<Markdown text="# Title" />);
    expect(screen.getByRole('heading').tagName).toBe('H3');
    rerender(<Markdown text="# Title" document />);
    expect(screen.getByRole('heading').tagName).toBe('H1');
  });
});

describe('a code block drawn by the caller', () => {
  it('gives the block’s text and language, highlighted or not, with the block as drawn', () => {
    const codeBlock = vi.fn(
      (block: { code: string; language: string | undefined }, drawn: React.ReactNode) => (
        <div data-testid={`block-${block.language ?? 'none'}`}>{drawn}</div>
      ),
    );
    render(
      <Markdown text={'```bash\nls -la | wc -l\n```\n\n```\nplain\n```'} codeBlock={codeBlock} />,
    );
    expect(codeBlock.mock.calls.map(([block]) => block)).toEqual([
      { code: 'ls -la | wc -l', language: 'bash' },
      { code: 'plain', language: undefined },
    ]);
    expect(screen.getByTestId('block-bash').textContent).toContain('ls -la | wc -l');
  });
});
