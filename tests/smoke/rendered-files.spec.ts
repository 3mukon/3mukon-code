import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator } from '@playwright/test';
import { answerQuestion, dataFolder, launch, pickFolder } from './app';

// A one-pixel PNG.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

// Types a shortcut with ⌘ while a static preview has the focus. Native input passes through
// Electron's before-input-event, which Playwright's does not. This input goes on to the app's own
// page even then, unlike a person's, so only the app taking the key shows that it would hear one.
async function nativeKey(app: ElectronApplication, keyCode: string) {
  const taken = await app.evaluate(({ BrowserWindow }, keyCode) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!contents?.focusedFrame?.url.startsWith('about:srcdoc')) throw Error('Preview lost focus');
    const pressed = new Promise<boolean>((resolve) => {
      contents.once('before-input-event', (event) => {
        resolve(event.defaultPrevented);
      });
    });
    for (const type of ['keyDown', 'keyUp'] as const)
      contents.sendInputEvent({ type, keyCode, modifiers: ['meta'] });
    return pressed;
  }, keyCode);
  expect(taken).toBe(true);
}

test('HTML renders as an isolated static document and follows the editor', async () => {
  const data = dataFolder();
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'smoke-html-')));
  const path = join(folder, 'report.HTM');
  const font = readFileSync(
    new URL(import.meta.resolve('katex/dist/fonts/KaTeX_Main-Regular.woff2')),
    'base64',
  );
  writeFileSync(join(folder, 'dot.png'), PIXEL);
  writeFileSync(
    path,
    [
      '<!doctype html><html lang="zh" class="report"><head><style>',
      `@font-face { font-family: Report; src: url(https://example.invalid/site.woff2), url(data:font/woff2;base64,${font}) }`,
      'html.report:lang(zh) h1 { font-family: Report; color: rgb(21, 81, 45) }</style></head>',
      '<body><h1>Report</h1><img src="dot.png" alt="dot">',
      '<script>document.querySelector("h1").textContent = "ran"</script>',
      '<img src="https://example.invalid/probe.png" onerror="document.body.remove()">',
      '<link rel="stylesheet" href="https://example.invalid/style.css">',
      '<a href="https://example.invalid/leave">Leave</a>',
      '<meta http-equiv="refresh" content="0;url=https://example.invalid/refresh">',
      '</body></html>',
    ].join(''),
  );
  try {
    const app = await launch(data.path, '--lang=en-US');
    try {
      const window = await app.firstWindow();
      const requests: string[] = [];
      await window.route('https://example.invalid/**', async (route) => {
        requests.push(route.request().url());
        await route.abort();
      });
      await pickFolder(app, folder);
      await window.getByRole('button', { name: 'Add workspace' }).click();
      await answerQuestion(window, 'Trust');
      const workspace = window.getByRole('treeitem', { name: basename(folder), exact: true });
      await workspace.focus();
      await window.keyboard.press('ArrowRight');
      await workspace.getByRole('treeitem', { name: basename(path), exact: true }).focus();
      await window.keyboard.press('Enter');
      const panel = window.getByRole('region', { name: basename(path) });
      const preview = panel.frameLocator('iframe[aria-label="Static HTML preview"]');
      const heading = preview.getByRole('heading');
      await expect(heading).toHaveText('Report');
      await expect(heading).toHaveCSS('color', 'rgb(21, 81, 45)');
      expect(
        await heading.evaluate(async () => {
          await document.fonts.ready;
          return [...document.fonts].map((face) => face.status);
        }),
      ).toEqual(['loaded']);
      await expect(preview.getByAltText('dot')).toHaveAttribute('src', /^data:image\/png;base64,/);
      expect(await heading.evaluate(() => 'bridge' in globalThis)).toBe(false);
      await expect(preview.getByRole('link')).toHaveCount(0);
      await expect(panel.locator('iframe')).toHaveAttribute('sandbox', '');
      await window.emulateMedia({ colorScheme: 'dark' });
      await expect(panel.locator('iframe')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect(heading).toHaveCSS('color', 'rgb(21, 81, 45)');
      writeFileSync(
        path,
        '<h1>Malformed</h1><form><math><mtext></form><form><mglyph><style></math><link rel="dns-prefetch" href="//example.invalid">',
      );
      await expect(heading).toHaveText('Malformed');
      await expect(preview.locator('link')).toHaveCount(0);
      expect(requests).toEqual([]);
      writeFileSync(path, '<h1>Changed</h1>');
      await expect(heading).toHaveText('Changed');
      await expect(panel.getByText(/Static HTML preview/)).toBeVisible();
      await panel.getByRole('button', { name: 'Raw' }).click();
      await window.keyboard.press('Meta+a');
      await window.keyboard.insertText('<h1>Unsaved</h1>');
      await panel.getByRole('button', { name: 'Rendered' }).click();
      await expect(heading).toHaveText('Unsaved');
      await panel.focus();
      await window.keyboard.press('Meta+d');
      await expect(panel).not.toHaveAttribute('aria-current', 'true');
      // Move into the document before the click, as a pointer would. A Finder
      // drag enters without this hover and should reach the surrounding pane.
      await panel.locator('iframe').locator('..').hover({ timeout: 3000 });
      await heading.click();
      await expect(panel).toHaveAttribute('aria-current', 'true');
      await nativeKey(app, 'S');
      await expect.poll(() => readFileSync(path, 'utf8')).toBe('<h1>Unsaved</h1>');
      await panel.getByRole('button', { name: 'Raw' }).click();
      await expect(panel.locator('.cm-content')).toContainText('<h1>Unsaved</h1>');
      await expect(panel.getByText('Unsaved changes')).toHaveCount(0);
      // Enter the preview directly, with no previous drag over the app.
      await panel.getByRole('button', { name: 'Rendered' }).click();
      await expect(heading).toHaveText('Unsaved');
      await window.mouse.move(5, 20);
      const target = await panel.locator('iframe').boundingBox();
      if (!target) throw Error('No preview frame');
      const dropped = join(folder, 'drop.txt');
      writeFileSync(dropped, 'Dropped on HTML');
      const cdp = await window.context().newCDPSession(window);
      try {
        for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop'] as const) {
          await cdp.send('Input.dispatchDragEvent', {
            type,
            x: target.x + target.width / 2,
            y: target.y + target.height / 2,
            data: { items: [], files: [dropped], dragOperationsMask: 1 },
          });
        }
      } finally {
        await cdp.detach();
      }
      await expect(window.getByRole('region', { name: 'drop.txt' })).toContainText(
        'Dropped on HTML',
      );
    } finally {
      // A failed assertion may leave the disposable document dirty.
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      });
      await app.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
    data.remove();
  }
});

