/*
  Journal reminders: one weekend email for brand-new accounts.

  Regular reminders stay Monday to Friday - since the free plan launched, 29
  of 30 signups trade forex or futures, which are shut most of the weekend.

  But the first entry is written during onboarding, and about 1 in 5 people
  sign up on a Saturday or Sunday. Weekdays-only meant someone who signed up
  on Saturday heard nothing until Monday, missing the day after signup, which
  is the one that decides whether they come back. So the FIRST reminder may
  go out at a weekend if the account is under 3 days old; it uses weekend copy
  (plan Monday, rather than log today's trade). Everyone else keeps weekdays.
*/

DROP FUNCTION IF EXISTS public.journal_reminder_candidates(int);

CREATE FUNCTION public.journal_reminder_candidates(max_rows int)
RETURNS TABLE (
  id uuid,
  email text,
  first_name text,
  local_date date,
  reminder_number int,
  is_weekend boolean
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
      u.created_at AS signed_up_at,
      nullif(trim(p.first_name), '')::text AS first_name,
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
  SELECT
    s.id, s.email, s.first_name, s.now_local::date, s.sent_since_entry + 1,
    extract(isodow FROM s.now_local) >= 6
  FROM scored s
  WHERE (
      extract(isodow FROM s.now_local) BETWEEN 1 AND 5
      OR (s.sent_since_entry = 0 AND s.signed_up_at > now() - interval '3 days')
    )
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
