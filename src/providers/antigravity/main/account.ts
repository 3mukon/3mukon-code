import type { ClientConnection } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import type { AccountRead } from '../../../accounts/main/source';
import {
  problemOf,
  type SignIn,
  type UsageWindow,
  type WindowSpan,
} from '../../../accounts/shared/accounts';
import { compareVersions } from '../../../installs/shared/version';
import { record } from './translate';

// ACP's error for a request that needs a sign-in, with which `agy acp` answers session requests while
// it holds none.
const AUTH_REQUIRED = -32000;

// The sign-in that Antigravity's terminal command, `agy acp --login`, stores. `authenticate` with it
// takes that sign-in up again and answers with the account's tier where it has one.
export const TERMINAL_LOGIN = 'terminal-login';

// The account through an Antigravity process (ADR-0049): signed out where it refuses to list the
// sessions for want of a sign-in, and otherwise signed in, with a subscription where `authenticate`
// reports a tier (`_meta.antigravity.tier`), else through another backend, such as a key or a cloud
// project configured in Antigravity's own settings. Only the subscription has model quotas.
export async function readAntigravityAccount(
  connection: ClientConnection,
  readUsage?: () => Promise<UsageWindow[]>,
): Promise<AccountRead> {
  try {
    await connection.agent.request('session/list', {});
  } catch (error) {
    if (isSignInError(error)) return { signIn: { state: 'signed-out' } };
    throw error;
  }
  const subscribed = await hasTier(connection);
  const signIn: SignIn = { state: 'signed-in', method: subscribed ? 'subscription' : 'backend' };
  if (!subscribed || readUsage === undefined) return { signIn };
  try {
    const windows = await readUsage();
    return windows.length > 0
      ? { signIn, usage: { windows } }
      : { signIn, usageProblem: 'unreadable' };
  } catch (error) {
    return { signIn, usageProblem: problemOf(error) };
  }
}

export function quotaArgs(version: string): string[] {
  return compareVersions(version, '1.5.22') >= 0
    ? ['usage', '--json']
    : ['-p', '/usage', '--output-format', 'json'];
}

const quotaReport = z.object({
  status: z.literal('SUCCESS'),
  command: z.object({ data: z.object({ groups: z.array(z.unknown()) }) }),
});
const modelGroup = z.object({ name: z.string().min(1).max(200), buckets: z.array(z.unknown()) });
const quotaBucket = z.object({
  window: z.string().optional(),
  id: z.string().optional(),
  remaining_fraction: z.number().min(0).max(1).nullish().catch(undefined),
  remaining_amount: z.number().int().nonnegative().nullish().catch(undefined),
  reset_time: z.string().nullish().catch(undefined),
});
const quotaSpans = new Map<string, WindowSpan>([
  ['5h', 'five-hour'],
  ['daily', 'day'],
  ['weekly', 'week'],
  ['monthly', 'month'],
]);

// agy's model-group buckets give a remaining fraction or count. An untouched window can carry
// the Unix epoch in place of a reset. The top-level usage object measures the command's own tokens.
export function quotaWindows(answer: unknown, version: string): UsageWindow[] {
  const report = quotaReport.safeParse(answer);
  if (!report.success) return [];
  // Earlier CLIs also write a zero count when the service omits a balance.
  const reliableZeroCount = compareVersions(version, '1.5.28') >= 0;
  const windows: UsageWindow[] = [];
  for (const group of report.data.command.data.groups) {
    const parsedGroup = modelGroup.safeParse(group);
    if (!parsedGroup.success) continue;
    for (const bucket of parsedGroup.data.buckets) {
      const parsed = quotaBucket.safeParse(bucket);
      if (!parsed.success) continue;
      const { window, id, remaining_fraction, remaining_amount, reset_time } = parsed.data;
      const span = quotaSpans.get(window ?? id?.split('-').at(-1) ?? '');
      if (span === undefined) continue;
      const reset = Date.parse(reset_time ?? '');
      const counted = remaining_amount != null && (remaining_amount > 0 || reliableZeroCount);
      windows.push({
        model: parsedGroup.data.name,
        span,
        used: remaining_fraction == null ? null : (1 - remaining_fraction) * 100,
        ...(remaining_fraction == null && counted ? { remaining: remaining_amount } : {}),
        resetsAt: reset > 0 ? reset : null,
      });
    }
  }
  return windows;
}

async function hasTier(connection: ClientConnection): Promise<boolean> {
  try {
    const answer = await connection.agent.request('authenticate', { methodId: TERMINAL_LOGIN });
    return record(record(record(answer._meta)?.antigravity)?.tier) !== undefined;
  } catch {
    return false;
  }
}

// Whether a request failed for want of a sign-in: ACP's error code, which JSON-RPC leaves to servers'
// other errors too, with Antigravity's words for it.
export function isSignInError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === AUTH_REQUIRED &&
    'message' in error &&
    /authenticat/i.test(String(error.message))
  );
}
