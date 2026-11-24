/**
 * Sending what is in the outbox (M1.4). A message holds only the action and its date, never private data (PRD
 * Notifications); the email around it is written here: a greeting, the message, and a link to where it is acted
 * on, on this site. Links are written for who gets them: an applicant's go to their application on the event's
 * apply page, staff's to the workspace, an organiser's or Algotech's to the page the message names.
 *
 * Retries: 1, 5, 15, 60 and 240 minutes after a failure, then "failed", visible on the messages screen.
 */
import type { Mailer } from "../../mail/mailer";
import type { Claimed, OutboxRepo, Recipient } from "./outbox.repo";

const BACKOFF_MIN = [1, 5, 15, 60, 240];

/** Where the link in the email points, on the web app. */
export function linkFor(web: string, r: Recipient, link: string): string {
  if (r.kind === "applicant") {
    // the badge's own page (M2.1) and the introductions (M3.1); every other message goes to the application
    if (/[?&]badge=1/.test(link) && r.slug) return `${web}/e/${r.slug}/badge`;
    // an introduction to answer, or the other side's answer to one (M3.1)
    if (/[?&]intros=1/.test(link) && r.slug) return `${web}/e/${r.slug}/deal-room/introductions`;
    // the business's teaser, approved for the directory (M3.1)
    if (/[?&]profile=1/.test(link) && r.slug) return `${web}/e/${r.slug}/deal-room/teaser`;
    // a meeting to confirm, move or add to a calendar, and the reminders before it (M3.2)
    // a meeting, or a session's invitation, move or cancellation: both are on the participant's schedule (M3.2, M3.3)
    if (/[?&](meetings=1|tab=Programme)\b/.test(link) && r.slug) return `${web}/e/${r.slug}/deal-room/meetings`;
    // the team asks for an update on a follow-up after the summit (M4.1)
    if (/[?&]followups=1\b/.test(link) && r.slug) return `${web}/e/${r.slug}/deal-room/follow-ups`;
    const apply = r.slug ? `/e/${r.slug}/deal-room/apply` : "/signin";
    return `${web}${apply}${link.includes("invite=") && r.invite ? `?invite=${encodeURIComponent(r.invite)}` : ""}`;
  }
  if (r.kind === "staff") {
    const app = /\/dealroom\/applications\/(dr_[a-z0-9_]+)/.exec(link)?.[1];
    if (app) return `${web}/team/applications/${app}`;
    // one pair, the queue of expressions of interest, or matching itself (M3.1)
    const match = /\/dealroom\/matches\/(mx_[a-z0-9_]+)/.exec(link)?.[1];
    if (match) return `${web}/team/matching/${match}`;
    if (/\/dealroom\/matching\?tab=interest\b/.test(link)) return `${web}/team/matching?tab=interest`;
    if (/\/dealroom\/(matching|matches)\b/.test(link)) return `${web}/team/matching`;
    // the schedule, or the moves both parties agreed, waiting for the team (M3.2)
    if (/\/dealroom\/meetings\?tab=Changes\b/.test(link)) return `${web}/team/meetings?tab=changes`;
    if (/\/dealroom\/meetings\b/.test(link)) return `${web}/team/meetings`;
    if (/\/dealroom\/sessions\b/.test(link)) return `${web}/team/sessions`;
    // the evening's report, and the live board (M3.4)
    const report = /\/dealroom\/reports\?day=(\d{4}-\d{2}-\d{2})/.exec(link)?.[1];
    if (report) return `${web}/team/live?tab=closeout&day=${report}`;
    if (/\/dealroom\/live\b/.test(link)) return `${web}/team/live`;
    // one opportunity, or the pipeline: a participant's update, a reassignment, the weekly digest (M4.1)
    // the archive's post-summit pack, and the monthly conversion report (M4.2, M4.3)
    if (/\/dealroom\/opportunities\?tab=Export\b/.test(link)) return `${web}/team/reports`;
    if (/\/dealroom\/reports\?tab=Conversion\b/.test(link)) return `${web}/team/reports?report=conversion`;
    const opp = /\/dealroom\/opportunities\/(op_[a-z0-9_]+)/.exec(link)?.[1];
    if (opp) return `${web}/team/pipeline/${opp}`;
    if (/\/dealroom\/opportunities\b/.test(link)) return `${web}/team/pipeline`;
    return `${web}/team`;
  }
  return `${web}${link.startsWith("/") ? link : "/team"}`;
}

/** The email for one message. */
export function render(web: string, r: Recipient, m: Pick<Claimed, "subject" | "link">) {
  const first = r.name.trim().split(/\s+/)[0];
  const from = r.eventName ? (r.kind === "user" ? r.eventName : `${r.eventName} Deal Room`) : "ExcursiaConnect";
  const why =
    r.kind === "applicant"
      ? "You get this because you applied to this Deal Room."
      : r.kind === "staff"
        ? "You get this because you are on this Deal Room's team."
        : "You get this because of your account on ExcursiaConnect.";
  const subject = r.eventName && r.kind !== "user" ? `${m.subject} · ${r.eventName}` : m.subject;
  const text = [
    first ? `Hello ${first},` : "Hello,",
    "",
    `${m.subject.replace(/[.:]$/, "")}.`,
    "",
    `Open it here: ${linkFor(web, r, m.link)}`,
    "",
    "The details are on the page, not in this email.",
    "",
    `${from}, on ExcursiaConnect`,
    why,
  ].join("\n");
  return { subject, text };
}

export function createOutboxService({ repo, mailer, web, log = console.log }: { repo: OutboxRepo; mailer: Mailer; web: string; log?: (line: string) => void }) {
  return {
    /** Sends one batch; answers how many went, how many will be retried, and how many failed for good. */
    async drain(batch = 20) {
      await repo.requeueStuck();
      const claimed = await repo.claim(batch);
      const tally = { sent: 0, retrying: 0, failed: 0 };
      for (const m of claimed) {
        const r = await repo.recipient(m.recipient, m.eventId);
        if (!r) {
          // nobody to send to (an old demo id, a revoked staff member): retrying won't change that
          await repo.failed(m.id);
          tally.failed++;
          log(`[outbox] ${m.id}: no address for ${m.recipient}; marked failed`);
          continue;
        }
        try {
          const out = await mailer.send({ to: r.email, ...render(web, r, m) });
          await repo.sent(m.id, (out && out.id) || null);
          tally.sent++;
        } catch (e) {
          const wait = BACKOFF_MIN[m.attempts - 1];
          if (wait === undefined) {
            await repo.failed(m.id);
            tally.failed++;
          } else {
            await repo.retryAt(m.id, new Date(Date.now() + wait * 60_000));
            tally.retrying++;
          }
          log(`[outbox] ${m.id}: attempt ${m.attempts} failed (${(e as Error).message})${wait === undefined ? "; gave up" : `; again in ${wait} min`}`);
        }
      }
      return { ...tally, claimed: claimed.length };
    },
  };
}
export type OutboxService = ReturnType<typeof createOutboxService>;
