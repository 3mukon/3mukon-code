import { randomUUID } from 'node:crypto';
import type {
  ContentBlock,
  Diff,
  SessionConfigOption,
  SessionUpdate,
  ToolCall,
  ToolCallContent,
  ToolCallStatus,
  ToolCallUpdate,
  ToolKind,
} from '@agentclientprotocol/sdk';
import type {
  MessageImage,
  MessageRole,
  ReasoningEffort,
  SessionEvent,
  ToolStatus,
} from '../../../sessions/shared/events';
import { INBOX_CONTEXT_URI, inboxNoticesOf } from '../../../sessions/shared/inbox';
import { isToolSearch, mcpCall, TOOLSET_NAME, type McpCall } from '../../../sessions/shared/tools';
import { displayPath, fileChange } from './patch';

// Tool output is kept to this many characters, so that long command output stays cheap to hold.
const OUTPUT_LIMIT = 20_000;

// The configuration options behind a session's model and its thinking level, the app's effort.
export const MODEL_OPTION = 'model';
export const EFFORT_OPTION = 'thought_level';

// The input fields in which Antigravity's tools name a file, beside the call's locations and diffs.
const PATH_FIELDS = ['file_path', 'path', 'AbsolutePath', 'TargetFile', 'FilePath'] as const;

