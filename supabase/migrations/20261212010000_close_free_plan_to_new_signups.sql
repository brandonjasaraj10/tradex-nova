/*
  Close the free plan to new signups (decided 12 Dec 2026).

  Applied at deploy, right after the app change is live - not before, so
  nobody who signs up while the old site still says "free" gets refused.

  1. Top up free_plan_members with anyone who signed up since the list was
     first filled (20261212000000_free_plan_members.sql), up to this moment:
     they joined while the site still offered the free plan.
  2. has_journal_access(): people with no subscription only get into the
     journal tables if they are on that list. Members keep the free plan
     exactly as today (the free_plan_* limit triggers are unchanged);
     anyone else needs a subscription - the 14-day trial counts, it is a
     'trialing' subscription. Paying users are unaffected:
     has_active_subscription() is checked first, as before.
*/

INSERT INTO public.free_plan_members (user_id, reason)
SELECT u.id, 'signed_up_during_free_plan'
FROM auth.users u
WHERE u.created_at >= timestamptz '2026-11-10 07:42:50+00'
ON CONFLICT (user_id) DO NOTHING;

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
        SELECT 1 FROM public.free_plan_members m
        WHERE m.user_id = (SELECT auth.uid())
      )
    );
$$;

REVOKE ALL ON FUNCTION public.has_journal_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_journal_access() TO authenticated, service_role;