test('a static HTML document follows its own links, and drags of the pointer pass over it', async () => {
  const data = dataFolder();
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'smoke-html-links-')));
  writeFileSync(join(folder, 'notes.txt'), 'Notes');
  writeFileSync(
    join(folder, 'guide.html'),
    '<a href="#end">Contents</a><p style="height: 3000px"></p><h1 id="end">End</h1>',
  );
  try {
    const app = await launch(data.path, '--lang=en-US');
    try {
      const window = await app.firstWindow();
      await pickFolder(app, folder);
      await window.getByRole('button', { name: 'Add workspace' }).click();
      await answerQuestion(window, 'Trust');
      const workspace = window.getByRole('treeitem', { name: basename(folder), exact: true });
      await workspace.focus();
      await window.keyboard.press('ArrowRight');
      const row = (name: string) => workspace.getByRole('treeitem', { name, exact: true });
      await row('guide.html').focus();
      await window.keyboard.press('Enter');
      const main = window.getByRole('main');
      const guide = main.getByRole('region', { name: 'guide.html' });
      const preview = guide.frameLocator('iframe');
      const end = preview.getByRole('heading', { name: 'End' });
      const contents = preview.getByRole('link', { name: 'Contents' });
      await expect(contents).toBeInViewport();
      await expect(end).not.toBeInViewport();
      // A press within a frame or two of the document's appearing can still reach the panel instead.
      await expect(async () => {
        await contents.click();
        await expect(end).toBeInViewport({ timeout: 500 });
      }).toPass();
      // The link leaves the focus in the document, whose address now has a fragment. An app
      // shortcut still splits its panel.
      await nativeKey(app, 'D');
      const divider = main.getByRole('separator', { name: 'Resize panels' });
      await expect(divider).toHaveAttribute('aria-valuenow', '50');

      // One step takes the pointer from the divider into the document, as a quick hand does, and
      // the drag goes on there.
      const centre = async (of: Locator) => {
        const box = await of.boundingBox();
        if (!box) throw Error('The element is not shown.');
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
      };
      const line = await centre(divider);
      const wide = await centre(guide);
      await window.mouse.move(line.x, line.y);
      await window.mouse.down();
      await window.mouse.move(wide.x + wide.width / 4, line.y);
      await window.mouse.up();
      await expect.poll(async () => (await centre(guide)).width).toBeLessThan(wide.width - 40);
      const narrow = await centre(guide);
      // Let go over the document, the divider holds still.
      await window.mouse.move(wide.x, line.y);
      expect((await centre(guide)).width).toBe(narrow.width);

      // Another panel's title and a tree row drop on the document's panel too.
      const page = main.getByRole('region', { name: 'New session' });
      const title = await centre(page.getByText('New session', { exact: true }));
      await window.mouse.move(title.x, title.y);
      await window.mouse.down();
      await window.mouse.move(narrow.x, narrow.y);
      await window.mouse.move(narrow.x + 1, narrow.y);
      await window.mouse.up();
      await expect
        .poll(async () => (await centre(page)).x - (await centre(guide)).x)
        .toBeLessThan(0);
      await row('notes.txt').locator('> div').dragTo(guide);
      await expect(main.getByRole('region', { name: 'notes.txt' })).toContainText('Notes');
      await expect(guide).toHaveCount(0);
    } finally {
      await app.close();
    }
  } finally {
    data.remove();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('files of common formats open rendered, with a toggle to their raw text, and one that does not parse opens raw', async () => {
  const data = dataFolder();
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'smoke-rendered-')));
  mkdirSync(join(folder, 'img'));
  writeFileSync(join(folder, 'img', 'pixel.png'), PIXEL);
  writeFileSync(
    join(folder, 'README.md'),
    [
      '# Guide',
      'See [the settings](settings.json).',
      '![pixel](img/pixel.png)',
      'Use `inline code` in a sentence.',
      '```\nfirst line\nsecond line\n```',
      '```text\nfirst line\nsecond line\n```',
      '```ts\nconst answer = 42;\n```',
      '    indented first line\n    indented second line',
      '> A quote with `nested code`.',
      [
        '| Source | Format | Options | Output | Notes |',
        '| --- | --- | --- | --- | --- |',
        '| `sourceIdentifier` | `formatIdentifier` | `renderingOptions` | `outputDefinition` | `documentRevision` |',
      ].join('\n'),
    ].join('\n\n'),
  );
  writeFileSync(join(folder, 'table.csv'), 'Name,Value\nExample,Paper\n');
  // Its id is a number that JavaScript's own numbers would round.
  const settingsText =
    '{"theme": "ink", "id": 12345678901234567891, "recent": ["README.md", "table.csv"], "panels": {"left  \\"panel\\"": {"width": 220}}}';
  writeFileSync(join(folder, 'settings.json'), settingsText);
  writeFileSync(join(folder, 'feed.xml'), '<feed>\n  <title>News</entry>\n</feed>\n');
  writeFileSync(
    join(folder, 'mark.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
  );
  try {
    const app = await launch(data.path, '--lang=en-US');
    try {
      const window = await app.firstWindow();
      await pickFolder(app, folder);
      await window.getByRole('button', { name: 'Add workspace' }).click();
      await answerQuestion(window, 'Trust');
      const workspace = window.getByRole('treeitem', { name: basename(folder), exact: true });
      await workspace.focus();
      await window.keyboard.press('ArrowRight');
      const open = async (name: string) => {
        await workspace.getByRole('treeitem', { name, exact: true }).focus();
        await window.keyboard.press('Enter');
      };
      const main = window.getByRole('main');
      // Markdown renders, its image beside it shown as data, and the toggle sits in its header.
      await open('README.md');
      const readme = main.getByRole('region', { name: 'README.md' });
      await expect(readme.getByRole('heading', { level: 1, name: 'Guide' })).toBeVisible();
      await expect(readme.getByRole('img', { name: 'pixel' })).toHaveAttribute(
        'src',
        /^data:image\/png;base64,/,
      );
      // The table fits the whole panel. In a split it scrolls far enough to reach the last column.
      const tableViewport = readme.getByRole('table').locator('..');
      const tableOverflows = () =>
        tableViewport.evaluate(
          (box: { scrollWidth: number; clientWidth: number }) => box.scrollWidth > box.clientWidth,
        );
      await expect.poll(tableOverflows).toBe(false);
      // The text keeps a readable width, 46rem at the window's root size of 16px, while the table
      // takes the room beside it.
      const prose = await readme.getByText('Use inline code in a sentence.').boundingBox();
      const table = await tableViewport.boundingBox();
      expect(prose?.width).toBeCloseTo(46 * 16, 0);
      expect(table?.width ?? 0).toBeGreaterThan(46 * 16);
      await readme.focus();
      await window.keyboard.press('Meta+d');
      await expect.poll(tableOverflows).toBe(true);
      const lastColumn = readme.getByRole('columnheader', { name: 'Notes' });
      await lastColumn.scrollIntoViewIfNeeded();
      await expect(lastColumn).toBeInViewport({ ratio: 0.99 });
      await window.keyboard.press('Meta+w');
      await expect.poll(tableOverflows).toBe(false);
      const blocks = readme.locator('article pre > code');
      await expect(blocks).toHaveCount(4);
      for (const appearance of ['light', 'dark'] as const) {
        await window.emulateMedia({ colorScheme: appearance });
        const well = appearance === 'light' ? 'rgb(226, 224, 217)' : 'rgb(28, 27, 26)';
        // Opaque fills retain the paper's grain, including inline code nested in a quote or table.
        for (const surface of await readme
          .locator('article pre, article blockquote, article th, article :not(pre) > code')
          .all()) {
          await expect(surface).toHaveCSS('background-color', well);
          await expect(surface).toHaveCSS('background-image', /url\(/);
        }
        // Language labels must not decide whether a block gets the inline-code inset and fill.
        for (const block of await blocks.all()) {
          await expect(block).toHaveCSS('padding', '0px');
          await expect(block).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
          await expect(block).toHaveCSS('background-image', 'none');
        }
        await expect(readme.getByText('inline code', { exact: true })).toHaveCSS(
          'padding',
          '1px 4px',
        );
      }
      await readme.getByRole('button', { name: 'Raw' }).click();
      await expect(readme.locator('.cm-editor')).toBeVisible();
      await expect(readme.getByRole('heading', { name: 'Guide' })).toHaveCount(0);
      // ⌘F opens the editor's search bar, floating over the top of its text with the replacement
      // folded, which counts the matches, finds the next with Return and closes at Escape.
      await window.keyboard.press('Meta+f');
      const find = readme.getByRole('textbox', { name: 'Find' });
      await expect(find).toBeFocused();
      await expect(readme.locator('.cm-panels-top')).toHaveCSS('position', 'absolute');
      await expect(readme.getByRole('button', { name: 'Toggle Replace' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await window.keyboard.type('second line');
      const count = readme.locator('.cm-search').getByRole('status');
      await expect(count).toHaveText('3 found');
      await window.keyboard.press('Enter');
      await expect(count).toHaveText('1 of 3');
      await window.keyboard.press('Escape');
      await expect(find).toHaveCount(0);
      await readme.getByRole('button', { name: 'Rendered' }).click();
      // A link to a file opens it in a panel, where JSON shows as a tree.
      await readme.getByRole('link', { name: 'the settings' }).click();
      const settings = main.getByRole('region', { name: 'settings.json' });
      const settingsTree = settings.getByRole('tree');
      await expect(settingsTree).toContainText('"theme": "ink",');
      const left = settingsTree.getByRole('button', { name: /left/ });
      await expect(left).toContainText('1 entry');
      await left.click();
      // What a selection of the expanded tree copies parses, its numbers as the file writes them.
      const copied = await settingsTree.evaluate(
        (tree: {
          ownerDocument: {
            getSelection(): {
              selectAllChildren(node: unknown): void;
              toString(): string;
              removeAllRanges(): void;
            } | null;
          };
        }) => {
          const selection = tree.ownerDocument.getSelection();
          selection?.selectAllChildren(tree);
          const text = selection?.toString() ?? '';
          selection?.removeAllRanges();
          return text;
        },
      );
      expect(JSON.parse(copied) as unknown).toEqual(JSON.parse(settingsText));
      expect(copied).toContain('"id": 12345678901234567891,');
      // Each item of its array shows its index, which the style draws and the copy left out.
      const indices = settingsTree.locator('[data-index]');
      await expect(indices).toHaveCount(2);
      for (const index of await indices.all()) {
        expect((await index.boundingBox())?.width ?? 0).toBeGreaterThan(0);
      }
      // XML that does not parse opens raw; its rendered view says where it fails.
      await open('feed.xml');
      const feed = main.getByRole('region', { name: 'feed.xml' });
      await expect(feed.locator('.cm-editor')).toBeVisible();
      await expect(feed.getByRole('button', { name: 'Raw' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await feed.getByRole('button', { name: 'Rendered' }).click();
      await expect(feed).toContainText('This XML doesn’t parse at line 2, column');
      // SVG draws as an image.
      await open('mark.svg');
      await expect(
        main.getByRole('region', { name: 'mark.svg' }).getByRole('img', { name: 'mark.svg' }),
      ).toHaveAttribute('src', /^data:image\/svg\+xml/);
      await open('table.csv');
      await expect(
        main.getByRole('region', { name: 'table.csv' }).getByRole('columnheader').first(),
      ).toHaveCSS('background-image', /url\(/);
    } finally {
      await app.close();
    }
  } finally {
    data.remove();
    rmSync(folder, { recursive: true, force: true });
  }
});