// The session's model and thinking level as Antigravity's configuration options hold them.
export function currentChoices(options: readonly SessionConfigOption[]): {
  model?: string;
  effort?: ReasoningEffort;
} {
  const current = (id: string) => {
    const option = options.find((entry) => entry.id === id);
    return option?.type === 'select' ? option.currentValue : undefined;
  };
  const model = current(MODEL_OPTION);
  const effort = current(EFFORT_OPTION);
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

// Translates the session updates Antigravity sends, live or while it replays a session it loads, into
// session events. ACP streams messages in chunks without ids, so a message lasts until something else
// comes between its chunks; a replay gives each message whole. A tool call's file changes are reported
// once it completes, from the diffs it showed. Antigravity's own modes stay out: the session's
// permission mode is the app's (ADR-0043).
export class Translator {
  private lastCompactionId: string | undefined;
  private message: { id: string; role: MessageRole } | null = null;
  private readonly calls = new Map<string, ToolCallInfo>();

  constructor(private readonly cwd: string) {}

  // Ends the message being streamed, as when a turn starts or ends: what follows starts a new one.
  endMessage(): void {
    this.message = null;
  }

  // What a tool call that has not ended has shown so far, for an approval of it that shows less.
  callOf(toolCallId: string): ToolCallInfo | undefined {
    return this.calls.get(toolCallId);
  }

  update(update: SessionUpdate): SessionEvent[] {
    switch (update.sessionUpdate) {
      case 'user_message_chunk': {
        if (update.content.type !== 'resource') return this.chunk('user', update.content);
        const inbox = inboxOf(update.content);
        if (inbox.length > 0) this.endMessage();
        return inbox;
      }
      case 'agent_message_chunk':
        return this.chunk('agent', update.content);
      case 'agent_thought_chunk':
        return this.chunk('thinking', update.content);
      case 'compaction_summary_chunk':
      case 'compaction_update': {
        const id = update.compactionId;
        // The first summary chunk can be the only start signal. Keep the summary itself
        // out of the conversation and avoid emitting progress for every chunk.
        if (update.sessionUpdate === 'compaction_summary_chunk' && id === this.lastCompactionId)
          return [];
        const status = update.sessionUpdate === 'compaction_update' ? update.status : 'in_progress';
        if (
          status !== 'in_progress' &&
          status !== 'completed' &&
          status !== 'failed' &&
          status !== 'cancelled'
        )
          return [];
        this.lastCompactionId = id;
        this.endMessage();
        if (status === 'completed') return [{ type: 'compaction', id }];
        return [{ type: 'compaction', id, status: status === 'in_progress' ? 'running' : status }];
      }
      case 'tool_call':
        return this.tool(update, true);
      case 'tool_call_update':
        return this.tool(update, false);
      case 'plan':
        return [
          {
            type: 'tasks',
            tasks: update.entries.map((entry) => ({ text: entry.content, status: entry.status })),
          },
        ];
      case 'session_info_update':
        return update.title == null || update.title === ''
          ? []
          : [{ type: 'title', title: update.title }];
      // How many tokens of its context window the session takes, as ACP reports it.
      case 'usage_update':
        return [{ type: 'context', used: update.used, size: update.size }];
      case 'config_option_update': {
        const choices = currentChoices(update.configOptions);
        return Object.keys(choices).length === 0 ? [] : [{ type: 'settings', ...choices }];
      }
      default:
        return [];
    }
  }

  // A chunk of text, or an image, in the message being streamed.
  private chunk(role: MessageRole, content: ContentBlock): SessionEvent[] {
    const text = content.type === 'text' ? content.text : '';
    const images =
      content.type === 'image' && content.data !== ''
        ? [{ mediaType: content.mimeType, data: content.data }]
        : [];
    if (text === '' && images.length === 0) return [];
    if (this.message?.role !== role) this.message = { id: randomUUID(), role };
    return [
      {
        type: 'message-delta',
        id: this.message.id,
        role,
        text,
        ...(images.length === 0 ? {} : { images }),
      },
    ];
  }

  // A tool call as it starts, and each update after; a replayed one comes once, complete.
  private tool(update: ToolCall | ToolCallUpdate, started: boolean): SessionEvent[] {
    this.message = null;
    const id = update.toolCallId;
    const known = this.calls.get(id);
    const content = update.content ?? [];
    const diffs = content.filter(isDiff);
    const paths = pathsOf(update, this.cwd);
    const kind = update.kind ?? known?.kind;
    const call: ToolCallInfo = {
      ...(kind === undefined ? {} : { kind }),
      paths: [...new Set([...(known?.paths ?? []), ...paths])],
      diffs: diffs.length > 0 ? diffs : (known?.diffs ?? []),
    };
    this.calls.set(id, call);
    const status = toolStatus(update.status) ?? (started ? 'running' : undefined);
    const mcp = mcpOf(update);
    const command = commandOf(update.rawInput);
    const output = outputOf(content);
    const images = imagesOf(content);
    const events: SessionEvent[] = [
      {
        type: 'tool',
        id,
        ...(mcp ? { kind: 'other' } : update.kind == null ? {} : { kind: update.kind }),
        ...(update.title == null || update.title === '' ? {} : { title: update.title }),
        ...(isToolSearch(toolNameOf(update)) ? { toolSearch: true as const } : {}),
        ...(status === undefined ? {} : { status }),
        ...(command === undefined ? {} : { command }),
        ...(paths.length === 0 ? {} : { paths: call.paths }),
        ...(output === undefined ? {} : { output }),
        ...(images.length === 0 ? {} : { images }),
        ...(mcp === undefined ? {} : { mcp }),
      },
    ];
    if (status === 'completed') {
      events.push(
        ...call.diffs.map((diff, index): SessionEvent => ({
          type: 'file-change',
          change: fileChange(`${id}:${String(index)}`, diff, kind === 'delete', this.cwd),
          toolId: id,
        })),
      );
    }
    if (status === 'completed' || status === 'failed') this.calls.delete(id);
    return events;
  }
}

// What the session knows of a tool call that has not ended: its kind, the files it names and the diffs
// it shows.
export interface ToolCallInfo {
  kind?: ToolKind;
  paths: string[];
  diffs: Diff[];
}

export function isDiff(content: ToolCallContent): content is Diff & { type: 'diff' } {
  return content.type === 'diff';
}

// The files a tool call names, as given: its locations, its diffs' files, and the file its input names.
export function namedPaths(call: ToolCall | ToolCallUpdate): string[] {
  const input = record(call.rawInput);
  const named = PATH_FIELDS.flatMap((field) => {
    const value = input?.[field];
    return typeof value === 'string' && value !== '' ? [value] : [];
  });
  return [
    ...new Set([
      ...(call.locations ?? []).map((location) => location.path),
      ...(call.content ?? []).filter(isDiff).map((diff) => diff.path),
      ...named,
    ]),
  ];
}

// The files a tool call names, as the user reads them.
export function pathsOf(call: ToolCall | ToolCallUpdate, cwd: string): string[] {
  return [...new Set(namedPaths(call).map((path) => displayPath(path, cwd)))];
}

// The command of a shell tool call, from the input Antigravity shows for it: its run_command's
// CommandLine.
export function commandOf(input: unknown): string | undefined {
  const fields = record(input);
  const command = fields?.CommandLine ?? fields?.command;
  return typeof command === 'string' && command !== '' ? command : undefined;
}

// The name Antigravity gives a tool call, beside ACP's fields, such as `run_command` or
// `mcp_<server>_<tool>`; its title says `Run <name>` for a tool it has no words for.
export function toolNameOf(call: ToolCall | ToolCallUpdate): string | undefined {
  const name = (call as { name?: unknown }).name;
  if (typeof name === 'string' && name !== '') return name;
  const title = call.title ?? '';
  return title.startsWith('Run ') ? title.slice('Run '.length) : undefined;
}

// A call's own arguments: its input without the summary Antigravity adds to every tool's input.
export function toolArguments(input: unknown): unknown {
  const fields = record(input);
  if (fields === undefined) return input;
  return Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'toolSummary'));
}

