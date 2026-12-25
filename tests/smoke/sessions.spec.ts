import { mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { channels } from '../../src/app/shared/bridge';
import type { AutomationSnapshot, TargetSummary } from '../../src/sessions/shared/automation';
import {
  initialSessionState,
  type SessionState,
  type TimelineItem,
} from '../../src/sessions/shared/session-state';
import type { SessionSummary } from '../../src/sessions/shared/sessions';
import { answerQuestion, dataFolder, launch, pickFolder, withApp } from './app';

// A session that the main process lists and gives in place of the host's, so that no provider runs: a
// long timeline of messages and tool calls, each with text for VoiceOver alone.
const summary: SessionSummary = {
  id: 's1',
  provider: 'codex-cli',
  sessionId: 'p1',
  cwd: '/Users/me/web',
  title: 'Long session',
  status: 'idle',
  activeAt: 0,
};
const longPath = `/tmp/${'directory/'.repeat(28)}browser-profile`;
const state: SessionState = {
  ...initialSessionState(),
  title: 'Long session',
  timeline: [
    ...Array.from({ length: 40 }, (_, index): TimelineItem[] => [
      { type: 'message', id: `u${String(index)}`, role: 'user', text: `Step ${String(index)}` },
      {
        type: 'tool',
        id: `t${String(index)}`,
        kind: 'execute',
        title: `pnpm test ${String(index)}`,
        status: 'completed',
        output: 'ok',
        changes: [],
      },
    ]).flat(),
    {
      type: 'message',
      id: 'a',
      role: 'agent',
      text: `All 40 steps pass.\n\n- Temporary folder: \`${longPath}\` removed.\n\n\`\`\`text\n${longPath}\n\`\`\``,
    },
  ],
};

test('a long session scrolls within its page, and the window’s page itself never scrolls', async () => {
  await withApp(async (app) => {
    const window = await app.firstWindow();
    await window.getByRole('heading', { name: 'Sessions' }).waitFor();
    await app.evaluate(
      ({ ipcMain }, { answers }) => {
        for (const [channel, answer] of answers) {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, () => answer);
        }
      },
      {
        answers: [
          [channels.sessions.list, { sessions: [summary], archived: 0, shown: [] }],
          [channels.sessions.snapshot, { seq: 0, state }],
        ] as const,
      },
    );
    await window.reload();
    await window.getByRole('button', { name: /Long session/ }).click();
    const activity = window.getByRole('region', { name: 'Activity' });
    await expect(activity.getByText('Step 39', { exact: true })).toBeVisible();
    // The bubbles of the user's and the agent's messages are filled alike and carry grain in both
    // appearances, as the surrounding paper does, and the activity's scrollbar is a thumb in the menu
    // line's ink on no track, so that macOS lays no light strip over it when hovered or dragged.
    const bubbles = [
      activity.getByText('Step 39', { exact: true }).locator('..'),
      activity
        .getByText('All 40 steps pass.', { exact: true })
        .locator('xpath=ancestor::div[contains(@class, "rounded-lg")][1]'),
    ];
    await window.setViewportSize({ width: 780, height: 720 });
    const inlinePath = activity.locator('li code').filter({ hasText: longPath });
    expect(
      await inlinePath.evaluate((code) => {
        const bubble = code.closest('.paper-bubble')?.getBoundingClientRect();
        if (bubble === undefined) return false;
        const lines = Array.from(code.getClientRects());
        return (
          lines.length > 1 &&
          lines.every((line) => line.left >= bubble.left && line.right <= bubble.right)
        );
      }),
    ).toBe(true);
    expect(
      await activity
        .locator('pre')
        .filter({ hasText: longPath })
        .evaluate(
          (pre) => pre.scrollWidth > pre.clientWidth && getComputedStyle(pre).overflowX === 'auto',
        ),
    ).toBe(true);
    for (const appearance of ['light', 'dark'] as const) {
      await window.emulateMedia({ colorScheme: appearance });
      for (const bubble of bubbles) {
        await expect(bubble).toHaveCSS(
          'background-color',
          appearance === 'light' ? 'rgb(221, 219, 211)' : 'rgb(40, 39, 38)',
        );
        await expect(bubble).toHaveCSS('background-image', /url\(/);
      }
      await expect(activity).toHaveCSS(
        'scrollbar-color',
        appearance === 'light'
          ? 'rgba(16, 15, 15, 0.32) rgba(0, 0, 0, 0)'
          : 'rgba(206, 205, 195, 0.28) rgba(0, 0, 0, 0)',
      );
    }
    // How much taller than the window its page is, and how far the page has scrolled.
    const page = () =>
      window.evaluate(() => {
        const root = (
          globalThis as unknown as {
            document: {
              documentElement: { scrollHeight: number; clientHeight: number; scrollTop: number };
            };
          }
        ).document.documentElement;
        return { overflow: root.scrollHeight - root.clientHeight, scrolled: root.scrollTop };
      });
    expect((await page()).overflow).toBe(0);
    // The wheel scrolls the timeline to its start and past it, then to its end and past it.
    const box = await activity.boundingBox();
    if (box === null) throw new Error('The activity is not shown.');
    await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await window.mouse.wheel(0, -20_000);
    await window.mouse.wheel(0, 20_000);
    await expect.poll(async () => (await page()).scrolled).toBe(0);
    await expect(window.getByRole('textbox', { name: 'Message' })).toBeInViewport();
  });
});

// Only the conversation is synthetic. Link handling, including the editor's permissions, is real.
async function showReply(app: ElectronApplication, text: string, cwd = summary.cwd) {
  const window = await app.firstWindow();
  await window.getByRole('heading', { name: 'Sessions' }).waitFor();
  const message: TimelineItem = { type: 'message', id: 'reply', role: 'agent', text };
  await app.evaluate(
    ({ ipcMain }, answers) => {
      for (const [channel, answer] of answers) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => answer);
      }
    },
    [
      [channels.sessions.list, { sessions: [{ ...summary, cwd }], archived: 0, shown: [] }],
      [
        channels.sessions.snapshot,
        { seq: 0, state: { ...initialSessionState(), timeline: [message] } },
      ],
    ] as const,
  );
  await window.reload();
  await window.getByRole('button', { name: /Long session/ }).click();
  return window;
}

