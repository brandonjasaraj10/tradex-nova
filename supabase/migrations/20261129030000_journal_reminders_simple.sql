/*
  Journal reminders, simplified: a plain come-back sequence.

  Three emails after someone's last entry - day 1, day 3 and day 7 - each at
  the hour they last journaled, in their own timezone. Then nothing, until
  they write another entry, which starts it again. Any day of the week; the
  copy no longer talks about "today's trade", so a weekend send reads fine.

  Replaces the weekday-only / weekend-signup rules from the two previous
  migrations, which Brandon judged more than this needed.
*/

DROP FUNCTION IF EXISTS public.journal_reminder_candidates(int);

CREATE FUNCTION public.journal_reminder_candidates(max_rows int)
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
      coalesce((SELECT z.name FROM zones z WHERE z.name = p.timezone), 'UTC') AS zone,
      le.last_at
    FROM last_entry le
    JOIN auth.users u ON u.id = le.user_id
    LEFT JOIN user_profiles p ON p.user_id = u.id
    WHERE u.email IS NOT NULL
      AND le.last_at > now() - interval '8 days'
      AND le.last_at < now() - interval '20 hours'
  ),
  scored AS (
    SELECT
      b.*,
      (now() AT TIME ZONE b.zone) AS now_local,
      ((now() AT TIME ZONE b.zone)::date - (b.last_at AT TIME ZONE b.zone)::date) AS days_since
    FROM base b
  )
  SELECT
    s.id, s.email, s.first_name, s.now_local::date,
    CASE s.days_since WHEN 1 THEN 1 WHEN 3 THEN 2 ELSE 3 END
  FROM scored s
  WHERE s.days_since IN (1, 3, 7)
    AND extract(hour FROM s.now_local) = extract(hour FROM (s.last_at AT TIME ZONE s.zone))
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
