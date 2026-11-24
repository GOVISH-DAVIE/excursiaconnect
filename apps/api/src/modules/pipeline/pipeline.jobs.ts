/**
 * The scheduled jobs after the summit (backend-plan.md, M4.2), one round a minute from the worker, for every event
 * whose summit has ended:
 *
 * - weekly digest: Mondays at 08:00, each owner of open opportunities gets theirs;
 * - monthly report and review: on the 1st at 08:00, the lead gets the month just ended and the review to do;
 * - overdue actions: an owner is told once when a next action passes its date, from 08:00;
 * - archive: the day after the conversion end the Deal Room becomes read-only and the post-summit pack goes to the lead.
 *
 * Each goes through the rules under the event's lock (domain dealroom/conversion.ts), and its run is written to the
 * job log in the same transaction, keyed by job, event and period: a second run for the same period is impossible,
 * however many workers or rounds there are. Document deletion at retention (files.service.ts) is logged here too.
 */
import type { Db } from "@excursia/db";
import { archiveDue, digestWeek, overdueToTell, reportMonth } from "@excursia/domain/dealroom/conversion";
import { nairobiNow } from "@excursia/domain/ctx";
import { oppOpen } from "@excursia/domain/dealroom/logic";
import type { Action } from "@excursia/domain/core/reducer";
import { HttpError } from "../../http/errors";
import { DuplicateJob, createCommands, stateOf } from "../dealroom/dealroom.commands";
import { createDealRoomRepo, type JobRow } from "../dealroom/dealroom.repo";

export type JobsDone = { digests: number; reports: number; overdue: number; archived: number };

/** A run that did nothing to record in the Deal Room (nothing open to digest, say), or a job counted through the day. */
export async function logJob(db: Db, row: JobRow, add = false): Promise<boolean> {
  if (add)
    return (
      (await db.$executeRaw`INSERT INTO job_run (job, scope, period, count, summary, ran_at) VALUES (${row.job}, ${row.scope}, ${row.period}, ${row.count}, ${row.summary}, ${row.ranAt})
        ON CONFLICT (job, scope, period) DO UPDATE SET count = job_run.count + EXCLUDED.count, summary = EXCLUDED.summary, ran_at = EXCLUDED.ran_at`) === 1
    );
  return (await db.$executeRaw`INSERT INTO job_run (job, scope, period, count, summary, ran_at) VALUES (${row.job}, ${row.scope}, ${row.period}, ${row.count}, ${row.summary}, ${row.ranAt}) ON CONFLICT (job, scope, period) DO NOTHING`) === 1;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const monthName = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

export function conversionJobs({ db, now, log = console }: { db: Db; now: () => Date; log?: Pick<Console, "error"> }) {
  const repo = createDealRoomRepo(db);
  const commands = createCommands({ repo, now });
  const ran = (job: string, scope: string, period: string) => db.jobRun.findUnique({ where: { job_scope_period: { job, scope, period } }, select: { id: true } });

  /** One job through the rules, logged with it; false when it already ran for that period or the rules found it not due. */
  async function run(eventId: string, actions: Action[], job: JobRow): Promise<boolean> {
    try {
      await commands.run({ eventId, actor: { kind: "system" }, userId: null, ip: null, actions: () => actions, job: () => job });
      return true;
    } catch (e) {
      if (e instanceof DuplicateJob) return false;
      if (e instanceof HttpError && e.code === "conflict") return false;
      throw e;
    }
  }

  return async function round(): Promise<JobsDone> {
    const done: JobsDone = { digests: 0, reports: 0, overdue: 0, archived: 0 };
    const at = nairobiNow(now());
    const today = new Date(`${at.slice(0, 10)}T00:00:00Z`);
    // the events whose summit is over and still have a Deal Room
    const events = await db.event.findMany({ where: { drConfig: { isNot: null }, endDate: { lt: today } }, select: { id: true, endDate: true } });
    for (const ev of events) {
      try {
        const stored = await repo.load(ev.id);
        if (!stored) continue;
        const dr = stateOf(ev.id, stored, at).dealRoom;
        const cfg = dr.configs[ev.id];
        if (!cfg) continue;
        const end = ev.endDate.toISOString().slice(0, 10);
        const open = dr.opportunities.filter((o) => o.eventId === ev.id && oppOpen(o));

        // the monthly report first: the last one goes even after the archive
        const month = reportMonth(end, cfg.rules.conversionEnd, at);
        if (month && !(await ran("monthly_report", ev.id, month))) {
          const summary = `Monthly report for ${monthName(month)} to the lead: ${plural(open.length, "open opportunity", "open opportunities")} to review`;
          if (await run(ev.id, [{ type: "dr/monthlyReport", eventId: ev.id, month }], { job: "monthly_report", scope: ev.id, period: month, count: 1, summary, ranAt: now() })) done.reports++;
        }
        if (dr.archivedAt) continue;

        if (archiveDue(dr, ev.id, at)) {
          const summary = `Archived the day after the conversion end (${cfg.rules.conversionEnd}) with ${plural(open.length, "opportunity", "opportunities")} still open; the post-summit pack went to the lead`;
          if (await run(ev.id, [{ type: "dr/archive", eventId: ev.id }], { job: "archive", scope: ev.id, period: "once", count: 1, summary, ranAt: now() })) done.archived++;
          continue;
        }

        const week = digestWeek(end, cfg.rules.conversionEnd, at);
        if (week && !(await ran("weekly_digest", ev.id, week))) {
          const owners = new Set(open.map((o) => o.owner)).size;
          const row = { job: "weekly_digest", scope: ev.id, period: week, count: owners, summary: owners ? `Weekly digest to ${plural(owners, "owner")} of ${plural(open.length, "open opportunity", "open opportunities")}` : "No open opportunity: no digest to send", ranAt: now() };
          if (owners ? await run(ev.id, [{ type: "dr/weeklyDigest", eventId: ev.id, week }], row) : await logJob(db, row)) done.digests += owners;
        }

        // each owner is told once per next action, the first round from 08:00 after its date passed
        const late = overdueToTell(dr, ev.id, at);
        if (late.length) {
          try {
            await commands.run({ eventId: ev.id, actor: { kind: "system" }, userId: null, ip: null, actions: (s) => overdueToTell(s.dealRoom, ev.id, at).map((o) => ({ type: "dr/overdueNotice", oppId: o.id }) as Action) });
            await logJob(db, { job: "overdue_actions", scope: ev.id, period: at.slice(0, 10), count: late.length, summary: `Owners told of ${plural(late.length, "overdue next action")}`, ranAt: now() }, true);
            done.overdue += late.length;
          } catch (e) {
            if (!(e instanceof HttpError && e.code === "conflict")) throw e;
          }
        }
      } catch (e) {
        log.error(`[jobs] ${ev.id} failed: ${(e as Error).message}`);
      }
    }
    return done;
  };
}
