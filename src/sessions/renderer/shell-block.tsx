import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from 'react';
import { useTranslation } from 'react-i18next';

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

// A shell block of the agent's with Run and Run in Terminal Panel at its right (ADR-0046). Run asks
// first for sudo's password where the script uses sudo, which goes to the run alone and leaves the
// field at once; while the script runs, the block says so and offers Stop, and its output shows under
// it as it comes, then how it ended. Running again replaces the run, ending one still going. The
// output stays in the page, never in the session, and a run still going as the page closes ends with
// it.
export function ShellBlock({ code, drawn }: { code: string; drawn: ReactNode }) {
  const { t } = useTranslation();
  const actions = useContext(CommandActionsContext);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [output, setOutput] = useState('');
  const [password, setPassword] = useState('');
  const shown = useMemo(() => plainOutput(output), [output]);
  const running = useRef<{ stop(): void } | null>(null);
  // Which run the block shows: what an earlier one prints or how it ends no longer reaches it.
  const showing = useRef(0);
  const stopping = useRef(false);
  // Ends the run still going, if any, and lets go of it.
  const forget = () => {
    showing.current += 1;
    const run = running.current;
    running.current = null;
    run?.stop();
  };
  useEffect(
    () => () => {
      showing.current += 1;
      running.current?.stop();
    },
    [],
  );
  if (actions === undefined) return drawn;

  const start = (given?: string) => {
    forget();
    const mine = showing.current;
    stopping.current = false;
    setOutput('');
    setPhase({ kind: 'running' });
    const run = actions.run(code, given, {
      output: (data) => {
        if (showing.current !== mine) return;
        setOutput((before) => (before + data).slice(-OUTPUT_LIMIT));
      },
      exit: (exit) => {
        if (showing.current !== mine) return;
        showing.current += 1;
        running.current = null;
        setPhase({ kind: 'ended', code: exit, stopped: stopping.current });
      },
    });
    if (showing.current === mine) running.current = run;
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
  const button = 'rounded px-1 text-faint hover:bg-hover hover:text-ink';

  return (
    <div className="my-2 min-w-0">
      <div className="flex justify-end gap-1 text-[11px] leading-5">
        <button
          type="button"
          className={button}
          onClick={() => {
            if (!usesSudo(code)) {
              start();
              return;
            }
            forget();
            setPhase({ kind: 'asking' });
          }}
        >
          {t('sessions.command.run')}
        </button>
        <button
          type="button"
          className={button}
          onClick={() => {
            actions.runInTerminal(code);
          }}
        >
          {t('sessions.command.runInTerminal')}
        </button>
      </div>
      <div className="[&>pre]:mt-0.5">{drawn}</div>
      {phase.kind === 'asking' && (
        <form onSubmit={submit} className="flex flex-wrap items-center gap-2 text-[11px]">
          <label className="flex items-center gap-2 text-faint">
            {t('sessions.command.password')}
            <input
              type="password"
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
              className="w-40 rounded-sm border border-line bg-transparent px-1.5 text-ink"
            />
          </label>
          <button type="submit" className={button} disabled={password === ''}>
            {t('sessions.command.run')}
          </button>
          <button type="button" className={button} onClick={cancel}>
            {t('sessions.command.cancel')}
          </button>
        </form>
      )}
      {(phase.kind === 'running' || phase.kind === 'ended') && (
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-faint" aria-live="polite">
            <span>{status}</span>
            {phase.kind === 'running' && (
              <button
                type="button"
                className={button}
                onClick={() => {
                  stopping.current = true;
                  running.current?.stop();
                }}
              >
                {t('sessions.command.stop')}
              </button>
            )}
          </p>
          {shown !== '' && (
            <pre className="mt-1 max-h-64 overflow-auto break-words whitespace-pre-wrap text-faint">
              {shown}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