// Simulate open tabs and a grant without launching a browser or provider.
async function sessionWithTabs(app: ElectronApplication) {
  await app.firstWindow();
  const tab: TargetSummary = {
    ref: { kind: 'browser-tab', id: 'tab', generation: 1 },
    owner: summary.id,
    name: 'Documentation',
    address: 'https://example.com/docs',
    sharing: 'app',
    browser: 'embedded',
  };
  const snapshot: AutomationSnapshot = {
    sessionId: summary.id,
    policy: { mode: 'auto', sandbox: 'workspace-write' },
    policyEpoch: 1,
    phase: 'idle',
    resources: [
      tab,
      ...Array.from({ length: 7 }, (_, i) => ({
        ...tab,
        ref: { ...tab.ref, id: String(i) },
        name: `Page ${String(i)}`,
      })),
    ],
    grants: [
      {
        id: 'grant',
        target: tab,
        summaryAt: 0,
        operationKind: 'browser-tab',
        scope: 'session',
        issuedAt: 0,
      },
    ],
    operations: [],
    pendingApprovals: [],
    foregroundOwner: null,
    availability: { tools: 'ready', images: 'supported' },
    endedGrants: [],
    recentCalls: [],
    presentationNotices: [],
  };
  await app.evaluate(
    ({ ipcMain }, { channels, data }) => {
      const snapshot = JSON.parse(data) as AutomationSnapshot;
      for (const channel of [channels.snapshot, channels.subscribe, channels.unsubscribe]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () =>
          channel === channels.snapshot
            ? { epoch: 'fixture', sequence: 0, sessionId: snapshot.sessionId, value: snapshot }
            : undefined,
        );
      }
    },
    { channels: channels.automation, data: JSON.stringify(snapshot) },
  );
  const window = await showReply(app, 'Last line.');
  const panel = window.locator('[data-panel]');
  const activity = panel.getByRole('region', { name: 'Activity' });
  const input = panel.getByRole('textbox', { name: 'Message' });
  const close = panel.getByRole('button', { name: /^Close: Documentation/ });
  await expect(close).toBeVisible();
  // Give the real pane the space of a short, narrow split without dragging a divider.
  const resize = (height: number) =>
    panel.evaluate((pane, height) => {
      pane.style.width = '240px';
      pane.style.height = `${String(height)}px`;
    }, height);
  return { window, panel, activity, input, close, resize };
}

test('a short session keeps browser rows and a multiline draft inside its panel', async () => {
  await withApp(async (app) => {
    const { panel, activity, input, close, resize } = await sessionWithTabs(app);
    const draft = 'A long draft\n'.repeat(15).trim();
    await input.fill(draft);
    await resize(220);
    const settings = panel.getByRole('button', { name: /^Session settings/ });
    await expect(settings).toBeVisible();
    const box = (element: typeof input) =>
      element.evaluate((node) => {
        const { top, bottom, height } = node.getBoundingClientRect();
        return { top, bottom, height };
      });
    await expect(activity.getByText('Last line.')).toBeInViewport({ ratio: 1 });
    expect((await box(activity)).height).toBeGreaterThan(40);
    expect((await box(activity)).bottom).toBeLessThanOrEqual((await box(close)).top);
    expect((await box(close)).bottom).toBeLessThanOrEqual((await box(input)).top);
    expect((await box(input)).height).toBeGreaterThan(20);
    expect((await box(input)).bottom).toBeLessThanOrEqual((await box(settings)).top);
    expect((await box(settings)).bottom).toBeLessThanOrEqual((await box(panel)).bottom);
    // The active field and the end of the draft stay visible without another focus or keypress.
    await resize(120);
    await expect(input).toBeFocused();
    await expect(input).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        input.evaluate((field) => field.scrollHeight - field.clientHeight - field.scrollTop),
      )
      .toBeLessThan(1);
    await resize(220);
    const last = panel.getByRole('button', { name: /^Close: Page 6/ });
    await last.focus();
    await expect(last).toBeInViewport({ ratio: 1 });
    await resize(120);
    await settings.focus();
    await expect(settings).toBeInViewport({ ratio: 1 });
    await input.focus();
    await expect(input).toBeInViewport({ ratio: 1 });
    await resize(540);
    await expect(input).toHaveValue(draft);
    expect((await box(input)).height).toBeGreaterThan(140);
    await input.fill('');
    expect((await box(input)).height).toBeLessThan(25);
  }, '--lang=en-US');
});

