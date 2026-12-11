import type { ClientConnection } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import type { AccountRead } from '../../../accounts/main/source';
import {
  problemOf,
  type SignIn,
  type UsageWindow,
  type WindowSpan,
} from '../../../accounts/shared/accounts';

// Grok Build's undocumented extension methods behind its legacy /usage (ADR-0049): how it is
// signed in, which it answers from its own settings, and the plan's current period, which it reads
// from Grok's service. Checked with Grok Build 1.0.92 and 1.0.106; an answer of another shape leaves the
// sign-in unknown or the usage unread.
export const AUTH_INFO = '_x.ai/auth/info';
export const BILLING = '_x.ai/billing';

// The method by which Grok's own sign-in, `grok login`, holds the account's token.
const OWN_SIGN_IN = 'cached_token';

// ACP's error for a request that needs a sign-in.
const AUTH_REQUIRED = -32000;

const authInfo = z.object({ methodId: z.string().nullable().optional() });
// Legacy billing wraps amounts in cents. The provider omits val for a reported zero.
const wholeCents = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.int().nonnegative());
const cents = z
  .object({ val: wholeCents.default(0) })
  .nullish()
  .catch(undefined);
const percentage = z.number().nullish().catch(undefined);
const billing = z.object({
  config: z.object({
    currentPeriod: z
      .object({ type: z.string().optional(), end: z.string().nullable().optional() })
      .nullable()
      .optional(),
    creditUsagePercent: percentage,
    monthlyLimit: cents,
    used: cents,
    billingPeriodEnd: z.string().nullable().optional(),
  }),
});

const planUsage = z.object({
  status: z.literal('ok'),
  period: z.string().nullish(),
  usedPercent: percentage,
  resetsAt: z.string().nullish(),
});

// The unified CLI's account-level report, with no session id or model turn.
function planWindows(answer: unknown): UsageWindow[] | undefined {
  const parsed = planUsage.safeParse(answer);
  if (!parsed.success) return undefined;
  const { period, usedPercent, resetsAt } = parsed.data;
  const end = Date.parse(resetsAt ?? '');
  return periodWindow(spanOf(period?.toUpperCase()), usedPercent, end);
}

// How Grok is signed in: with the account its own sign-in stored, which holds the subscription, or
// otherwise with a key; signed out when it names no sign-in.
export function grokSignIn(answer: unknown): SignIn {
  const parsed = authInfo.safeParse(answer);
  if (!parsed.success) return { state: 'unknown' };
  const method = parsed.data.methodId;
  if (method == null || method === '') return { state: 'signed-out' };
  return { state: 'signed-in', method: method === OWN_SIGN_IN ? 'subscription' : 'key' };
}

// The plan's current period as a window: its span, the share of its credits used where the plan has
// included credits, and when it ends; none when the answer gives neither the share nor the end.
export function grokWindows(answer: unknown): UsageWindow[] | undefined {
  const parsed = billing.safeParse(answer);
  if (!parsed.success) return undefined;
  const {
    currentPeriod,
    creditUsagePercent,
    billingPeriodEnd,
    monthlyLimit,
    used: spent,
  } = parsed.data.config;
  const end = Date.parse(currentPeriod?.end ?? billingPeriodEnd ?? '');
  const span =
    spanOf(currentPeriod?.type) ?? (currentPeriod == null && monthlyLimit != null ? 'month' : null);
  const monthlyPercent =
    span === 'month' && spent != null && monthlyLimit != null && monthlyLimit.val > 0
      ? (100 * spent.val) / monthlyLimit.val
      : null;
  return periodWindow(span, creditUsagePercent ?? monthlyPercent, end);
}

function periodWindow(
  span: WindowSpan | null,
  percent: number | null | undefined,
  end: number,
): UsageWindow[] | undefined {
  const used = percent == null ? null : Math.min(Math.max(percent, 0), 100);
  if (used === null && Number.isNaN(end)) return undefined;
  return [
    {
      span,
      used,
      resetsAt: Number.isNaN(end) ? null : end,
    },
  ];
}

// The period's span from its type, such as USAGE_PERIOD_TYPE_WEEKLY.
function spanOf(type: string | undefined): WindowSpan | null {
  if (type === undefined) return null;
  const period = type.split('_').at(-1);
  if (period === 'DAILY') return 'day';
  if (period === 'WEEKLY') return 'week';
  if (period === 'MONTHLY') return 'month';
  return null;
}

// The account through a Grok Build process: its sign-in, and for a subscription, when asked for, its
// current period, or why it could not be read.
export async function readGrokAccount(
  connection: ClientConnection,
  withUsage: boolean,
  readPlan?: () => Promise<unknown>,
): Promise<AccountRead> {
  const signIn = grokSignIn(await connection.agent.request(AUTH_INFO, {}));
  if (!withUsage || signIn.state !== 'signed-in' || signIn.method !== 'subscription') {
    return { signIn };
  }
  let windows: UsageWindow[] | undefined;
  try {
    windows =
      readPlan === undefined
        ? grokWindows(await connection.agent.request(BILLING, {}))
        : planWindows(await readPlan());
  } catch (error) {
    return { signIn, usageProblem: problemOf(error) };
  }
  return windows === undefined
    ? { signIn, usageProblem: 'unreadable' }
    : { signIn, usage: { windows } };
}

// Whether a prompt failed for want of a sign-in.
export function isSignInError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === AUTH_REQUIRED
  );
}
