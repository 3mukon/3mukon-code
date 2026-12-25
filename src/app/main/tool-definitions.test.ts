import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ARTIFACT_LIMITS, PRESENTATION_LIMITS } from '../../panels/shared/presentation';
import { panelTools } from '../../toolset/main/panel-tools';
import { sessionTools } from '../../toolset/main/session-tools';
import { browserTools } from './browser-automation';
import { computerAutomation } from './computer-automation';

// Every built-in tool as the toolset lists it, built without its backends, which listing never reaches.
function builtInTools() {
  return [
    ...browserTools({} as never, {} as never),
    ...computerAutomation({} as never, () => ({}) as never).tools,
    ...panelTools({} as never, { artifact: ARTIFACT_LIMITS, presentation: PRESENTATION_LIMITS }),
    ...sessionTools(),
  ];
}

describe('the built-in tools’ definitions', () => {
  it('connects opening a resource to showing it with the right panel item', () => {
    const tools = builtInTools();
    const description = (name: string) => tools.find((tool) => tool.name === name)?.description;
    expect(description('browser_open')).toMatch(/localhost.*interactive local HTML.*background/);
    expect(description('browser_open')).toContain('panel_present with kind browser');
    expect(description('browser_open')).toContain('id as tabId');
    expect(description('browser_open')).toContain('only self-contained HTML');
    expect(description('computer_targets')).toContain('UTF-8 text and supported images');
    expect(description('browser_navigate')).toContain('existing web tab');
    expect(description('computer_windows')).toContain('panel_present with kind computer');
    expect(description('computer_windows')).toContain('target.id as targetId');

    const present = tools.find((tool) => tool.name === 'panel_present');
    if (!present) throw new Error('Missing panel_present');
    const items = z.toJSONSchema(present.inputSchema).properties?.items;
    const help = z.object({ description: z.string() }).parse(items).description;
    for (const [kind, field] of [
      ['file', 'path'],
      ['browser', 'tabId'],
      ['computer', 'targetId'],
      ['artifact', 'artifactId'],
    ] as const) {
      expect(help).toContain(`kind ${kind}`);
      expect(help).toContain(field);
      const value = kind === 'file' ? '/workspace/chart.svg' : 'handle';
      expect(
        present.inputSchema.safeParse({
          title: 'Preview',
          reuseKey: 'preview',
          version: 0,
          items: [{ kind, [field]: value }],
        }).success,
        kind,
      ).toBe(true);
    }
  });

  it('advertises the same local HTML names through JSON Schema as the browser accepts', () => {
    const open = builtInTools().find((tool) => tool.name === 'browser_open');
    if (!open) throw new Error('Missing browser_open');
    const fileSchema = z.toJSONSchema(open.inputSchema).properties?.file;
    const { pattern } = z.object({ pattern: z.string() }).parse(fileSchema);
    const advertised = new RegExp(pattern);
    for (const file of ['/page.html', '/report.HTM', '/页面.Html', 'relative.htm', '/a.txt']) {
      expect(advertised.test(file), file).toBe(open.inputSchema.safeParse({ file }).success);
    }
  });

  // A provider's tool search loads a tool's schema only once it has found the tool, so the schema
  // alone has to say what each parameter holds.
  it('describe every parameter they take', () => {
    const undescribed = builtInTools().flatMap((tool) => {
      const schema = z.toJSONSchema(tool.inputSchema) as {
        properties?: Record<string, { description?: string }>;
      };
      return Object.entries(schema.properties ?? {})
        .filter(([, property]) => (property.description ?? '').trim() === '')
        .map(([name]) => `${tool.name}.${name}`);
    });
    expect(undescribed).toEqual([]);
  });

  it('say what each does to its surroundings, and lead their descriptions with what each does', () => {
    for (const tool of builtInTools()) {
      expect(typeof tool.annotations.readOnlyHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations.openWorldHint, tool.name).toBe('boolean');
      // The first sentence carries what a search for the tool matches first.
      const first = tool.description.split(/(?<=[.:;])\s/)[0] ?? '';
      expect(first.length, tool.name).toBeLessThanOrEqual(240);
    }
  });

  // An agent that has a browser's own page or another app to work in finds the computer tools, by the
  // words a search would use, from the browser tools' address.
  it('send Chrome’s own pages to the computer tools, which lead with the apps a request would name', () => {
    const tools = builtInTools();
    for (const name of ['browser_open', 'browser_navigate']) {
      const tool = tools.find((one) => one.name === name);
      const schema = z.toJSONSchema(tool?.inputSchema ?? z.object({})) as {
        properties?: Record<string, { description?: string }>;
      };
      expect(schema.properties?.url?.description, name).toContain(
        'Chrome’s own pages, such as chrome://settings, are for the computer tools.',
      );
    }
    const targets = tools.find((tool) => tool.name === 'computer_targets')?.description ?? '';
    const first = targets.split(/(?<=[.:;])\s/)[0] ?? '';
    for (const word of ['macOS', 'Finder', 'System Settings', 'Chrome', 'settings pages'])
      expect(first, word).toContain(word);
  });
});
