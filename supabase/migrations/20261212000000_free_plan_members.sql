/*
  Who keeps the free plan once it closes to new signups (decided 12 Dec 2026).

  Additive: a new table that nothing in the live app reads yet. Safe to apply
  while the change is still on its branch. The rule that uses it
  (has_journal_access) changes on merge day, in
  20261212010000_close_free_plan_to_new_signups.sql.

  Members are the people who actually got the free plan:
    1. everyone who signed up after it launched (10 Nov 2026, 07:42 UTC), and
    2. older accounts with no paid plan who have been journaling on it since
       then (they came back and used it).
  Older accounts that never used it are not members: they joined under the
  trial and go back to the trial. Paying users are unaffected either way -
  their access comes from has_active_subscription(), not this table.

  The merge-day migration tops this list up with anyone who signs up between
  now and the deploy.
*/

CREATE TABLE IF NOT EXISTS public.free_plan_members (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('signed_up_during_free_plan', 'used_free_plan')),
  added_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.free_plan_members ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.free_plan_members FROM anon, authenticated;
GRANT SELECT ON public.free_plan_members TO authenticated;

DROP POLICY IF EXISTS "Members can see their own row" ON public.free_plan_members;
CREATE POLICY "Members can see their own row"
  ON public.free_plan_members FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

INSERT INTO public.free_plan_members (user_id, reason)
SELECT u.id, 'signed_up_during_free_plan'
FROM auth.users u
WHERE u.created_at >= timestamptz '2026-11-10 07:42:50+00'
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO public.free_plan_members (user_id, reason)
SELECT DISTINCT je.user_id, 'used_free_plan'
FROM public.journal_entries je
JOIN auth.users u ON u.id = je.user_id
WHERE u.created_at < timestamptz '2026-11-10 07:42:50+00'
  AND je.created_at >= timestamptz '2026-11-10 07:42:50+00'
  AND NOT EXISTS (
    SELECT 1 FROM public.subscriptions s
    WHERE s.user_id = je.user_id AND s.status IN ('active', 'trialing')
  )
ON CONFLICT (user_id) DO NOTHING;
