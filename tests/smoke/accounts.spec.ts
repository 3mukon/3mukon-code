import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { integrity, serve, tarball } from '../../src/installs/main/builds-fake';
import { pinnedVersion } from '../provider-copies';
import { dataFolder, launch, launchWith, providerProcesses, stillRunning } from './app';

test('the Accounts panel opens from the gauge and says which providers are not signed in, as session pages do, and quitting ends the providers’ processes', async () => {
  const data = dataFolder();
  try {
    const app = await launch(data.path, '--lang=en-US');
    let running: number[] = [];
    try {
      const window = await app.firstWindow();
      await window.getByRole('button', { name: 'Accounts' }).click();
      const main = window.getByRole('main');
      const accounts = main.getByRole('region', { name: 'Accounts' });
      await expect(accounts).toHaveAttribute('aria-current', 'true');
      // Each provider reads its own settings, which sign it in to nothing here.
      const rows = accounts.getByRole('listitem');
      await expect(rows).toHaveCount(4);
      for (const provider of ['Claude Code', 'Codex CLI']) {
        const row = rows.filter({ hasText: provider });
        await expect(row).toContainText('Not signed in', { timeout: 30_000 });
        await expect(row.getByRole('button', { name: 'Sign In' })).toBeVisible();
      }
      // Antigravity has no package, so the tests have no copy of it: it is not installed, and never
      // runs here (L-0007), and Sign In would download Google's build.
      const antigravity = rows.filter({ hasText: 'Antigravity' });
      await expect(antigravity).toContainText('Not installed');
      await expect(antigravity.getByRole('button', { name: 'Sign In' })).toBeVisible();
      // Each runs the CLI the app found where it looks for them, here the test's copies of the pinned
      // packages' binaries (ADR-0039).
      await expect(rows.filter({ hasText: 'Claude Code' })).toContainText(
        `Runs your CLI, ${pinnedVersion('claude-code')}`,
      );
      // Opening the panel again focuses the one there.
      await window.getByRole('button', { name: 'Accounts' }).click();
      await expect(main.getByRole('region', { name: 'Accounts' })).toHaveCount(1);
      // A session page marks its provider as not signed in, and offers the sign-in.
      await window.getByRole('button', { name: 'New session' }).click();
      const page = main.getByRole('region', { name: 'New session' });
      await expect(page).toContainText('Claude Code is not signed in.');
      await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
      // The providers' processes still running as the app quits, such as those reading the accounts
      // or listing the models, which quitting ends and waits for, so that none writes to the data
      // folder after the app has gone.
      running = providerProcesses(app);
    } finally {
      await app.close();
    }
    expect(stillRunning(running)).toEqual([]);
  } finally {
    data.remove();
  }
});

