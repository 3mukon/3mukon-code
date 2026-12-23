import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { ElectronEmbeddedEngine } from '../../src/browser/main/electron';
import { answerQuestion, dataFolder, launchWith, pickFolder, withApp } from './app';

// Load the actual engine in Electron's main process without exposing a test
// command in the product or starting a provider session.
async function engineIn(folder: string): Promise<string> {
  await build({
    configFile: false,
    logLevel: 'error',
    ssr: { noExternal: true },
    build: {
      ssr: 'src/browser/main/electron.ts',
      outDir: folder,
      rollupOptions: {
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: 'engine.cjs' },
      },
    },
  });
  return join(folder, 'engine.cjs');
}

test('an isolated HTML tab runs inline scripts, blocks outside loads and reloads its snapshot', async () => {
  const folder = dataFolder();
  try {
    const engine = await engineIn(folder.path);
    await withApp(async (app) => {
      const result = await app.evaluate(async (_, entry) => {
        const load = process.getBuiltinModule('node:module').createRequire(entry);
        const { ElectronEmbeddedEngine: Engine } = load(entry) as {
          ElectronEmbeddedEngine: typeof ElectronEmbeddedEngine;
        };
        const engine = new Engine();
        const partition = 'html-test';
        const address = 'app-html://local/' + encodeURIComponent('原型 #1.HTM');
        const text = `<!doctype html><title>Prototype</title>
          <form><button>Start</button></form>
          <dialog open><form method="dialog"></form></dialog>
          <script>
            const button = document.querySelector('button');
            button.textContent = localStorage.getItem('step') ?? 'Ready';
            document.querySelector('form').onsubmit = event => {
              event.preventDefault();
              sessionStorage.step = 'draft';
              localStorage.setItem('step', 'Done');
              button.textContent = localStorage.step;
            };
            document.querySelector('dialog form').requestSubmit();
            window.blocked = new Promise(resolve => {
              addEventListener('securitypolicyviolation', event => resolve(event.blockedURI));
            });
            fetch('https://example.invalid/test').catch(() => {});
          </script>`;
        const page = await engine.page(
          partition,
          {
            change: () => undefined,
            dialog: () => undefined,
            ended: () => undefined,
            userInput: () => true,
          },
          { address, text },
        );
        const signal = AbortSignal.timeout(8000);
        try {
          const opened = await page.navigate({ kind: 'navigate', url: address }, signal);
          const initial = await page.observe('first');
          const details = await page.runScript(
            '({blocked: await window.blocked, origin: self.origin, bridge: typeof window.bridge, node: typeof require, peer: typeof RTCPeerConnection})',
            2000,
            signal,
          );
          await page.action('first', { kind: 'click', element: 1 });
          const local = await page.runScript(
            "history.pushState({}, '', '?step=2'); location.hash='two'; [sessionStorage.getItem('step'), localStorage.getItem('step'), document.querySelector('dialog').open]",
            2000,
            signal,
          );
          const clicked = await page.observe('second');
          const keys = await page.runScript(
            `localStorage.setItem('length', 'saved');
             localStorage.setItem('__proto__', 'key');
             [localStorage.length, localStorage.getItem('length'), localStorage.getItem('__proto__')]`,
            2000,
            signal,
          );
          const captured = (await page.capture()) !== null;
          const refused = await page.navigate(
            { kind: 'navigate', url: 'https://example.invalid/' },
            signal,
          );
          const reload = await page.navigate({ kind: 'reload' }, signal);
          const reset = await page.observe('third');
          const restored = await page.runScript(
            '[location.search,location.hash,localStorage.length,sessionStorage.length]',
            2000,
            signal,
          );
          return {
            opened,
            initial,
            details,
            local,
            clicked,
            keys,
            captured,
            refused,
            reload,
            reset,
            restored,
          };
        } finally {
          await page.close();
          await engine.clear(partition);
        }
      }, engine);
      expect(result.opened.status).toBe('verified');
      expect(result.initial.text).toContain('Ready');
      expect(result.details).toMatchObject({
        status: 'verified',
        value: {
          kind: 'value',
          value: {
            blocked: 'https://example.invalid/test',
            origin: 'null',
            bridge: 'undefined',
            node: 'undefined',
            peer: 'undefined',
          },
        },
      });
      expect(result.clicked.text).toContain('Done');
      expect(result.local).toMatchObject({
        value: { kind: 'value', value: ['draft', 'Done', false] },
      });
      expect(result.keys).toMatchObject({
        value: { kind: 'value', value: [3, 'saved', 'key'] },
      });
      expect(result.captured).toBe(true);
      expect(result.refused.status).toBe('refused');
      expect(result.reload.status).toBe('verified');
      expect(result.reset.text).toContain('Ready');
      expect(result.restored).toMatchObject({
        value: { kind: 'value', value: ['?step=2', '#two', 0, 0] },
      });
      expect(
        await app.evaluate(({ session }) =>
          session.fromPartition('html-test').protocol.isProtocolHandled('app-html'),
        ),
      ).toBe(false);
    });
  } finally {
    folder.remove();
  }
});