// Antigravity's MCP dispatcher names its target in separate input fields. Direct tools use the
// older qualified name. These fields select the activity's label and icon.
function mcpOf(call: ToolCall | ToolCallUpdate): McpCall | undefined {
  const name = toolNameOf(call);
  const input = record(call.rawInput);
  if (
    input?.ServerName === TOOLSET_NAME &&
    typeof input.ToolName === 'string' &&
    input.ToolName !== ''
  ) {
    const dispatched =
      name === 'call_mcp_tool' ||
      (name === undefined && call.title === `MCP Tool ${input.ToolName}`);
    if (dispatched && (input.Arguments == null || record(input.Arguments))) {
      return mcpCall(TOOLSET_NAME, input.ToolName, input.Arguments);
    }
  }
  const prefix = `mcp_${TOOLSET_NAME}_`;
  if (name === undefined || !name.startsWith(prefix) || name.length === prefix.length) {
    return undefined;
  }
  return mcpCall(TOOLSET_NAME, name.slice(prefix.length), toolArguments(call.rawInput));
}

function toolStatus(status: ToolCallStatus | null | undefined): ToolStatus | undefined {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'in_progress':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    default:
      return undefined;
  }
}

// What a tool call printed, from the text it shows.
function outputOf(content: readonly ToolCallContent[]): string | undefined {
  const texts = content.flatMap((item) =>
    item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [],
  );
  const text = texts.join('\n');
  return text === '' ? undefined : text.slice(0, OUTPUT_LIMIT);
}

// The images a tool call shows.
function imagesOf(content: readonly ToolCallContent[]): MessageImage[] {
  return content.flatMap((item) =>
    item.type === 'content' && item.content.type === 'image'
      ? [{ mediaType: item.content.mimeType, data: item.content.data }]
      : [],
  );
}

// The notices of new messages the app gave beside a message, or alone, in a resource of its own
// (ADR-0036); nothing for any other resource.
function inboxOf(content: Extract<ContentBlock, { type: 'resource' }>): SessionEvent[] {
  const { resource } = content;
  if (resource.uri !== INBOX_CONTEXT_URI || !('text' in resource)) return [];
  const notices = inboxNoticesOf(resource.text);
  return notices === undefined || notices.length === 0 ? [] : [{ type: 'inbox', notices }];
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
