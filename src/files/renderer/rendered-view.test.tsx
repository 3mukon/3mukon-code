import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initI18n } from '../../i18n/renderer/i18n';
import type { FilesBridge } from '../shared/files';
import { PAGE } from './data-tree';
import { RenderedView, resolveFileLink, ViewToggle } from './rendered-view';

beforeAll(() => {
  initI18n(['en-US']);
});
afterEach(cleanup);

const bridge = () => ({
  image: vi.fn<FilesBridge['image']>(() =>
    Promise.resolve({ mediaType: 'image/png', data: 'iVBO' }),
  ),
});

describe('resolveFileLink', () => {
  it('takes a link’s path from the file’s folder, leaving out its query and fragment', () => {
    expect(resolveFileLink('/w/docs', 'guide.md')).toBe('/w/docs/guide.md');
    expect(resolveFileLink('/w/docs', './img/a%20b.png?raw=1#top')).toBe('/w/docs/img/a b.png');
    expect(resolveFileLink('/w/docs', '../README.md')).toBe('/w/README.md');
    expect(resolveFileLink('/w/docs', '/etc/hosts')).toBe('/etc/hosts');
    expect(resolveFileLink('/w/docs', 'a%23b%3F.md#L3')).toBe('/w/docs/a#b?.md');
  });

  it.each(['https://example.com/a.md', '#usage', '?raw', '//host/path', 'bad%zz', 'a%00b'])(
    'ignores %s',
    (href) => {
      expect(resolveFileLink('/w/docs', href)).toBeNull();
    },
  );
});