test('a local document keeps its tab, resolves no name and leaves nothing for the next one', async () => {
  const folder = dataFolder();
  try {
    const engine = await engineIn(folder.path);
    const log = join(folder.path, 'net-log.json');
    await withApp(async (app) => {
      const result = await app.evaluate(
        async ({ session }, { entry, log }) => {
          const load = process.getBuiltinModule('node:module').createRequire(entry);
          const { ElectronEmbeddedEngine: Engine } = load(entry) as {
            ElectronEmbeddedEngine: typeof ElectronEmbeddedEngine;
          };
          const engine = new Engine();
          const partition = 'html-next';
          const storage = session.fromPartition(partition);
          const signal = AbortSignal.timeout(20_000);
          let failed = false;
          const open = async (name: string, text: string) => {
            const address = 'app-html://local/' + name;
            const page = await engine.page(
              partition,
              {
                change: ({ error, loading }) => (failed = error !== null && !loading),
                dialog: () => undefined,
                ended: () => undefined,
                userInput: () => true,
              },
              { address, text },
            );
            await page.navigate({ kind: 'navigate', url: address }, signal);
            return page;
          };
          const hint = (host: string) =>
            `<link rel="dns-prefetch" href="https://${host}.example.invalid">`;
          await storage.netLog.startLogging(log);
          const page = await open(
            'first.html',
            `<!doctype html>${hint('hint')}<iframe srcdoc='${hint('frame')}'></iframe>
            <p id="state">Start</p>
            <a href="#end">Contents</a> <a href="https://link.example.invalid/">Outside</a>
            <a id="next" href="next.html">Next</a>
            <button onclick="location.reload()">Again</button><p id="end">End</p>`,
          );
          const run = (script: string) => page.runScript(script, 2000, signal);
          const read = async () => (await page.observe('read')).text;
          const until = async (done: () => Promise<boolean> | boolean) => {
            while (!(await done())) {
              signal.throwIfAborted();
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
          };
          const click = async (label: string) => {
            const { elements } = await page.observe('click');
            const element = elements.find((each) => each.label === label)?.ref;
            if (!element) throw Error('Missing control: ' + label);
            await page.action('click', { kind: 'click', element });
          };
          try {
            const names = await run(
              "state.textContent = 'Changed'; localStorage.seen = '1'; [localStorage.hasOwnProperty('seen'), crypto.randomUUID()]",
            );
            await click('Contents');
            await click('Outside');
            await run('next.click()');
            const kept = [await read(), await run('location.hash')];
            await click('Again');
            await until(async () => (await read()).includes('Start'));
            await run("location.href = 'https://leave.example.invalid/'");
            await until(() => failed);
            const returned = await page.navigate({ kind: 'reload' }, signal);
            const again = await read();
            // Shows that the log would hold a name the document had looked up.
            await storage
              .resolveHost('control.example.invalid', { source: 'localOnly' })
              .catch(() => undefined);
            await page.close();
            await storage.netLog.stopLogging();
            await engine.clear(partition);
            const next = await open('second.html', '<p>Second</p>');
            const second = [
              (await next.observe('second')).text,
              await next.runScript('localStorage.length', 2000, signal),
              await next.navigate({ kind: 'navigate', url: 'app-html://local/first.html' }, signal),
            ];
            await next.close();
            return { names, kept, returned, again, second };
          } finally {
            await page.close();
            await engine.clear(partition);
          }
        },
        { entry: engine, log },
      );
      const value = (value: unknown) => ({
        status: 'verified',
        value: { kind: 'value', value },
      });
      expect(result.names).toEqual(value([true, expect.stringMatching(/^[0-9a-f-]{36}$/)]));
      expect(result.kept).toEqual([expect.stringContaining('Changed'), value('#end')]);
      expect(result.returned.status).toBe('verified');
      expect(result.again).toContain('Start');
      expect(result.second).toEqual([
        'Second',
        value(0),
        expect.objectContaining({ status: 'refused' }),
      ]);
      const names = readFileSync(log, 'utf8').match(/[a-z]+(?=\.example\.invalid)/g);
      expect(new Set(names)).toEqual(new Set(['control']));
    });
  } finally {
    folder.remove();
  }
});

// What one of the app's tools answered, as far as the script below reads it.
interface Answer {
  outcome: {
    status: string;
    value: { id: string; generation: number; observationId: string; elements: { ref: number }[] };
  };
}
// A scripted model's next step: a call of one of the app's tools, or the text that ends its turn.
type Step = { tool: string; input: Record<string, unknown> } | string;

// A model's service on this Mac, in place of the provider's own. A script decides each step from
// what the app's tools have answered so far. The provider's other requests get an empty answer.
async function scriptedModel(next: (answers: Answer[]) => Step | Promise<Step>) {
  interface Block {
    type: string;
    content: string | { text: string }[];
  }
  const answer = async (body: string) => {
    const { messages, tools = [] } = JSON.parse(body) as {
      messages: { content: string | Block[] }[];
      tools?: { name: string }[];
    };
    const answers = messages
      .flatMap(({ content }) => (typeof content === 'string' ? [] : content))
      .filter(({ type }) => type === 'tool_result')
      .map(({ content }) => (typeof content === 'string' ? content : (content[0]?.text ?? '')))
      .map((text) => JSON.parse(text) as Answer);
    const prefix = 'mcp__3mukon-code__';
    const step = tools.some(({ name }) => name.startsWith(prefix)) ? await next(answers) : '';
    const calls = typeof step !== 'string';
    const id = String(answers.length);
    const usage = { input_tokens: 1, output_tokens: 1 };
    return [
      {
        type: 'message_start',
        message: { id: 'msg_' + id, type: 'message', role: 'assistant', content: [], usage },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: calls
          ? { type: 'tool_use', id: 'toolu_' + id, name: prefix + step.tool, input: {} }
          : { type: 'text', text: '' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: calls
          ? { type: 'input_json_delta', partial_json: JSON.stringify(step.input) }
          : { type: 'text_delta', text: step },
      },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: calls ? 'tool_use' : 'end_turn' }, usage },
      { type: 'message_stop' },
    ]
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join('');
  };
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (part: string) => {
      body += part;
    });
    request.on('end', () => {
      if (request.url?.split('?')[0] !== '/v1/messages') {
        response.writeHead(404).end();
        return;
      }
      answer(body).then(
        (events) => response.writeHead(200, { 'content-type': 'text/event-stream' }).end(events),
        (error: unknown) => response.writeHead(400).end(String(error)),
      );
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

test('an agent uses a local prototype in the background, then presents the tab as it left it', async () => {
  test.setTimeout(60_000);
  const data = dataFolder();
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'smoke-prototype-')));
  // Without a title of its own, the page goes by its file's name.
  const name = '原型 #1.html';
  const file = join(folder, name);
  writeFileSync(file, '<button onclick="count.value++">Add</button><output id="count">0</output>');
  let used = false;
  let show: () => void = () => undefined;
  const asked = new Promise<void>((resolve) => {
    show = resolve;
  });
  const model = await scriptedModel(async (answers) => {
    const [opened, seen] = answers.map(({ outcome }) => outcome.value);
    if (!opened) return { tool: 'browser_open', input: { file } };
    const target = { kind: 'browser-tab', id: opened.id, generation: opened.generation };
    if (!seen) return { tool: 'browser_snapshot', input: { target } };
    if (answers.length === 2) {
      const action = { kind: 'click', element: seen.elements[0]?.ref };
      return {
        tool: 'browser_act',
        input: { target, observationId: seen.observationId, action },
      };
    }
    if (answers.length > 3) return 'Here is the prototype.';
    used = true;
    await asked;
    return {
      tool: 'panel_present',
      input: {
        reuseKey: 'prototype',
        version: 0,
        title: 'Prototype',
        items: [{ kind: 'browser', tabId: opened.id }],
        placement: { side: 'right', direction: 'row' },
      },
    };
  });
  try {
    const app = await launchWith(data.path, {
      args: ['--lang=en-US'],
      env: {
        ANTHROPIC_BASE_URL: model.url,
        ANTHROPIC_API_KEY: 'placeholder',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        NO_PROXY: '127.0.0.1',
      },
    });
    // The page as the window shows it, by what its counter says.
    const shown = () =>
      app.evaluate(async ({ BrowserWindow, WebContentsView }) => {
        const views = BrowserWindow.getAllWindows()[0]?.contentView.children ?? [];
        for (const view of views)
          if (
            view instanceof WebContentsView &&
            view.getVisible() &&
            view.webContents.getURL().startsWith('app-html:')
          )
            return (await view.webContents.executeJavaScript('count.value')) as string;
        return null;
      });
    try {
      const window = await app.firstWindow();
      await pickFolder(app, folder);
      await window.getByRole('button', { name: 'Add workspace' }).click();
      await answerQuestion(window, 'Trust');
      await window.getByRole('button', { name: 'New session' }).click();
      const main = window.getByRole('main');
      await main.getByRole('combobox', { name: 'Provider' }).selectOption('claude-code');
      const composer = main.getByRole('textbox', { name: 'Message' });
      await composer.fill('Show me the prototype.');
      await composer.press('Enter');
      await expect.poll(() => used, { timeout: 30_000 }).toBe(true);
      const panel = main.getByRole('region', { name, exact: true });
      await expect(panel).toHaveCount(0);
      expect(await shown()).toBeNull();
      show();
      await expect(main.getByText('Here is the prototype.')).toBeVisible();
      await expect(panel).toBeVisible();
      await expect.poll(shown).toBe('1');
      // The user's Reload reads the document again as the agent opened it.
      writeFileSync(file, '<output id="count">Edited</output>');
      await panel.getByRole('button', { name: 'Reload' }).click();
      await expect.poll(shown).toBe('0');
    } finally {
      await app.close();
    }
  } finally {
    model.close();
    data.remove();
    rmSync(folder, { recursive: true, force: true });
  }
});