test('a short session shows tab errors and keeps the draft visible after an image paste', async () => {
  await withApp(async (app) => {
    const { window, panel, input, close, resize } = await sessionWithTabs(app);
    // A refused Close has to be visible even when the list overflows.
    await app.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({ status: 'refused', code: 'busy', dispatched: false }));
    }, channels.browser.command);
    await resize(220);
    await close.click();
    await expect(panel.getByText('It couldn’t be closed.')).toBeInViewport({ ratio: 1 });

    // A paste can move a focused, single-line draft without resizing the field.
    await input.fill('Check these images');
    await window.evaluate(`(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 240;
      canvas.height = 90;
      const image = await new Promise(resolve => canvas.toBlob(resolve));
      const clipboardData = new DataTransfer();
      for (let i = 0; i < 10; i++) {
        clipboardData.items.add(new File([image], i + '.png', { type: 'image/png' }));
      }
      document.activeElement.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
      );
    })()`);
    const images = panel.getByRole('list', { name: 'Images to send' });
    await expect(images.getByRole('listitem')).toHaveCount(10);
    await expect(input).toBeInViewport({ ratio: 1 });
    await resize(320);
    await expect(images).toBeInViewport({ ratio: 1 });
    await expect(input).toBeInViewport({ ratio: 1 });
    expect(await images.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
    await images.getByRole('button', { name: 'Remove Image 10' }).click();
    await expect(images.getByRole('listitem')).toHaveCount(9);
  }, '--lang=en-US');
});

test('compaction stays in view below a long task list in a small window', async () => {
  await withApp(async (app) => {
    const window = await showReply(app, 'Checking the project');
    await app.evaluate(({ BrowserWindow }, channel) => {
      const [main] = BrowserWindow.getAllWindows();
      if (!main) throw new Error('No main window');
      main.setSize(780, 510);
      const tasks = Array.from({ length: 18 }, (_, index) => ({
        text: 'Check file ' + String(index + 1),
        status: 'pending',
      }));
      const events = [
        { type: 'turn-started' },
        { type: 'tasks', tasks },
        { type: 'compaction', id: 'compact', status: 'running' },
      ];
      events.forEach((event, index) => {
        main.webContents.send(channel, { id: 's1', seq: index + 1, event });
      });
    }, channels.sessions.event);
    const progress = window.getByText('Compacting context', { exact: true });
    await expect(progress).toBeInViewport({ ratio: 1 });
    await expect(window.getByText('Check file 18')).toBeInViewport();
    await expect(window.getByText('Working', { exact: true })).toHaveCount(0);
    await app.evaluate(({ BrowserWindow }, channel) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send(channel, {
        id: 's1',
        seq: 4,
        event: { type: 'compaction', id: 'compact' },
      });
    }, channels.sessions.event);
    await expect(progress).toHaveCount(0);
    await expect(window.getByText('Working', { exact: true })).toBeInViewport();
    await expect(window.getByText('Context compacted', { exact: true })).toHaveCount(1);
  }, '--lang=en-US');
});

test('a session hands web links to the browser without navigating the app', async () => {
  const web = 'https://example.com/docs?q=hello#intro';
  const local = 'http://localhost:3000/start';
  const image = 'https://example.com/photo.png';
  await withApp(async (app) => {
    const window = await showReply(app, `[Site](${web}) and ${local} and ![Photo](${image})`);
    // Never launch a real browser or touch the user's clipboard. Fail the last handoff.
    const opened = await app.evaluateHandle(({ shell, clipboard }, unavailable) => {
      const urls: string[] = [];
      shell.openExternal = (url) => {
        urls.push(url);
        return url === unavailable ? Promise.reject(new Error('No browser')) : Promise.resolve();
      };
      clipboard.writeText = (text) => {
        urls.push(`copied ${text}`);
        return Promise.resolve();
      };
      return urls;
    }, image);
    const activity = window.getByRole('region', { name: 'Activity' });
    await activity.getByRole('link', { name: 'Site' }).click();
    await expect.poll(() => opened.jsonValue()).toEqual([web]);
    await activity.getByRole('link', { name: local }).press('Enter');
    await expect.poll(() => opened.jsonValue()).toEqual([web, local]);
    await activity.getByRole('link', { name: 'Photo' }).click();
    await expect.poll(() => opened.jsonValue()).toEqual([web, local, image]);
    await expect(window.getByRole('alertdialog')).toContainText('default browser');
    await expect(window.getByRole('alertdialog')).toContainText(image);
    await answerQuestion(window, 'Copy Link');
    await expect.poll(() => opened.jsonValue()).toEqual([web, local, image, `copied ${image}`]);
    await expect(activity).toBeVisible();
    expect(app.windows()).toHaveLength(1);
  }, '--lang=en-US');
});

