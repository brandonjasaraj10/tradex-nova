import { createClient } from 'npm:@supabase/supabase-js@2';

/*
  Journal reminders. Called every hour by pg_cron (migration
  20261129010000_journal_reminders), authenticated with the same X-Cron-Secret
  as the other scheduled jobs. Who gets one, and when, is decided in SQL by
  journal_reminder_candidates: 1, 3 and 7 days after their last entry, at the
  hour they last journaled.

  Three emails:
  1. Day 1 - keep it going, with the 30-second ask.
  2. Day 3 - permission to have missed days; guilt is what makes people quit.
  3. Day 7 - "I'll stop reminding you". Saying the reminders will stop is the
     best-performing reactivation message Duolingo has published, and it
     keeps us from nagging someone who has moved on. Journaling again
     restarts the sequence.

  Operationally the same as send-abandon-email: off unless
  internal_config.journal_reminders_enabled is 'true' (otherwise a dry run),
  checks the suppression list (in SQL), records each send BEFORE sending so a
  crash can never double-send, and carries a one-click unsubscribe.
*/

const SITE = 'https://www.tradexnova.com';
const FROM = 'TradeX <noreply@tradexnova.com>';
const PER_RUN_CAP = 200;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-cron-secret',
};

type Candidate = { id: string; email: string; first_name: string | null; local_date: string; reminder_number: number };

