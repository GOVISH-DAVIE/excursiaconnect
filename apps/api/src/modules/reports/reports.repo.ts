/**
 * The reports' reads (M4.3): each selects, for one event, only the summary columns and the few record fields its
 * report counts (a source, a sector, a date), never whole records and never the whole Deal Room. The service counts
 * and groups the rows; the post-summit pack reads the opportunities whole, as it lists each one.
 */
import type { Db } from "@excursia/db";

export type AppRow = {
  id: string; type: string; status: string; mission: string | null; assignee_id: string | null; decision: string | null; readiness: string | null; ref: string | null;
  source: string | null; owner: string | null; provider_kind: string | null; pathway: string | null; challenge: boolean; sector: string | null; country: string | null;
  ask_amount: number | null; ask_currency: string | null; verification: string | null; nda: boolean; kyc_open: boolean;
  submitted_at: string | null; first_review_at: string | null; decided_at: string | null;
};
export type MatchRow = { id: string; decision: string; seeker_id: string; provider_id: string; intro: unknown };
export type MeetingRow = { id: string; status: string; room_id: string | null; table_no: number | null; start: string; seeker_id: string; provider_id: string; no_show: string | null; moved: boolean; outcome: string | null };
export type SessionRow = { id: string; start: string; cancelled: boolean; attended: number; outcomes: number };

export function createReportsRepo(db: Db) {
  return {
    applications: (eventId: string) => db.$queryRaw<AppRow[]>`
      SELECT id, type, status, mission, assignee_id, decision, readiness, ref,
        record->>'source' AS source, record->>'owner' AS owner, record->>'providerKind' AS provider_kind, record->>'pathway' AS pathway,
        coalesce(jsonb_typeof(record->'challenge') = 'object', false) AS challenge,
        record->'org'->>'sector' AS sector, record->'org'->>'country' AS country,
        (record->'ask'->>'amount')::float8 AS ask_amount, record->'ask'->>'currency' AS ask_currency,
        record->'verification'->>'state' AS verification,
        coalesce(jsonb_typeof(record->'verification'->'nda') = 'object', false) AS nda,
        coalesce(record->'verification'->>'state' = 'Verification pending', false) AS kyc_open,
        record->>'submittedAt' AS submitted_at, record->>'firstReviewAt' AS first_review_at,
        (SELECT min(d->>'at') FROM jsonb_array_elements(coalesce(record->'decisions', '[]'::jsonb)) d) AS decided_at
      FROM dr_application WHERE event_id = ${eventId}`,
    matches: (eventId: string) => db.$queryRaw<MatchRow[]>`SELECT id, decision, seeker_id, provider_id, record->'intro' AS intro FROM dr_match WHERE event_id = ${eventId}`,
    meetings: (eventId: string) => db.$queryRaw<MeetingRow[]>`
      SELECT id, status, room_id, table_no, to_char(starts_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD HH24:MI') AS start, seeker_id, provider_id,
        record->>'noShow' AS no_show, coalesce(jsonb_typeof(record->'change') = 'object', false) OR status = 'Rescheduled' AS moved, record->'outcome'->>'category' AS outcome
      FROM dr_meeting WHERE event_id = ${eventId}`,
    sessions: (eventId: string) => db.$queryRaw<SessionRow[]>`
      SELECT id, to_char(starts_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD HH24:MI') AS start, cancelled,
        jsonb_array_length(coalesce(record->'attended', '[]'::jsonb))::int AS attended, jsonb_array_length(coalesce(record->'outcomes', '[]'::jsonb))::int AS outcomes
      FROM dr_session WHERE event_id = ${eventId}`,
    /** Arrivals at the desk, per summit day. */
    arrivals: async (eventId: string) =>
      (await db.$queryRaw<{ day: string; n: number }[]>`SELECT to_char(day, 'YYYY-MM-DD') AS day, count(*)::int AS n FROM arrival WHERE event_id = ${eventId} GROUP BY day`).map((r) => ({ day: r.day, n: Number(r.n) })),
    /** The opportunities whole: few, and the conversion report and the pack read their outcomes and stage dates. */
    opportunities: (eventId: string) => db.drOpportunity.findMany({ where: { eventId }, select: { id: true, ownerId: true, stage: true, closed: true, due: true, matchId: true, record: true }, orderBy: { id: "asc" } }),
    /** Each application's organisation, for the post-summit pack only. */
    orgNames: (eventId: string) => db.$queryRaw<{ id: string; org: string }[]>`SELECT id, record->'org'->>'name' AS org FROM dr_application WHERE event_id = ${eventId}`,
    staff: (eventId: string) => db.drStaff.findMany({ where: { eventId }, select: { id: true, record: true } }),
    config: (eventId: string) => db.drConfig.findUnique({ where: { eventId }, select: { record: true, event: { select: { id: true, name: true, startDate: true, endDate: true } } } }),
  };
}
export type ReportsRepo = ReturnType<typeof createReportsRepo>;