test('a session opens file links from its folder and reuses the editor with its edits', async () => {
  await withApp(async (app) => {
    const data = await app.evaluate(({ app }) => app.getPath('userData'));
    const workspace = join(realpathSync(data), 'project');
    const folder = join(workspace, 'src');
    mkdirSync(folder, { recursive: true });
    const path = join(folder, '示例 file.ts');
    writeFileSync(path, 'const original = 1;');
    writeFileSync(join(data, 'outside.md'), '# Notes');
    const window = await showReply(
      app,
      [
        '[Relative](./示例%20file.ts?raw=1#L1)',
        `[Absolute](${encodeURI(path)})`,
        `[Local URL](${pathToFileURL(path).href})`,
        '[Outside](../../outside.md)',
        '[Missing](../missing.md)',
      ].join(' '),
      folder,
    );
    await pickFolder(app, workspace);
    await window.getByRole('button', { name: 'Add workspace' }).click();
    await answerQuestion(window, 'Trust');
    const activity = window.getByRole('region', { name: 'Activity' });
    const link = (name: string) => activity.getByRole('link', { name });
    await link('Relative').click();
    const panel = window.getByRole('region', { name: '示例 file.ts' });
    const editor = panel.getByRole('textbox', { name: '示例 file.ts' });
    await expect(editor).toContainText('const original = 1;');
    await editor.click();
    await window.keyboard.type('edit');
    await expect(panel.getByText('Unsaved changes')).toBeVisible();
    await link('Absolute').click();
    await expect(panel).toHaveAttribute('aria-current', 'true');
    await link('Local URL').press('Enter');
    await expect(panel).toHaveAttribute('aria-current', 'true');
    await expect(editor).toContainText('edit');
    await editor.focus();
    await window.keyboard.press('Meta+s');
    await expect(panel.getByText('Unsaved changes')).toHaveCount(0);
    await link('Outside').click();
    const question = window.getByRole('alertdialog');
    await expect(question).toContainText(join(data, 'outside.md'));
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(window.getByRole('region', { name: 'outside.md' })).toHaveCount(0);
    await link('Missing').click();
    await expect(window.getByText('missing.md no longer exists.')).toBeVisible();
    await expect(activity).toBeVisible();
  }, '--lang=en-US');
});

test('HTML links focus the right preview and an outside snapshot cannot fetch an image', async () => {
  await withApp(async (app) => {
    const data = realpathSync(await app.evaluate(({ app }) => app.getPath('userData')));
    const workspace = join(data, 'site');
    mkdirSync(workspace);
    writeFileSync(join(workspace, 'one.html'), '<h1>First</h1>');
    writeFileSync(join(data, 'two.htm'), '<h1>Second</h1><img src="site/dot.png">');
    writeFileSync(join(workspace, 'dot.png'), 'placeholder');
    const window = await showReply(app, '[One](one.html) [Two](../two.htm)', workspace);
    await pickFolder(app, workspace);
    await window.getByRole('button', { name: 'Add workspace' }).click();
    await answerQuestion(window, 'Trust');
    const activity = window.getByRole('region', { name: 'Activity' });
    await activity.getByRole('link', { name: 'One' }).click();
    const first = window.getByRole('region', { name: 'one.html' });
    await expect(first.getByRole('button', { name: 'Raw' })).toBeVisible();
    await activity.getByRole('link', { name: 'Two' }).click();
    await answerQuestion(window, 'Preview Once');
    const second = window.getByRole('region', { name: 'two.htm' });
    await expect(second.getByRole('button', { name: 'Raw' })).toHaveCount(0);
    const frame = second.frameLocator('iframe');
    await expect(frame.locator('img')).not.toHaveAttribute('src', /.+/);
    await first.locator('iframe').locator('..').hover({ timeout: 3000 });
    await first.frameLocator('iframe').getByText('First').click();
    await expect(first).toHaveAttribute('aria-current', 'true');
    await second.locator('iframe').locator('..').hover({ timeout: 3000 });
    await frame.getByText('Second').click();
    await expect(second).toHaveAttribute('aria-current', 'true');
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      for (const type of ['keyDown', 'keyUp'] as const)
        contents?.sendInputEvent({ type, keyCode: 'W', modifiers: ['meta'] });
    });
    await expect(second).toHaveCount(0);
    await expect(first).toBeVisible();
  }, '--lang=en-US');
});