test('a sign-in downloads the app’s copy of a provider that is not installed, which runs from then on, and says why a download failed', async () => {
  const data = dataFolder();
  const bodies = new Map<string, Buffer>();
  const { server, url } = await serve(bodies);
  try {
    // A build of the test's own for Codex, which prints its version and signs in to nothing.
    const build = tarball(data.path, {
      'bin/codex':
        '#!/bin/sh\nif [ "$1" = --version ]; then echo "codex-cli 0.171.0"; else echo "signing in"; fi\n',
    });
    const pins = join(data.path, 'pins.json');
    writeFileSync(
      pins,
      JSON.stringify({
        'codex-cli': {
          version: '0.171.0',
          url: `${url}/codex.tgz`,
          integrity: integrity(build),
          folder: 'package/bin',
          binary: 'codex',
        },
      }),
    );
    // No CLI where the app looks, so that no provider is installed.
    const empty = join(data.path, 'no-clis');
    mkdirSync(empty);
    bodies.set('/codex.tgz', Buffer.from('not the build'));
    const app = await launchWith(data.path, {
      args: ['--lang=en-US', `--provider-pins=${pins}`],
      providerPath: empty,
    });
    try {
      const window = await app.firstWindow();
      await window.getByRole('button', { name: 'Accounts' }).click();
      const accounts = window.getByRole('main').getByRole('region', { name: 'Accounts' });
      const codex = accounts.getByRole('listitem').filter({
        has: window.getByRole('heading', { name: 'Codex CLI', exact: true }),
      });
      await expect(codex).toContainText('Not installed');
      await expect(codex).toContainText('Sign In downloads the app’s copy, 0.171.0, first.');
      // A download that does not match its checksum runs nothing, and says so.
      await codex.getByRole('button', { name: 'Sign In' }).click();
      await expect(codex).toContainText('didn’t match its checksum');
      await expect(codex).toContainText('Not installed');
      // Tried again with the build, it runs the copy's own sign-in in a terminal.
      bodies.set('/codex.tgz', build);
      await codex.getByRole('button', { name: 'Sign In' }).click();
      await expect(codex).toContainText('Runs the app’s copy, 0.171.0', { timeout: 30_000 });
      await expect(codex).not.toContainText('checksum');
      const terminal = window.getByRole('main').getByRole('region', { name: 'Terminal' });
      await expect(terminal.locator('.xterm-rows')).toContainText('signing in');
    } finally {
      await app.close();
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    data.remove();
  }
});

test('long usage window names show in full when space allows and adapt in narrower panels without overflowing', async () => {
  const data = dataFolder();
  try {
    const now = Date.now();
    writeFileSync(
      join(data.path, 'accounts.json'),
      JSON.stringify({
        usage: {
          'claude-code': {
            windows: [
              { span: 'five-hour', used: 12, resetsAt: now + 3_600_000 },
              {
                model: 'A Very Long Custom Model Group Name That Exceeds A Half Screen Panel',
                span: 'week',
                used: 25,
                resetsAt: now + 7 * 86_400_000,
              },
            ],
            readAt: now - 60_000,
          },
          antigravity: {
            windows: [
              { model: 'Gemini Models', span: 'week', used: 10, resetsAt: now + 7 * 86_400_000 },
              { model: 'Gemini Models', span: 'five-hour', used: 41, resetsAt: now + 3_600_000 },
              { model: 'Claude and GPT models', span: 'week', used: 0, resetsAt: null },
              { model: 'Claude and GPT models', span: 'five-hour', used: 0, resetsAt: null },
            ],
            readAt: now - 60_000,
          },
        },
      }),
    );
    const empty = join(data.path, 'no-clis');
    mkdirSync(empty);
    const app = await launchWith(data.path, {
      args: ['--lang=en-US'],
      providerPath: empty,
    });
    try {
      const window = await app.firstWindow();
      await window.getByRole('button', { name: 'Accounts' }).click();
      const accounts = window.getByRole('main').getByRole('region', { name: 'Accounts' });
      const claude = accounts.getByRole('listitem').filter({
        has: window.getByRole('heading', { name: 'Claude Code', exact: true }),
      });
      const antigravity = accounts.getByRole('listitem').filter({
        has: window.getByRole('heading', { name: 'Antigravity', exact: true }),
      });
      await expect(antigravity).toContainText('Weekly limit · Gemini models');
      await expect(antigravity).toContainText('Weekly limit · Claude and GPT models');

      const measure = (provider: typeof antigravity) =>
        provider.evaluate((item) => {
          const panel = item.closest('div');
          const rows = Array.from(item.querySelectorAll('ul > li')).map((row) => {
            const [name, bar, text] = Array.from(row.children) as HTMLElement[];
            if (name === undefined || bar === undefined || text === undefined) {
              throw new Error('Expected three cells in a usage row.');
            }
            const nameBox = name.getBoundingClientRect();
            const barBox = bar.getBoundingClientRect();
            const textBox = text.getBoundingClientRect();
            return {
              label: name.textContent,
              truncated: name.scrollWidth > name.clientWidth + 1,
              nameLeft: nameBox.left,
              nameTop: nameBox.top,
              nameBottom: nameBox.bottom,
              barLeft: barBox.left,
              barTop: barBox.top,
              barBottom: barBox.bottom,
              textLeft: textBox.left,
              textTop: textBox.top,
              textWidth: textBox.width,
            };
          });
          return {
            overflow: panel !== null && panel.scrollWidth > panel.clientWidth + 1,
            rows,
          };
        });

      // Wide panel (default 1280px window): full names, aligned bars and readouts on one row each,
      // ordered five-hour before weekly within each model group even from cached accounts.json.
      const wide = await measure(antigravity);
      expect(wide.overflow).toBe(false);
      expect(wide.rows).toHaveLength(4);
      expect(wide.rows.map((row) => row.label)).toEqual([
        '5-hour limit · Gemini models',
        'Weekly limit · Gemini models',
        '5-hour limit · Claude and GPT models',
        'Weekly limit · Claude and GPT models',
      ]);
      expect(wide.rows.every((row) => !row.truncated)).toBe(true);
      const wideBarLeft = wide.rows[0]?.barLeft ?? 0;
      const wideTextLeft = wide.rows[0]?.textLeft ?? 0;
      expect(wide.rows.every((row) => Math.abs(row.barLeft - wideBarLeft) < 1)).toBe(true);
      expect(wide.rows.every((row) => Math.abs(row.textLeft - wideTextLeft) < 1)).toBe(true);
      expect(wide.rows.every((row) => Math.abs(row.nameTop - row.textTop) < 4)).toBe(true);

      // Even an unusually long model name stays within the panel and leaves at least 10rem for the
      // readout in wide 3-column mode.
      await window.setViewportSize({ width: 760, height: 640 });
      const constrained = await measure(claude);
      expect(constrained.overflow).toBe(false);
      expect(constrained.rows.every((row) => row.textWidth >= 159)).toBe(true);

      // Medium panel (720px window with sidebar -> ~460px inner width, between 16rem and 30rem):
      // full names sit on their own line above the aligned bar and readout.
      await window.setViewportSize({ width: 720, height: 640 });
      const medium = await measure(antigravity);
      expect(medium.overflow).toBe(false);
      expect(medium.rows.every((row) => !row.truncated)).toBe(true);
      expect(medium.rows.every((row) => row.barTop >= row.nameBottom - 1)).toBe(true);
      expect(medium.rows.every((row) => Math.abs(row.barTop - row.textTop) < 8)).toBe(true);
      const mediumTextLeft = medium.rows[0]?.textLeft ?? 0;
      expect(medium.rows.every((row) => Math.abs(row.textLeft - mediumTextLeft) < 1)).toBe(true);

      // Narrow split panel (< 16rem inner width): stack cleanly without overflowing.
      await window.getByRole('button', { name: 'New session' }).click();
      await expect(
        window.getByRole('main').getByRole('region', { name: 'New session' }),
      ).toBeVisible();
      const narrow = await measure(antigravity);
      expect(narrow.overflow).toBe(false);
      expect(narrow.rows.every((row) => row.barTop >= row.nameBottom - 1)).toBe(true);
      expect(narrow.rows.every((row) => row.textTop >= row.barBottom - 1)).toBe(true);
    } finally {
      await app.close();
    }
  } finally {
    data.remove();
  }
});
