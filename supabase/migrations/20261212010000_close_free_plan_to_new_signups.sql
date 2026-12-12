/*
  Close the free plan to new signups (decided 12 Dec 2026).

  NOT APPLIED WHILE ON THE BRANCH. This changes an existing live function, so
  it is applied on merge day only, together with the app change, and only
  after an explicit go-ahead.

  Before: has_journal_access() let anyone signed in into the journal tables
  (20261107020000_free_plan_open_app.sql), with the free_plan_* triggers
  enforcing the weekly limits for people without a subscription.

  After: the same, except people with no subscription only get in if their
  account was created before the cut-off. Everyone who joined while the free
  plan was open keeps it exactly as it is today; anyone newer needs a
  subscription (the 14-day trial counts - it is a 'trialing' subscription).

  The cut-off MUST equal FREE_PLAN_CLOSED_AT in src/lib/featureFlags.ts. Set
  both to the deploy time on merge day.
*/

CREATE OR REPLACE FUNCTION public.has_journal_access()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND (
      public.has_active_subscription()
      OR EXISTS (
        SELECT 1
        FROM auth.users u
        WHERE u.id = (SELECT auth.uid())
          AND u.created_at < timestamptz '2026-12-19 00:00:00+00'
      )
    );
$$;

REVOKE ALL ON FUNCTION public.has_journal_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_journal_access() TO authenticated, service_role;