test('a linked screenshot can be previewed once and enlarged without granting outside access', async () => {
  await withApp(async (app) => {
    const data = realpathSync(await app.evaluate(({ app }) => app.getPath('userData')));
    const workspace = join(data, 'project');
    mkdirSync(workspace);
    const png = join(data, 'screen shot.png');
    const window = await showReply(
      app,
      `![Screenshot](${pathToFileURL(png).pathname}) [Notes](../notes.md) [Local](local.png)`,
      workspace,
    );
    // Use an image larger than a split panel to check scaling in the built window.
    const screenshot = await window.screenshot({ scale: 'css' });
    writeFileSync(png, screenshot);
    writeFileSync(join(workspace, 'local.png'), screenshot);
    writeFileSync(join(data, 'notes.md'), '# Outside notes\n\n![Another image](screen%20shot.png)');
    await pickFolder(app, workspace);
    await window.getByRole('button', { name: 'Add workspace' }).click();
    await answerQuestion(window, 'Trust');
    const link = (name: string) =>
      window.getByRole('region', { name: 'Activity' }).getByRole('link', { name });
    const preview = window.getByRole('region', { name: 'screen shot.png' });
    const question = window.getByRole('alertdialog');
    await link('Screenshot').click();
    await expect(question).toContainText(png);
    await expect(preview).toHaveCount(0);
    await answerQuestion(window, 'Preview Once');
    const image = preview.getByRole('button', { name: 'screen shot.png' });
    await expect(image).toBeVisible();
    const drawn = await image.locator('img').evaluate((img: HTMLImageElement) => ({
      width: img.clientWidth,
      height: img.clientHeight,
      original: img.naturalWidth,
      ratio: img.naturalWidth / img.naturalHeight,
    }));
    expect(drawn.width).toBeGreaterThan(0);
    expect(drawn.width).toBeLessThan(drawn.original);
    expect(Math.abs(drawn.height - drawn.width / drawn.ratio)).toBeLessThan(2);
    await image.dblclick();
    const enlarged = window.getByRole('dialog', { name: 'screen shot.png' });
    await expect(enlarged).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(enlarged).toHaveCount(0);
    await image.press('Enter');
    await expect(enlarged).toBeVisible();
    const copied = await app.evaluateHandle(({ clipboard }) => {
      const writes: number[] = [];
      clipboard.write = (items) => {
        writes.push(items.length);
        return Promise.resolve();
      };
      return writes;
    });
    await enlarged.getByRole('img').click({ button: 'right' });
    const copyImage = enlarged.getByRole('menuitem', { name: 'Copy Image' });
    await expect(copyImage).toBeFocused();
    await copyImage.click();
    await expect.poll(() => copied.jsonValue()).toEqual([1]);
    await expect(enlarged).toBeVisible();
    await enlarged.getByRole('img').dblclick();
    await expect(enlarged).toHaveCount(0);
    await link('Screenshot').click();
    await expect(preview).toHaveAttribute('aria-current', 'true');
    await expect(question).toHaveCount(0);
    await preview.getByRole('button', { name: 'Close panel' }).click();
    await link('Screenshot').click();
    await expect(question).toContainText(png);
    await answerQuestion(window, 'Cancel');
    await expect(preview).toHaveCount(0);
    await link('Notes').click();
    await answerQuestion(window, 'Preview Once');
    const notes = window.getByRole('region', { name: 'notes.md' });
    await expect(notes.getByRole('heading', { name: 'Outside notes' })).toBeVisible();
    await expect(notes.getByRole('textbox')).toHaveCount(0);
    await expect(notes.locator('img')).toHaveCount(0);
    await expect(question).toHaveCount(0);
    await notes.getByRole('link', { name: 'Another image' }).click();
    await expect(question).toContainText(png);
    await answerQuestion(window, 'Cancel');
    await notes.getByRole('button', { name: 'Close panel' }).click();
    await link('Local').click();
    const local = window.getByRole('button', { name: 'local.png' });
    await expect(local).toBeVisible();
    await expect(question).toHaveCount(0);
    await local.click({ button: 'right' });
    await expect(window.getByRole('menuitem', { name: 'Copy Image' })).toBeVisible();
    await window.keyboard.press('Escape');
    const file = join(workspace, 'local.png');
    renameSync(file, file + '.bak');
    const gone = window.getByText('local.png no longer exists.');
    await expect(gone).toBeVisible();
    // Following the link while the image is gone asks nothing and reuses the panel, which shows
    // the image again once it returns.
    await link('Local').click();
    await expect(gone).toHaveCount(1);
    await expect(window.getByRole('region', { name: 'local.png' })).toHaveCount(1);
    await expect(question).toHaveCount(0);
    renameSync(file + '.bak', file);
    await expect(local).toBeVisible();
  }, '--lang=en-US');
});

test('a linked image can retry a blocked file panel with one confirmation', async () => {
  await withApp(async (app) => {
    const data = realpathSync(await app.evaluate(({ app }) => app.getPath('userData')));
    const project = join(data, 'project');
    mkdirSync(project);
    writeFileSync(join(data, 'NOTES'), '[INFO] Ready');
    writeFileSync(join(data, 'thumb.png'), 'not an image');
    symlinkSync(join(data, 'NOTES'), join(project, 'alias.txt'));
    const window = await showReply(app, '[![Thumb](../thumb.png)](alias.txt)', project);
    await pickFolder(app, project);
    await window.getByRole('button', { name: 'Add workspace' }).click();
    await answerQuestion(window, 'Trust');
    const workspace = window.getByRole('treeitem', { name: 'project', exact: true });
    await workspace.press('ArrowRight');
    await workspace.getByRole('treeitem', { name: 'alias.txt' }).press('Enter');
    const panel = window.getByRole('region', { name: 'alias.txt' });
    await expect(panel).toContainText('outside the editor’s permissions');
    const link = window.getByRole('link', { name: 'Thumb' });
    await link.click();
    await expect(window.getByRole('alertdialog')).toContainText(join(data, 'NOTES'));
    await window.keyboard.press('Escape');
    await expect(window.getByRole('alertdialog')).toHaveCount(0);
    await expect(panel).toContainText('outside the editor’s permissions');
    await link.press('Enter');
    await answerQuestion(window, 'Preview Once');
    await expect(panel).toContainText('[INFO] Ready');
    await expect(panel.getByRole('textbox')).toHaveCount(0);
    await expect(window.getByRole('alertdialog')).toHaveCount(0);
  }, '--lang=en-US');
});

