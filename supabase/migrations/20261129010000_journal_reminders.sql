/*
  Journal reminders: an email at the time of day someone usually journals,
  on a weekday they have not journaled yet.

  Why: since the free plan launched, 24 of 30 new signups wrote a first entry
  and none came back on a later day. Nothing reminds them to.

  The time: nobody is asked for a clock time at signup (only minutes a day),
  so this copies Duolingo's default - remind at the hour they last journaled,
  in their own timezone. That is the time they have shown they actually have.

  The rules (journal_reminder_candidates):
  - at least one real entry, the latest 20 hours to 30 days old;
  - it is now that same hour in their timezone, on a Monday to Friday
    (markets are shut at weekends, so a Friday entry is followed up Monday);
  - not already reminded today, and fewer than 3 reminders since their last
    entry - the third says so and is the last until they journal again;
  - not on the shared email suppression list.

  Sent hourly by send-journal-reminders, behind the journal_reminders_enabled
  switch in internal_config (off until turned on). Each send is recorded first,
  with its own unsubscribe token, so nobody is ever emailed twice for a day.

  Undo: SELECT cron.unschedule('send-journal-reminders');
*/

CREATE TABLE IF NOT EXISTS public.journal_reminder_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  local_date date NOT NULL,
  reminder_number int NOT NULL,
  unsubscribe_token uuid NOT NULL DEFAULT gen_random_uuid(),
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, local_date)
);

CREATE INDEX IF NOT EXISTS journal_reminder_emails_user_sent
  ON public.journal_reminder_emails (user_id, sent_at);
CREATE UNIQUE INDEX IF NOT EXISTS journal_reminder_emails_token
  ON public.journal_reminder_emails (unsubscribe_token);

/* Only the service role (the edge function) touches it. */
ALTER TABLE public.journal_reminder_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.journal_reminder_emails FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.journal_reminder_candidates(max_rows int)
RETURNS TABLE (
  id uuid,
  email text,
  first_name text,
  local_date date,
  reminder_number int
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $$
  WITH zones AS (
    SELECT name FROM pg_timezone_names
  ),
  last_entry AS (
    SELECT j.user_id, max(j.created_at) AS last_at
    FROM journal_entries j
    WHERE NOT coalesce(j.is_tour_demo, false)
    GROUP BY j.user_id
  ),
  base AS (
    SELECT
      u.id,
      u.email::text AS email,
      nullif(trim(p.first_name), '')::text AS first_name,
      /* An unrecognised timezone would make the whole query fail; fall back to UTC. */
      coalesce((SELECT z.name FROM zones z WHERE z.name = p.timezone), 'UTC') AS zone,
      le.last_at
    FROM last_entry le
    JOIN auth.users u ON u.id = le.user_id
    LEFT JOIN user_profiles p ON p.user_id = u.id
    WHERE u.email IS NOT NULL
      AND le.last_at > now() - interval '30 days'
      AND le.last_at < now() - interval '20 hours'
  ),
  scored AS (
    SELECT
      b.*,
      (now() AT TIME ZONE b.zone) AS now_local,
      (SELECT count(*) FROM journal_reminder_emails r
        WHERE r.user_id = b.id AND r.sent_at > b.last_at)::int AS sent_since_entry
    FROM base b
  )
  SELECT s.id, s.email, s.first_name, s.now_local::date, s.sent_since_entry + 1
  FROM scored s
  WHERE extract(isodow FROM s.now_local) BETWEEN 1 AND 5
    AND extract(hour FROM s.now_local) = extract(hour FROM (s.last_at AT TIME ZONE s.zone))
    AND s.sent_since_entry < 3
    AND NOT EXISTS (
      SELECT 1 FROM journal_reminder_emails r
      WHERE r.user_id = s.id AND r.local_date = s.now_local::date
    )
    AND NOT EXISTS (
      SELECT 1 FROM email_suppressions x
      WHERE x.user_id = s.id OR lower(x.email) = lower(s.email)
    )
  ORDER BY s.last_at DESC
  LIMIT max_rows;
$$;

REVOKE ALL ON FUNCTION public.journal_reminder_candidates(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_reminder_candidates(int) TO service_role;

/* The switch. Off until it is deliberately turned on. */
INSERT INTO public.internal_config (key, value)
VALUES ('journal_reminders_enabled', 'false')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.trigger_journal_reminders()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_secret text;
BEGIN
  SELECT value INTO v_secret FROM internal_config WHERE key = 'cron_secret';
  IF v_secret IS NULL THEN
    RAISE WARNING 'cron_secret not found in internal_config - skipping journal reminders';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := 'https://irtlwmpcfzjrlrxicxbk.supabase.co/functions/v1/send-journal-reminders',
    headers := jsonb_build_object('X-Cron-Secret', v_secret, 'Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trigger_journal_reminders() FROM PUBLIC, anon, authenticated;

/* Every hour, a few minutes past, so it lands in each person's journaling hour. */
SELECT cron.schedule('send-journal-reminders', '7 * * * *', 'SELECT public.trigger_journal_reminders();');