describe('RenderedView', () => {
  it('bounds distinct image reads even if none of the images can be read', async () => {
    const given = bridge();
    given.image.mockResolvedValue(null);
    const text = Array.from({ length: 70 }, (_, i) => `<img src="${String(i)}.png">`).join('');
    render(<RenderedView bridge={given} path="/w/a.html" format="html" text={text} />);
    await screen.findByLabelText('Static HTML preview');
    expect(given.image).toHaveBeenCalledTimes(64);
  });

  it('stops fetching once an image exceeds the combined budget', async () => {
    const given = bridge();
    given.image.mockResolvedValueOnce({
      mediaType: 'image/png',
      data: 'A'.repeat(14 * 1024 * 1024),
    });
    render(
      <RenderedView
        bridge={given}
        path="/w/a.html"
        format="html"
        text={'<img src="a.png"><img src="b.png"/>'}
      />,
    );
    const frame = await screen.findByLabelText('Static HTML preview');
    expect(frame.getAttribute('srcdoc')).not.toContain('data:image/png');
    expect(given.image).toHaveBeenCalledExactlyOnceWith('/w/a.png');
  });

  it('resolves only relative HTML images and does not fetch them for a confirmed snapshot', async () => {
    const given = bridge();
    const props = {
      bridge: given,
      path: '/w/docs/notes.html',
      format: 'html' as const,
      text: '<p>Report</p><img src="../a.png"><img src="../a.png"><img src="/b.png"><img src="https://example.org/c.png">',
    };
    const { rerender } = render(<RenderedView {...props} preview={{ sniffed: false }} />);
    const frame = await screen.findByLabelText('Static HTML preview');
    expect(frame.getAttribute('srcdoc')).toContain('Report');
    expect(frame.getAttribute('srcdoc')).not.toContain('a.png');
    expect(given.image).not.toHaveBeenCalled();
    await act(async () => {
      rerender(<RenderedView {...props} />);
      await Promise.resolve();
    });
    expect(given.image).toHaveBeenCalledExactlyOnceWith('/w/a.png');
    expect(frame.getAttribute('srcdoc')).toContain('data:image/png;base64,iVBO');
  });

  it('keeps the links within an HTML document and removes every other address', async () => {
    const text =
      '<a href="#end" ping="https://example.org/p" target="_top">Contents</a><a href="b.html">B</a><a href="https://example.org/#end">C</a>';
    render(<RenderedView path="/w/a.html" format="html" text={text} />);
    const page = (await screen.findByLabelText('Static HTML preview')).getAttribute('srcdoc');
    expect(page).toContain('<a href="#end">Contents</a><a>B</a><a>C</a>');
    // Ahead of the file's own markup, in the mode the frame lays every document out in.
    expect(page).toMatch(/^<!doctype html><base href="about:srcdoc"><meta http-equiv="Content-Sec/);
  });

  it('renders Markdown as a document, opening linked files and showing the images beside it', async () => {
    const given = bridge();
    const onOpenFile = vi.fn();
    render(
      <RenderedView
        bridge={given}
        path="/w/docs/notes.md"
        format="markdown"
        text={'# Notes\n\nSee [the guide](guide.md).\n\n![chart](img/chart.png)'}
        onOpenFile={onOpenFile}
      />,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Notes');
    fireEvent.click(screen.getByRole('link', { name: 'the guide' }));
    expect(onOpenFile).toHaveBeenCalledWith('/w/docs/guide.md');
    await act(async () => {
      await Promise.resolve();
    });
    expect(given.image).toHaveBeenCalledWith('/w/docs/img/chart.png');
    expect(screen.getByRole('img', { name: 'chart' }).getAttribute('src')).toBe(
      'data:image/png;base64,iVBO',
    );
  });

  it('renders JSON as a tree whose first two levels are open, a folded entry saying what it holds', () => {
    const data = {
      name: 'app',
      deps: { react: { version: '19' }, selected: true },
      'quoted"key\\path': ['item, one', null, 3],
      empty: {},
    };
    render(
      <RenderedView bridge={bridge()} path="/w/a.json" format="json" text={JSON.stringify(data)} />,
    );
    const tree = screen.getByRole('tree');
    expect(tree.textContent).toContain('"name": "app",');
    // The third level, react's object, starts folded, saying how many entries it holds.
    const react = within(tree).getByRole('button', { name: /react/ });
    expect(react.textContent).toContain('1 entry},');
    fireEvent.click(react);
    expect(JSON.parse(tree.textContent) as unknown).toEqual(data);
  });

  it('shows each JSON array item’s index from an attribute, which the tree’s text leaves out', () => {
    const data = { list: ['a', { b: true }], nested: [[1]] };
    render(
      <RenderedView
        bridge={bridge()}
        path="/w/list.json"
        format="json"
        text={JSON.stringify(data)}
      />,
    );
    const tree = screen.getByRole('tree');
    // The third level starts folded: open it, an object and an array.
    for (const folded of within(tree).getAllByRole('button', { name: /1 entry/ })) {
      fireEvent.click(folded);
    }
    const indices = Array.from(tree.querySelectorAll('[data-index]'));
    expect(indices.map((index) => index.getAttribute('data-index'))).toEqual([
      '0: ',
      '1: ',
      '0: ',
      '0: ',
    ]);
    // The style draws each, and they hold no text that a copy would take.
    expect(indices.every((index) => index.textContent === '')).toBe(true);
    expect(indices[0]?.className).toContain('before:content-[attr(data-index)]');
    expect(JSON.parse(tree.textContent) as unknown).toEqual(data);
  });

  it('shows each JSON number as the file writes it', () => {
    render(
      <RenderedView
        bridge={bridge()}
        path="/w/numbers.json"
        format="json"
        text='{"id": 12345678901234567891, "price": 1.50, "far": 1e400}'
      />,
    );
    expect(screen.getByRole('tree').textContent).toBe(
      '{"id": 12345678901234567891,"price": 1.50,"far": 1e400}',
    );
  });

  it('closes each expanded container after its indented children', () => {
    render(
      <RenderedView
        bridge={bridge()}
        path="/w/list.json"
        format="json"
        text='{"items":[1,2],"enabled":true}'
      />,
    );
    const closings = () =>
      screen.getAllByRole('group').map((children) => children.nextElementSibling?.textContent);
    expect(closings()).toEqual(['}', '],']);
    fireEvent.click(screen.getByRole('button', { name: /items/ }));
    expect(closings()).toEqual(['}']);
  });

  it('shows a long array a page at a time', () => {
    const items = Array.from({ length: PAGE + 5 }, (_, index) => index);
    render(
      <RenderedView
        bridge={bridge()}
        path="/w/a.json"
        format="json"
        text={JSON.stringify(items)}
      />,
    );
    const more = screen.getByRole('button', { name: 'Show 5 more (5 left)' });
    expect(more.parentElement?.previousElementSibling?.textContent).toBe(`${String(PAGE - 1)},`);
    fireEvent.click(more);
    expect(screen.queryByRole('button', { name: /more/ })).toBeNull();
    expect(JSON.parse(screen.getByRole('tree').textContent) as unknown).toEqual(items);
  });

  it.each([
    ['yaml', 'items: [one, two]'],
    ['toml', 'items = ["one", "two"]'],
  ] as const)('keeps the tree labels and array indices for %s', (format, text) => {
    render(
      <RenderedView bridge={bridge()} path={`/w/list.${format}`} format={format} text={text} />,
    );
    const tree = screen.getByRole('tree');
    expect(tree.textContent).toContain('items: [');
    expect(within(tree).getByText('"one"').closest('li')?.textContent).toBe('0: "one"');
  });

  it('renders CSV as a table with its header, SVG as an image, and says where a text fails to parse', () => {
    const { rerender } = render(
      <RenderedView bridge={bridge()} path="/w/a.csv" format="csv" text={'name,age\nAda,36\n'} />,
    );
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'name',
      'age',
    ]);
    expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Ada', '36']);
    rerender(
      <RenderedView bridge={bridge()} path="/w/a.json" format="json" text={'{\n  "a": 1,\n}'} />,
    );
    expect(screen.getByText(/This JSON doesn’t parse at line 3, column 1\./)).toBeTruthy();
  });
});

describe('ViewToggle', () => {
  it('offers the rendered view and the raw text, the chosen one pressed', () => {
    const onChange = vi.fn();
    render(<ViewToggle view="rendered" onChange={onChange} />);
    const group = screen.getByRole('group', { name: 'View' });
    expect(
      within(group).getByRole('button', { name: 'Rendered' }).getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(within(group).getByRole('button', { name: 'Raw' }));
    expect(onChange).toHaveBeenCalledWith('raw');
  });
});