test('a session waiting on the user shows beside the window buttons, and its approval is answered in place', async () => {
  const waiting: SessionSummary = {
    ...summary,
    title: 'Waiting session',
    status: 'waiting',
    waitingSince: 1,
  };
  const asking: SessionState = {
    ...initialSessionState(),
    title: 'Waiting session',
    turnRunning: true,
    timeline: [
      {
        type: 'approval',
        request: {
          id: 'r1',
          action: 'command',
          command: 'pnpm test',
          canAllowForSession: true,
          denyByDefault: false,
          requestedAt: 1,
        },
      },
    ],
  };
  await withApp(async (app) => {
    const window = await app.firstWindow();
    await window.getByRole('heading', { name: 'Sessions' }).waitFor();
    await app.evaluate(
      ({ ipcMain }, { answers, answerChannel }) => {
        for (const [channel, answer] of answers) {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, () => answer);
        }
        // The answers the window sends, which the test reads back.
        const sent: unknown[][] = [];
        (globalThis as unknown as { sent: unknown[][] }).sent = sent;
        ipcMain.removeHandler(answerChannel);
        ipcMain.handle(answerChannel, (_event, ...values: unknown[]) => {
          sent.push(values);
        });
      },
      {
        answers: [
          [channels.sessions.list, { sessions: [waiting], archived: 0, shown: [] }],
          [channels.sessions.snapshot, { seq: 0, state: asking }],
        ] as const,
        answerChannel: channels.approvals.answerApproval,
      },
    );
    await window.reload();
    await expect(
      window.getByRole('button', {
        name: 'Sessions waiting on you: 1. Show the one waiting longest (⇧⌘A).',
      }),
    ).toBeVisible();
    // ⇧⌘A shows the waiting session with the focus on its approval, which Return allows once.
    await window.keyboard.press('Shift+Meta+a');
    const approval = window
      .getByRole('main')
      .getByRole('region', { name: 'Waiting session' })
      .getByRole('region', { name: 'Run this command?' });
    await expect(approval.getByText('pnpm test')).toBeVisible();
    await expect(approval).toBeFocused();
    await window.keyboard.press('Enter');
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { sent: unknown[][] }).sent))
      .toEqual([['s1', 'r1', { decision: 'allow-once' }]]);
  });
});

test('a session the app started in an earlier run is listed, shows the settings it last had, and resumes with the next message', async () => {
  const data = dataFolder();
  // The app's own record of the session, as an earlier run left it.
  writeFileSync(
    join(data.path, 'sessions.json'),
    JSON.stringify({
      sessions: [
        {
          id: 'kept',
          provider: 'claude-code',
          sessionId: 'p9',
          cwd: '/Users/me/web',
          title: 'Earlier session',
          activeAt: 1,
          mode: 'yolo',
          gateway: null,
          model: null,
          effort: null,
          sandbox: 'read-only',
        },
      ],
    }),
  );
  const app = await launch(data.path);
  try {
    const window = await app.firstWindow();
    const row = window.getByRole('button', { name: /Earlier session/ });
    await expect(row).toBeVisible();
    // The main process's resume, which the test records and holds back, so that no provider runs.
    await app.evaluate(({ ipcMain }, channel) => {
      const resumed: unknown[][] = [];
      (globalThis as unknown as { resumed: unknown[][] }).resumed = resumed;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, ...values: unknown[]) => {
        resumed.push(values);
        return new Promise(() => undefined);
      });
    }, channels.sessions.resume);
    await row.click();
    const page = window.getByRole('main');
    // Showing it starts nothing; its settings are those it last had, yolo too.
    await expect(page.getByRole('combobox', { name: 'Permission mode' }).first()).toHaveValue(
      'yolo',
    );
    await expect(page.getByRole('combobox', { name: 'Sandbox' }).first()).toHaveValue('read-only');
    const composer = page.getByRole('textbox', { name: 'Message' });
    await composer.fill('Continue');
    await composer.press('Enter');
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { resumed: unknown[][] }).resumed))
      .toEqual([
        [
          'kept',
          {
            mode: 'yolo',
            gateway: null,
            model: null,
            effort: null,
            sandbox: 'read-only',
            message: 'Continue',
            images: [],
          },
        ],
      ]);
    await expect(page.getByText('Continue')).toBeVisible();
  } finally {
    await app.close();
    data.remove();
  }
});

test('a session has its history read ahead as the pointer rests on its row, and drags from the Sessions list into the panel area, into several panels too', async () => {
  const data = dataFolder();
  const record = (id: string, title: string, activeAt: number) => ({
    id,
    provider: 'claude-code',
    sessionId: `p-${id}`,
    cwd: '/Users/me/web',
    title,
    activeAt,
    mode: 'auto',
    gateway: null,
    model: null,
    effort: null,
    sandbox: 'workspace-write',
  });
  writeFileSync(
    join(data.path, 'sessions.json'),
    JSON.stringify({
      sessions: [record('first', 'Fix the build', 2), record('second', 'Write the docs', 1)],
    }),
  );
  const app = await launch(data.path);
  try {
    const window = await app.firstWindow();
    const list = window.getByRole('list', { name: 'Sessions' });
    const row = (name: RegExp) => list.getByRole('button', { name });
    await expect(row(/Fix the build/)).toBeVisible();
    // The main process's read ahead, which the test records instead, so that no provider runs.
    await app.evaluate(({ ipcMain }, channel) => {
      const read: unknown[] = [];
      (globalThis as unknown as { read: unknown[] }).read = read;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, id: unknown) => {
        read.push(id);
      });
    }, channels.sessions.preload);
    await row(/Fix the build/).hover();
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { read: unknown[] }).read))
      .toEqual(['first']);

    // Dropped on the empty main area, a session fills it; near its panel's right edge, another
    // splits it. No drag of the system's starts, so that no copy badge shows (L-0003).
    const drags = () => window.evaluate(() => (globalThis as unknown as { drags: number }).drags);
    await window.evaluate(() => {
      const page = globalThis as unknown as {
        drags: number;
        document: {
          addEventListener: (type: string, listener: () => void, capture: boolean) => void;
        };
      };
      page.drags = 0;
      page.document.addEventListener('dragstart', () => (page.drags += 1), true);
    });
    const main = window.getByRole('main');
    await row(/Fix the build/).dragTo(main);
    const first = main.getByRole('region', { name: 'Fix the build' });
    await expect(first).toBeVisible();
    const firstBox = await first.boundingBox();
    if (firstBox === null) throw new Error('The panel is not shown.');
    await row(/Write the docs/).dragTo(first, {
      targetPosition: { x: firstBox.width - 10, y: firstBox.height / 2 },
    });
    const second = main.getByRole('region', { name: 'Write the docs' });
    await expect(second).toHaveAttribute('aria-current', 'true');
    await expect
      .poll(async () => {
        const [left, right] = [await first.boundingBox(), await second.boundingBox()];
        return left !== null && right !== null && left.x < right.x;
      })
      .toBe(true);
    // A session that shows already opens in another panel too, as a file does.
    const secondBox = await second.boundingBox();
    if (secondBox === null) throw new Error('The panel is not shown.');
    await row(/Fix the build/).dragTo(second, {
      targetPosition: { x: secondBox.width - 10, y: secondBox.height / 2 },
    });
    await expect(main.getByRole('region', { name: 'Fix the build' })).toHaveCount(2);
    await expect(main.getByRole('region', { name: 'Fix the build' }).last()).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(await drags()).toBe(0);
  } finally {
    await app.close();
    data.remove();
  }
});