function usableName(raw: string | null): string | null {
  const name = (raw ?? '').trim();
  if (!name || name.length > 20 || name.includes('@')) return null;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

type Copy = { subject: string; heading: string; lines: string[]; cta: string };

export function copyFor(n: number, rawName: string | null): Copy {
  const name = usableName(rawName);
  if (n >= 3) {
    return {
      subject: "I'll stop reminding you",
      heading: 'This is the last reminder for now',
      lines: [
        "It's been a week since your last entry, so I'll stop sending these.",
        'Your journal is still there whenever you want it. Write one entry and you will hear from me again.',
      ],
      cta: 'Open my journal',
    };
  }
  if (n === 2) {
    return {
      subject: 'One line is enough to pick it back up',
      heading: 'Missed a few days? That is normal.',
      lines: [
        'The habit is built on the days you come back, not on never missing one.',
        'Say one thing about your last session - even "sat on my hands" - and Nova writes it up.',
      ],
      cta: 'Write an entry',
    };
  }
  return {
    subject: name ? `${name}, keep it going` : 'Keep it going',
    heading: 'Thirty seconds for your next entry',
    lines: [
      'Say what you traded and how it felt, and Nova organises it for you.',
      'No trades? Write that down too. The days you sit out count.',
    ],
    cta: 'Write an entry',
  };
}

export function buildHtml(copy: Copy, unsubscribeUrl: string): string {
  const paragraphs = copy.lines
    .map((l) => `<p style="margin:0 0 16px 0;font-size:15px;line-height:1.65;color:#8b8b8b;">${escapeHtml(l)}</p>`)
    .join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="dark">
  <meta name="supported-color-schemes" content="dark">
</head>
<body bgcolor="#000000" style="margin:0;padding:0;background-color:#000000;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#000000" style="background-color:#000000;">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;">
          <tr>
            <td>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#0A0A0A" style="background-color:#0A0A0A;border:1px solid #1f1f1f;border-radius:14px;">
                <tr>
                  <td style="padding:32px 28px;">
                    <h1 style="margin:0 0 16px 0;font-size:20px;font-weight:700;color:#ffffff;letter-spacing:-0.3px;">${escapeHtml(copy.heading)}</h1>
                    ${paragraphs}
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:8px;">
                      <tr>
                        <td bgcolor="#ffffff" style="background-color:#ffffff;border-radius:999px;">
                          <a href="${SITE}/journal" style="display:inline-block;padding:13px 28px;font-size:15px;font-weight:600;color:#000000;text-decoration:none;">${escapeHtml(copy.cta)}</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:22px 8px 0 8px;">
              <p style="margin:0;font-size:12px;line-height:1.6;color:#555555;">
                You get these because you journal in TradeX. Three at most, then they stop.<br>
                <a href="${unsubscribeUrl}" style="color:#777777;">Unsubscribe</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const cronSecret = Deno.env.get('CRON_SECRET');
  if (!cronSecret || req.headers.get('X-Cron-Secret') !== cronSecret) return json(401, { error: 'Unauthorized' });

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  );

  /*
    Test mode: { "test_user_id": "<uuid>" } sends all three emails, marked
    [TEST], to that account's own address. Nothing is recorded, so it never
    affects the real sequence. Same secret as the cron, so it is internal-only.
  */
  const body = await req.json().catch(() => ({}));
  if (typeof body?.test_user_id === 'string') {
    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    if (!resendApiKey) return json(500, { error: 'RESEND_API_KEY not configured' });
    const { data: u } = await supabase.auth.admin.getUserById(body.test_user_id);
    const to = u?.user?.email;
    if (!to) return json(404, { error: 'no such user' });
    const { data: prof } = await supabase.from('user_profiles').select('first_name').eq('user_id', body.test_user_id).maybeSingle();
    const results: number[] = [];
    for (const n of [1, 2, 3]) {
      const copy = copyFor(n, prof?.first_name ?? null);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: FROM,
          to: [to],
          subject: `[TEST ${n}/3] ${copy.subject}`,
          html: buildHtml(copy, `${SITE}`),
        }),
      });
      results.push(res.status);
    }
    return json(200, { test: true, statuses: results });
  }

  const { data: flag } = await supabase
    .from('internal_config')
    .select('value')
    .eq('key', 'journal_reminders_enabled')
    .maybeSingle();
  const enabled = flag?.value === 'true';
  const dryRun = !enabled || new URL(req.url).searchParams.get('dry_run') === '1';

  const { data: rows, error } = await supabase.rpc('journal_reminder_candidates', { max_rows: PER_RUN_CAP });
  if (error) {
    console.error('candidate lookup failed:', error);
    return json(500, { error: error.message });
  }
  const candidates = (rows ?? []) as Candidate[];

  if (dryRun) {
    return json(200, {
      dry_run: true,
      enabled,
      would_send: candidates.length,
      by_number: candidates.reduce((acc: Record<string, number>, c) => {
        acc[c.reminder_number] = (acc[c.reminder_number] ?? 0) + 1;
        return acc;
      }, {}),
    });
  }

  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  if (!resendApiKey) return json(500, { error: 'RESEND_API_KEY not configured' });

  let sent = 0;
  const failures: string[] = [];

  for (const person of candidates) {
    /* Recorded first: the unique (user_id, local_date) row means a crash or a
       second run can never send the same person two reminders in a day. */
    const { data: record, error: recordError } = await supabase
      .from('journal_reminder_emails')
      .insert({ user_id: person.id, local_date: person.local_date, reminder_number: person.reminder_number })
      .select('unsubscribe_token')
      .single();
    if (recordError || !record) {
      failures.push(`record ${person.id}: ${recordError?.message}`);
      continue;
    }

    const unsubscribeUrl = `${Deno.env.get('SUPABASE_URL')}/functions/v1/email-unsubscribe?token=${record.unsubscribe_token}`;
    const copy = copyFor(person.reminder_number, person.first_name);

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: FROM,
          to: [person.email],
          subject: copy.subject,
          html: buildHtml(copy, unsubscribeUrl),
          headers: {
            'List-Unsubscribe': `<${unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        }),
      });
      if (!res.ok) {
        failures.push(`send ${person.id}: ${res.status} ${await res.text()}`);
        continue;
      }
      sent += 1;
    } catch (err) {
      failures.push(`send ${person.id}: ${(err as Error).message}`);
    }
  }

  if (failures.length) console.error('journal reminder failures:', failures);
  return json(200, { sent, attempted: candidates.length, failed: failures.length });
});
