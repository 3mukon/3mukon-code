import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/renderer/button';
import { StatusDot, type Status } from '../../ui/renderer/status-dot';
import type { AutomationLiveState, TargetSummary } from '../shared/automation';
import { deliveryOn, pageTitle, sharingTag, sharingWords, targetName } from './automation-labels';

// Where a row's words name what the session uses: a character no catalog uses.
const TARGET = '';

type Phase = AutomationLiveState['phase'];

// How a row's dot shows what the session's tools are doing with its target: live while they work, in
// the wait colour while they wait, pause or stop.
const phaseDots: Record<Phase, Status> = {
  idle: 'idle',
  observing: 'live',
  acting: 'live',
  'waiting-grant': 'waiting',
  paused: 'waiting',
  stopping: 'waiting',
};

// While a session uses tabs or applications, rows above its composer's divider name each, in small
// faint type: what the session does there (Using, Waiting for your answer to use, Paused in, Stopping
// in), a page by its title in the ink, with its host, how it is shared and whether a panel shows it
// or it works in the background, and an application, counting once with all of its windows, with
// whether the work runs in the background or the foreground. A tab has its row while it is open; an
// application only while the session uses it, until its operation ends, as when its grant does.
// Show, while no panel shows a row's target, presents it; a tab's Close closes it, ending the agent's
// use of it. The composer's Stop stops the session's work, so the rows offer none. What could not be
// shown or closed, they say.
export function AutomationLine({
  state,
  shown,
  onShow,
  onClose,
}: {
  // The session's automation as main last reported it, or nothing before it has reported any.
  state: AutomationLiveState | undefined;
  // Whether a panel shows a tab or an application now.
  shown: (target: TargetSummary) => boolean;
  // Presents a target beside the session, an application with its windows; false where it could not.
  onShow: (targets: readonly TargetSummary[]) => Promise<boolean>;
  // Closes a tab the session uses; false where it could not.
  onClose: (tab: TargetSummary) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [problem, setProblem] = useState<'show' | 'close' | null>(null);
  const [closing, setClosing] = useState<ReadonlySet<string>>(() => new Set());
  if (state === undefined) return null;
  const ids = new Set(state.resources.map(({ ref }) => ref.id));
  const rows = state.resources
    .filter(({ application }) => application === undefined || !ids.has(application.id))
    .map((target) => ({
      target,
      members: [
        target,
        ...state.resources.filter(({ application }) => application?.id === target.ref.id),
      ],
    }))
    .filter(({ target, members }) => target.ref.kind === 'browser-tab' || inUse(state, members));
  if (rows.length === 0) return null;
  const act = (what: 'show' | 'close', run: () => Promise<boolean>) => {
    setProblem(null);
    run().then(
      (done) => {
        if (!done) setProblem(what);
      },
      () => {
        setProblem(what);
      },
    );
  };
  const close = (tab: TargetSummary) => {
    const id = tab.ref.id;
    setClosing((now) => new Set(now).add(id));
    act('close', () =>
      onClose(tab).finally(() => {
        setClosing((now) => {
          const next = new Set(now);
          next.delete(id);
          return next;
        });
      }),
    );
  };
  return (
    <>
      <div className="-mr-3 mb-1.5 flex max-h-28 min-h-5 min-w-0 flex-col gap-1 overflow-y-auto pr-3 text-[11px] text-faint">
        {rows.map(({ target, members }) => {
          const phase = phaseOf(state, members);
          const tab = target.ref.kind === 'browser-tab';
          // Tabs on one site differ by their pages' titles; a page without one goes by its host.
          const place = targetName(target);
          const title = tab ? pageTitle(target) : null;
          const name = title ?? place ?? t('sessions.automation.line.blank');
          const spoken =
            title !== null && place !== null
              ? t('sessions.automation.line.titled', { title, place })
              : name;
          const where = tab && shown(target) ? 'panel' : deliveryOn(state, target.ref);
          const facts = [
            title === null ? null : place,
            sharingTag(sharingWords(target.sharing, target.browser, target.profile ?? null), t),
            t(`sessions.automation.line.${where}`),
          ].filter((fact) => fact !== null);
          const [before = '', after = ''] = t(`sessions.automation.line.${phase}`, {
            target: TARGET,
          }).split(TARGET);
          return (
            <div key={target.ref.id} className="flex min-w-0 items-center gap-2">
              <StatusDot status={phaseDots[phase]} />
              <span className="min-w-0 truncate">
                {before}
                <span className="font-medium text-ink">{name}</span>
                {[after, ...facts.map((fact) => ` · ${fact}`)].join('')}
              </span>
              <span className="flex-1" />
              {!shown(target) && (
                <Button
                  small
                  label={t('sessions.automation.line.show')}
                  spoken={t('sessions.automation.line.showNamed', { target: spoken })}
                  onClick={() => {
                    act('show', () => onShow(members));
                  }}
                />
              )}
              {tab && (
                <Button
                  small
                  label={t('sessions.automation.line.close')}
                  spoken={t('sessions.automation.line.closeNamed', { target: spoken })}
                  disabled={closing.has(target.ref.id)}
                  onClick={() => {
                    close(target);
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
      {/* A failure must stay visible even if the list has room for only one tab. */}
      <span role="status" className="mb-1.5 shrink-0 text-[11px] text-del empty:hidden">
        {problem === null
          ? ''
          : t(
              problem === 'show'
                ? 'sessions.automation.line.cantShow'
                : 'sessions.automation.line.cantClose',
            )}
      </span>
    </>
  );
}

// Whether the session uses a target, with its windows for an application: an operation of it that
// has not ended, an answer it waits for, or a pause while the user has it.
function inUse(state: AutomationLiveState, members: readonly TargetSummary[]): boolean {
  const ids = new Set(members.map(({ ref }) => ref.id));
  return (
    state.operations.some(({ target, state: now }) => ids.has(target.id) && now !== 'ended') ||
    state.pendingApprovals.some(({ target }) => ids.has(target.ref.id)) ||
    (state.pausedTargets ?? []).some(({ target }) => ids.has(target.id))
  );
}

// What the session does with a target, with its windows for an application: waits for the user's
// answer to use it, is paused while the user has it, stops, works with it while its tools work, or
// only holds it.
function phaseOf(state: AutomationLiveState, members: readonly TargetSummary[]): Phase {
  const ids = new Set(members.map(({ ref }) => ref.id));
  const operations = state.operations.filter(
    (operation) => ids.has(operation.target.id) && operation.state !== 'ended',
  );
  if (
    state.pendingApprovals.some((approval) => ids.has(approval.target.ref.id)) ||
    operations.some((operation) => operation.state === 'waiting')
  )
    return 'waiting-grant';
  if (state.pausedTargets?.some(({ target }) => ids.has(target.id))) return 'paused';
  if (operations.some((operation) => operation.state === 'stopping')) return 'stopping';
  if (operations.length > 0 && (state.phase === 'acting' || state.phase === 'observing'))
    return state.phase;
  return 'idle';
}
