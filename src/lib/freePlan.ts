import { supabase } from './supabase';
import { FREE_PLAN_OFFERED } from './featureFlags';

/*
  Whether this person actually got the free plan before it closed to new
  signups, and so keeps it (see free_plan_members). Only asked for people
  with no subscription; paying users never reach this.

  On any error the answer is "not a member", which shows the price screen -
  the database refuses them anyway, so pretending otherwise would only give
  them an app that cannot load its data.
*/
export async function fetchFreePlanMembership(userId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from('free_plan_members')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return !!data;
  } catch (error) {
    console.error('Error checking free plan membership:', error);
    return false;
  }
}

/*
  Free plan helpers shared by the screens that hit a limit.

  The database is what enforces the limits (see the free_plan_* functions);
  these only turn its refusals into something a person can read.
*/

export const FREE_ENTRY_LIMIT = 5;
export const FREE_VOICE_LIMIT = 3;
export const FREE_SCREENSHOT_LIMIT = 2;

const MESSAGES: Record<string, string> = {
  free_plan_entry_limit:
    "That's your 5 free entries this week. Your writing is still here. They reset Sunday night, or start your free trial for unlimited.",
  free_plan_screenshot_limit:
    'Free entries hold 2 screenshots. Start your free trial to add more.',
  free_plan_account_limit:
    'The free plan has 1 account. Start your free trial to add more.',
};

/* The friendly message for a free plan refusal, or null if the error is something else. */
export function freePlanMessage(err: unknown): string | null {
  const text = err instanceof Error
    ? err.message
    : typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message: unknown }).message)
      : String(err ?? '');
  for (const [code, message] of Object.entries(MESSAGES)) {
    if (text.includes(code)) return message;
  }
  return null;
}

/*
  Whether this person already chose "Continue free" on the upgrade screen, so
  it is offered once rather than on every visit. Per browser, which is fine:
  seeing the offer again on a new device costs one tap.
*/
const continuedKey = (userId: string) => `tradex.freePlan.continued.${userId}`;

export function hasContinuedFree(userId: string): boolean {
  try {
    return localStorage.getItem(continuedKey(userId)) === '1';
  } catch {
    return false;
  }
}

export function markContinuedFree(userId: string) {
  try {
    localStorage.setItem(continuedKey(userId), '1');
  } catch {
    /* storage unavailable: they'll see the offer once more next time */
  }
}

/*
  What a free user sees when they reach for a Pro feature that has no screen
  of its own to veil - a second account, a statement import. An offer with a
  way out, not an error.
*/
export type UpgradePromptKind = 'accounts' | 'import';

export const UPGRADE_PROMPTS: Record<UpgradePromptKind, { title: string; message: string }> = {
  accounts: {
    title: 'Track more accounts with Pro',
    message: 'The free plan covers 1 trading account. Start 14 days free to add more, or delete your current one in Settings to swap it.',
  },
  import: {
    title: 'Import trades with Pro',
    message: 'Importing your broker statement is part of Pro. Start 14 days free, or keep logging trades by hand for free.',
  },
};

/*
  The front door. With the free plan offered, everyone joins free - no card - and
  the trial moves to the upgrade buttons (locked sections, limits, plans
  screen). With it off, the site keeps saying what is true today: a 14-day
  trial with a card. One place, so no page can promise the other one.
*/
export const SIGNUP_CTA = FREE_PLAN_OFFERED ? 'Start free' : 'Start journaling';
export const SIGNUP_SUBLINE = FREE_PLAN_OFFERED
  ? 'Free to start \u00b7 No card needed'
  : '14 days free \u00b7 Cancel in two clicks';
