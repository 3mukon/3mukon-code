import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronRight,
  CornerDownLeft,
  Lock,
  Play,
  Square,
  SquareTerminal,
  X,
} from '../../ui/renderer/icons';

// What a run gives back: what it prints, and its exit code, or null where it was stopped or could not
// start.
export interface CommandRunListener {
  output(data: string): void;
  exit(code: number | null): void;
}

// What a session's shell blocks do, as whoever composes the page provides it for the session's folder
// and panel (ADR-0046): run a script there without a panel, with sudo's password where given, or open
// a terminal panel beside the session's and type the script there. Neither reaches the session.
export interface CommandActions {
  run(script: string, password: string | undefined, listener: CommandRunListener): { stop(): void };
  runInTerminal(script: string): void;
}

export const CommandActionsContext = createContext<CommandActions | undefined>(undefined);

// The languages a shell block is tagged with.
const SHELLS = new Set(['bash', 'sh', 'zsh', 'shell']);

export function isShellBlock(language: string | undefined): boolean {
  return language !== undefined && SHELLS.has(language.toLowerCase());
}

// Whether a script runs sudo, as a command word of its own.
export function usesSudo(script: string): boolean {
  return /(^|[\s;&|(){}`$])sudo(?=\s|$)/m.test(script);
}

// The most of a run's output the block keeps: its latest part.
const OUTPUT_LIMIT = 64 * 1024;
const ESC = 0x1b;

// A run's output as plain text: without the control sequences a program may still print, such as
// colours, and with a line that a carriage return sends back to its start drawn over by what follows,
// as a progress line redraws itself.
export function plainOutput(text: string): string {
  // The lines that have ended, the line being written, and whether a carriage return has sent it back
  // to its start, to be drawn over by the next character.
  let ended = '';
  let line = '';
  let returned = false;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === ESC) {
      const next = text[at + 1];
      if (next === '[') {
        // A control sequence: its parameters, then a final character from @ to ~.
        at += 2;
        while (at < text.length && !(text.charCodeAt(at) >= 0x40 && text.charCodeAt(at) <= 0x7e))
          at += 1;
      } else if (next === ']') {
        // An operating system command: up to a bell, or to ESC and a backslash.
        at += 2;
        while (
          at < text.length &&
          text.charCodeAt(at) !== 0x07 &&
          !(text.charCodeAt(at) === ESC && text[at + 1] === '\\')
        )
          at += 1;
        if (text.charCodeAt(at) === ESC) at += 1;
      } else {
        at += 1;
      }
      continue;
    }
    if (code === 0x0d) {
      // Before a newline, it ends the line with it.
      if (text[at + 1] !== '\n') returned = true;
      continue;
    }
    if (code === 0x0a) {
      ended += `${line}\n`;
      line = '';
      returned = false;
      continue;
    }
    if (returned) {
      line = '';
      returned = false;
    }
    line += text[at] ?? '';
  }
  return ended + line;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'asking' }
  | { kind: 'running' }
  | { kind: 'ended'; code: number | null; stopped: boolean };

// How many lines output holds, a last one that no newline has ended yet included.
export function lineCount(text: string): number {
  if (text === '') return 0;
  return text.replace(/\n$/, '').split('\n').length;
}

// One of the block's icon buttons, named for VoiceOver and in its tooltip.
function IconButton({
  label,
  type = 'button',
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  type?: 'button' | 'submit';
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-5 shrink-0 place-items-center rounded text-faint enabled:hover:bg-hover enabled:hover:text-ink disabled:opacity-50"
    >
      {children}
    </button>
  );
}

// A shell block of the agent's with Run and Run in Terminal Panel as icons at its right, inside its
// frame, shown while the pointer is over the block or the keyboard's focus is on one of them
// (ADR-0046). Run asks first, on a line beneath the block, for sudo's password where the script uses
// sudo, which goes to the run alone and leaves the field at once; while the script runs, Run becomes
// Stop. Once a run starts, a line beneath the block says how it stands and how many lines it has
// printed, and opens to show its output: folded at first, and kept open or folded for the next run
// as the user left it, which replaces the output. The output stays in the page, never in the
// session, and a run still going as the page closes ends with it.
export function ShellBlock({ code, drawn }: { code: string; drawn: ReactNode }) {
  const { t } = useTranslation();
  const actions = useContext(CommandActionsContext);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [output, setOutput] = useState('');
  const [password, setPassword] = useState('');
  const [open, setOpen] = useState(false);
  const outputId = useId();
  const shown = useMemo(() => plainOutput(output), [output]);
  // The run going, if any: Run gives way to Stop until it ends, so that one runs at a time.
  const running = useRef<{ stop(): void } | null>(null);
  const stopping = useRef(false);
  useEffect(
    () => () => {
      running.current?.stop();
    },
    [],
  );
  if (actions === undefined) return drawn;

  const start = (given?: string) => {
    stopping.current = false;
    setOutput('');
    setPhase({ kind: 'running' });
    running.current = actions.run(code, given, {
      output: (data) => {
        setOutput((before) => (before + data).slice(-OUTPUT_LIMIT));
      },
      exit: (exit) => {
        running.current = null;
        setPhase({ kind: 'ended', code: exit, stopped: stopping.current });
      },
    });
  };
  const run = () => {
    if (usesSudo(code)) setPhase({ kind: 'asking' });
    else start();
  };
  const stop = () => {
    stopping.current = true;
    running.current?.stop();
  };
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const given = password;
    setPassword('');
    start(given);
  };
  const cancel = () => {
    setPassword('');
    setPhase({ kind: 'idle' });
  };
  const lines = lineCount(shown);
  const failed = phase.kind === 'ended' && !phase.stopped && phase.code !== 0;
  const status =
    phase.kind === 'running'
      ? t('sessions.command.running')
      : phase.kind === 'ended'
        ? phase.stopped
          ? t('sessions.command.stopped')
          : phase.code === null
            ? t('sessions.command.ended')
            : t('sessions.command.exited', { code: phase.code })
        : '';

  return (
    <div className="my-2 min-w-0">
      <div className="group/block relative [&>pre]:my-0 [&>pre]:pr-14">
        {drawn}
        {/* Level with the first line, on the block's own paper, which its text scrolls beneath; shown
            while the pointer is over the block or the keyboard's focus is on one of them. */}
        <div className="absolute top-[9px] right-1.5 flex h-lh items-center gap-0.5 rounded paper-well opacity-0 transition-opacity group-hover/block:opacity-100 has-[:focus-visible]:opacity-100 motion-reduce:transition-none">
          {phase.kind === 'running' ? (
            <IconButton label={t('sessions.command.stop')} onClick={stop}>
              <Square className="size-2.5 fill-current" />
            </IconButton>
          ) : (
            <IconButton label={t('sessions.command.run')} onClick={run}>
              <Play className="size-3 fill-current" />
            </IconButton>
          )}
          <IconButton
            label={t('sessions.command.runInTerminal')}
            onClick={() => {
              actions.runInTerminal(code);
            }}
          >
            <SquareTerminal className="size-3.5" />
          </IconButton>
        </div>
      </div>
      {phase.kind === 'asking' && (
        <form onSubmit={submit} className="mt-1 flex min-w-0 items-center gap-1.5 text-[11.5px]">
          <Lock className="size-3 shrink-0 text-faint" />
          <input
            type="password"
            aria-label={t('sessions.command.password')}
            placeholder={t('sessions.command.password')}
            autoComplete="off"
            // The field is what the user just asked for, so it takes the keyboard.
            autoFocus
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') cancel();
            }}
            className="h-5 w-48 min-w-0 rounded-sm border border-dashed border-line bg-transparent px-1.5 text-ink outline-none placeholder:text-placeholder focus:border-solid"
          />
          <IconButton type="submit" label={t('sessions.command.run')} disabled={password === ''}>
            <CornerDownLeft className="size-3.5" />
          </IconButton>
          <IconButton label={t('sessions.command.cancel')} onClick={cancel}>
            <X className="size-3.5" />
          </IconButton>
        </form>
      )}
      {(phase.kind === 'running' || phase.kind === 'ended') && (
        <div className="mt-1 min-w-0 text-[11.5px]/[1.6]">
          <button
            type="button"
            aria-expanded={open}
            {...(open ? { 'aria-controls': outputId } : {})}
            onClick={() => {
              setOpen(!open);
            }}
            className="flex max-w-full min-w-0 items-center gap-1 rounded-sm text-left text-faint hover:text-ink"
          >
            <ChevronRight
              className={`size-3 shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
            />
            <span className="sr-only">{t('sessions.command.output')}</span>
            <span
              aria-live="polite"
              className={`truncate ${
                phase.kind === 'running'
                  ? "after:animate-blink after:content-['…'] motion-reduce:after:animate-none"
                  : failed
                    ? 'text-del'
                    : ''
              }`}
            >
              {status}
            </span>
            {lines > 0 && (
              <span className="shrink-0">· {t('sessions.command.lines', { count: lines })}</span>
            )}
          </button>
          {open && (
            <pre
              id={outputId}
              className="mt-1 ml-1.5 max-h-64 overflow-auto border-l border-dashed border-line pl-3 text-faint whitespace-pre-wrap wrap-anywhere"
            >
              {shown === '' ? t('sessions.command.noOutput') : shown}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