test('the session disclosure sits on the left and keeps top-level titles aligned', async () => {
  await withApp(async (app) => {
    const window = await app.firstWindow();
    await window.getByRole('heading', { name: 'Sessions' }).waitFor();
    const sessions = [
      summary,
      { ...summary, id: 's2', sessionId: 'p2', title: 'Child', parent: summary.id },
      { ...summary, id: 's3', sessionId: 'p3', title: 'Other' },
    ];
    await app.evaluate(
      ({ ipcMain }, { channel, sessions }) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => ({ sessions, archived: 0, shown: [] }));
      },
      { channel: channels.sessions.list, sessions },
    );
    await window.reload();
    const list = window.getByRole('list', { name: 'Sessions' });
    const toggle = list.getByRole('button', { name: 'Collapse child sessions of Long session' });
    const left = (title: string) =>
      list.getByText(title, { exact: true }).evaluate((node) => node.getBoundingClientRect().left);
    const parent = await left('Long session');
    expect(await toggle.evaluate((node) => node.getBoundingClientRect().right)).toBeLessThan(
      parent,
    );
    expect(await left('Other')).toBe(parent);
    expect(await left('Child')).toBeGreaterThan(parent);
    await toggle.press('Space');
    await expect(list.getByText('Child')).toHaveCount(0);
    expect(await left('Other')).toBe(parent);
    await window.keyboard.press('Enter');
    await expect(list.getByText('Child')).toBeVisible();
    await expect(window.locator('[data-panel]')).toHaveCount(0);
  }, '--lang=en-US');
});

test('the Sessions list searches by title and by conversation, from a field in the filter’s place', async () => {
  const data = dataFolder();
  const record = (id: string, title: string, activeAt: number) => ({
    id,
    provider: 'claude-code',
    sessionId: `p-${id}`,
    cwd: '/Users/me/web',
    title,
    activeAt,
    mode: 'auto',
    gateway: null,
    model: null,
    effort: null,
    sandbox: 'workspace-write',
  });
  writeFileSync(
    join(data.path, 'sessions.json'),
    JSON.stringify({
      sessions: [record('first', 'Fix the build', 2), record('second', 'Write the docs', 1)],
    }),
  );
  // The text the app keeps of each session's messages, which a search by conversation reads; with
  // every session read, a search that finds nothing can say so.
  mkdirSync(join(data.path, 'session-texts'));
  writeFileSync(
    join(data.path, 'session-texts', 'first.txt'),
    'Fix the build.\n\nThe build passes again.',
  );
  writeFileSync(
    join(data.path, 'session-texts', 'second.txt'),
    'Why does the parser fail?\n\nThe flaky parser test now retries.',
  );
  const app = await launch(data.path);
  try {
    const window = await app.firstWindow();
    const list = window.getByRole('list', { name: 'Sessions' });
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await window.getByRole('button', { name: 'Search sessions' }).click();
    const field = window.getByRole('searchbox', { name: 'Search sessions' });
    await expect(field).toBeFocused();
    // By conversation: only the second session's messages speak of the parser.
    await field.fill('PARSER retries');
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('button', { name: /Write the docs/ })).toBeVisible();
    // By title.
    await field.fill('build');
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('button', { name: /Fix the build/ })).toBeVisible();
    await field.fill('nothing like it');
    await expect(window.getByText('No sessions match')).toBeVisible();
    // Escape closes the field, and the list is whole again.
    await field.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(list.getByRole('listitem')).toHaveCount(2);
  } finally {
    await app.close();
    data.remove();
  }
});

test('the Sessions list renders only the rows in view, and the archived sessions load only as their list opens', async () => {
  const data = dataFolder();
  // The app's records of an earlier run: the 1,000 sessions the Sessions list keeps, the first the
  // most recently active, and three archived ones.
  const record = (id: string, title: string, activeAt: number, archived = false) => ({
    id,
    provider: 'claude-code',
    sessionId: `p-${id}`,
    cwd: '/Users/me/web',
    title,
    activeAt,
    ...(archived ? { archived: true } : {}),
    mode: 'auto',
    gateway: null,
    model: null,
    effort: null,
    sandbox: 'workspace-write',
  });
  writeFileSync(
    join(data.path, 'sessions.json'),
    JSON.stringify({
      sessions: [
        ...Array.from({ length: 1_000 }, (_, index) =>
          record(`s${String(index)}`, `Session ${String(index)}`, 10_000 - index),
        ),
        ...Array.from({ length: 3 }, (_, index) =>
          record(`a${String(index)}`, `Archived ${String(index)}`, 100 - index, true),
        ),
      ],
    }),
  );
  const app = await launch(data.path);
  try {
    const window = await app.firstWindow();
    const list = window.getByRole('list', { name: 'Sessions' });
    const rows = list.getByRole('listitem');
    await expect(list.getByRole('button', { name: /Session 0 / })).toBeInViewport();
    expect((await list.getByRole('button', { name: /Session 0 / }).boundingBox())?.height).toBe(28);
    // Of the thousand, only the rows in view and a few below them are rendered.
    expect(await rows.count()).toBeLessThan(60);
    // Scrolled to its end with the wheel, the list shows its last session, still rendering only a few
    // rows.
    const box = await list.boundingBox();
    if (box === null) throw new Error('The list is not shown.');
    await window.mouse.move(box.x + box.width / 2, box.y + 14);
    await window.mouse.wheel(0, 40_000);
    await expect(list.getByRole('button', { name: /Session 999 / })).toBeInViewport();
    expect(await rows.count()).toBeLessThan(60);
    const overflow = await window.evaluate(() => {
      const root = (
        globalThis as unknown as {
          document: { documentElement: { scrollHeight: number; clientHeight: number } };
        }
      ).document.documentElement;
      return root.scrollHeight - root.clientHeight;
    });
    expect(overflow).toBe(0);
    // The archived sessions are not in the window until their panel opens.
    await expect(window.getByText('Archived 0')).toHaveCount(0);
    await window.getByRole('button', { name: 'Archived sessions' }).click();
    const main = window.getByRole('main');
    const panel = main.getByRole('region', { name: 'Archived sessions' });
    await expect(panel.getByText('3 sessions')).toBeVisible();
    const archived = panel.getByRole('list', { name: 'Archived sessions' });
    await expect(archived.getByRole('button', { name: /Archived 0 / })).toBeInViewport();
    await expect(archived.getByRole('listitem')).toHaveCount(3);
    // Its search finds them by title.
    await panel.getByRole('searchbox', { name: 'Search archived sessions' }).fill('archived 2');
    await expect(archived.getByRole('listitem')).toHaveCount(1);
    // One shown from there opens in a panel titled by it, beside the archived sessions' own.
    await archived.getByRole('button', { name: /Archived 2 / }).click();
    await expect(main.getByRole('region', { name: 'Archived 2' })).toBeVisible();
    await expect(panel).toBeVisible();
  } finally {
    await app.close();
    data.remove();
  }
});

test('a session’s menu and the question before removing it are drawn in the window, in the app’s own look', async () => {
  const data = dataFolder();
  const record = (id: string, title: string, activeAt: number) => ({
    id,
    provider: 'claude-code',
    sessionId: `p-${id}`,
    cwd: '/Users/me/web',
    title,
    activeAt,
    mode: 'auto',
    gateway: null,
    model: null,
    effort: null,
    sandbox: 'workspace-write',
  });
  writeFileSync(
    join(data.path, 'sessions.json'),
    JSON.stringify({
      sessions: [record('kept', 'Earlier session', 2), record('other', 'Other session', 1)],
    }),
  );
  const app = await launch(data.path);
  try {
    const window = await app.firstWindow();
    const row = window.getByRole('button', { name: /Earlier session/ });
    // A secondary click opens the menu at the pointer, a sheet of the window's paper, with the focus
    // on its first item. As a person clicks, the menu shows while the button is still down, and stays
    // as it comes up; Escape closes it without a choice.
    const rowBox = await row.boundingBox();
    if (rowBox === null) throw new Error('The session is not listed.');
    await window.mouse.move(rowBox.x + 30, rowBox.y + 10);
    await window.mouse.down({ button: 'right' });
    const menu = window.getByRole('menu');
    await expect(menu).toBeVisible();
    await window.mouse.up({ button: 'right' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Archive', 'Remove from List']);
    await expect(menu).toHaveClass(/\bpaper\b/);
    await expect(menu.getByRole('menuitem', { name: 'Archive' })).toBeFocused();
    // At the pointer, which lies on whole pixels.
    const menuBox = await menu.boundingBox();
    expect(menuBox?.x).toBeCloseTo(rowBox.x + 30, 0);
    expect(menuBox?.y).toBeCloseTo(rowBox.y + 10, 0);
    await window.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    // Removing asks first, in the window, with the focus on Cancel, the default answer.
    await row.click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Remove from List' }).click();
    const question = window.getByRole('alertdialog', {
      name: 'Remove “Earlier session” from the list?',
    });
    await expect(question).toHaveClass(/\bpaper\b/);
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(question).toHaveCount(0);
    await expect(row).toBeVisible();
    await row.click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Remove from List' }).click();
    await answerQuestion(window, 'Remove');
    await expect(row).toHaveCount(0);
    // A session that is not working is archived without a question.
    const other = window.getByRole('button', { name: /Other session/ });
    await other.click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Archive' }).click();
    await expect(other).toHaveCount(0);
    await expect(window.getByRole('button', { name: 'Archived sessions' })).toBeEnabled();
  } finally {
    await app.close();
    data.remove();
  }
});
