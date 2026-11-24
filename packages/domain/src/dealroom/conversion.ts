/**
 * Cut 3: what happens to an opportunity after the summit (PRD Conversion tracking). The rules live in
 * `applyStep`, which both staff actions and the seeded timeline go through, so neither can skip one.
 */
import { no, type Ctx } from "../ctx";
import type { AppState } from "../types";
import { CLOSE_REASONS, OPEN_STAGES, staffOf, drCan, oppOpen, oppOverdue, oppParties, staffName } from "./logic";
import type { CloseReason, DealRoomState, DrDocument, DrOpportunity, DrOppOutcome, DrScriptStep, OppStage, OutcomeKind } from "./types";
import { followUpsLink, leadOf, send, withDr } from "./util";

/** The tiers that rest on a signed document: a signed commitment, financing approved but not disbursed, and deployed. */
export const SIGNED: OutcomeKind[] = ["Signed commitment", "Approved, not disbursed", "Deployed"];
const TIER_WORDS: Record<OutcomeKind, string> = {
  "Expression of interest": "an expression of interest",
  "Indicative commitment": "an indicative commitment",
  "Signed commitment": "a signed commitment",
  "Approved, not disbursed": "financing approved, not disbursed",
  Deployed: "capital deployed or a contract implemented",
};

export type DrConvAction =
  | { type: "dr/oppStage"; oppId: string; stage: OppStage; evidence: string }
  | { type: "dr/oppOutcome"; oppId: string; outcome: Omit<DrOppOutcome, "id" | "by" | "at"> }
  | { type: "dr/oppNext"; oppId: string; nextAction: string; due: string }
  | { type: "dr/oppNote"; oppId: string; text: string; doc?: DrDocument }
  | { type: "dr/oppClose"; oppId: string; reason: CloseReason; note: string }
  | { type: "dr/oppReassign"; oppId: string; owner: string; reason: string }
  | { type: "dr/oppReview"; oppIds: string[]; note: string }
  | { type: "dr/oppRequest"; oppId: string; to: ("seeker" | "provider")[] }
  | { type: "dr/oppReply"; oppId: string; side: "seeker" | "provider"; text: string; doc?: DrDocument }
  | { type: "dr/retention"; eventId: string; months: number; reason: string }
  /* the server's scheduled jobs after the summit (M4.2): each runs once for its period, from the worker */
  | { type: "dr/weeklyDigest"; eventId: string; week: string }
  | { type: "dr/monthlyReport"; eventId: string; month: string }
  | { type: "dr/overdueNotice"; oppId: string }
  | { type: "dr/archive"; eventId: string };

/** The scheduled jobs' actions: only the system runs them. */
export const JOB_ACTIONS = new Set<string>(["dr/weeklyDigest", "dr/monthlyReport", "dr/overdueNotice", "dr/archive"]);
type JobAction = Extract<DrConvAction, { type: "dr/weeklyDigest" | "dr/monthlyReport" | "dr/overdueNotice" | "dr/archive" }>;
const isJob = (a: DrConvAction): a is JobAction => JOB_ACTIONS.has(a.type);

/* ---------- when each job is due (M4.2): pure, so the worker and the rules agree ---------- */

/** Jobs go at this time of day, Nairobi time: the weekly digest on Mondays, the monthly report on the 1st. */
export const JOBS_AT = "08:00";
const addDays = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The week whose digest is due now: the Monday of the latest Monday 08:00 that has passed, after the summit's last day
 * and up to the conversion end. Only the latest: a worker that was down sends one digest, not one per missed week.
 */
export function digestWeek(eventEnd: string, conversionEnd: string, now: string): string | undefined {
  const today = now.slice(0, 10);
  let monday = today;
  while (new Date(`${monday}T12:00:00Z`).getUTCDay() !== 1) monday = addDays(monday, -1);
  if (`${monday} ${JOBS_AT}` > now) monday = addDays(monday, -7);
  return monday > eventEnd && monday <= conversionEnd ? monday : undefined;
}

/**
 * The month whose report is due now: on the 1st at 08:00, the month just ended, once the summit is over and while
 * tracking runs, and once more on the 1st after the conversion end for its last month (PRD Reporting req. 4).
 */
export function reportMonth(eventEnd: string, conversionEnd: string, now: string): string | undefined {
  const thisFirst = `${now.slice(0, 7)}-01`;
  const sentOn = `${thisFirst} ${JOBS_AT}` <= now ? thisFirst : `${monthOf(now, -1)}-01`;
  const month = monthOf(sentOn, -1);
  return sentOn > eventEnd && month >= eventEnd.slice(0, 7) && month <= conversionEnd.slice(0, 7) ? month : undefined;
}
/** The month `n` months from the one `d` falls in, as "YYYY-MM". */
const monthOf = (d: string, n: number) => {
  const x = new Date(`${d.slice(0, 7)}-15T12:00:00Z`);
  x.setUTCMonth(x.getUTCMonth() + n);
  return x.toISOString().slice(0, 7);
};

/** Open opportunities whose next action has passed and whose owner hasn't been told for that date, from 08:00 on. */
export const overdueToTell = (dr: DealRoomState, eventId: string, now: string) =>
  now.slice(11, 16) < JOBS_AT ? [] : dr.opportunities.filter((o) => o.eventId === eventId && oppOverdue(o, now) && o.overdueTold !== o.due);

/** Whether tracking has ended and the Deal Room is still open: it is archived the day after the conversion end. */
export const archiveDue = (dr: DealRoomState, eventId: string, now: string) => !dr.archivedAt && !!dr.configs[eventId] && now.slice(0, 10) > dr.configs[eventId].rules.conversionEnd;

const MONTH = (ym: string) => new Date(ym + "-15T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

function patchOpp(dr: DealRoomState, id: string, fn: (o: DrOpportunity) => DrOpportunity): DealRoomState {
  return { ...dr, opportunities: dr.opportunities.map((o) => (o.id === id ? fn(o) : o)) };
}

/** A message stamped at the moment it was due, not the moment the clock was moved past it. */
function sendAt(ctx: Ctx, dr: DealRoomState, at: string, eventId: string, to: string, subject: string, link: string) {
  return send({ ...ctx, now: at }, dr, eventId, to, subject, link, "Email");
}

/** Why a rule refuses this change to an opportunity, or undefined when it may be made (M4.1: every refusal says why). */
export function stepRefusal(dr: DealRoomState, o: DrOpportunity, step: DrScriptStep, at: string): string | undefined {
  const day = at.slice(0, 10);
  const closedWhy = o.closed ? "This opportunity is closed" : o.stage === "Closed – won" ? "This opportunity is won and closed" : undefined;
  switch (step.kind) {
    case "stage":
      if (closedWhy) return closedWhy;
      if (step.stage === o.stage) return `It is already at ${o.stage}`;
      if (![...OPEN_STAGES, "Closed – won"].includes(step.stage)) return "Close it with a reason instead";
      if ((step.stage === "Diligence" || step.stage === "Negotiation") && !step.evidence.trim()) return step.stage === "Diligence" ? "Diligence needs its evidence: a note or the counterparty's data request" : "Negotiation needs its evidence: a term sheet or written proposal";
      if (step.stage === "Closed – won" && !o.outcomes.some((x) => SIGNED.includes(x.kind))) return "Won needs a signed commitment recorded as an outcome first";
      return undefined;
    case "outcome": {
      const x = step.outcome;
      if (o.closed) return "This opportunity is closed";
      if (!x.date) return "Give the date of the outcome";
      if (x.date > day) return "An outcome can't be dated in the future";
      if (!x.evidence.trim()) return "Say what evidences it";
      if (SIGNED.includes(x.kind) && (!x.amount || x.amount <= 0 || !x.currency)) return `${x.kind} needs an amount and a currency`;
      if (x.kind === "Signed commitment" && !x.instrument) return "A signed commitment names its pathway: debt, equity or another instrument";
      return undefined;
    }
    case "update":
      return step.text.trim() ? undefined : "Write the update";
    case "next":
      if (closedWhy) return closedWhy;
      if (!step.nextAction.trim()) return "Say what the next action is";
      if (!step.due) return "Give the next action a due date";
      if (step.due < day) return "The due date has passed: choose today or later";
      return undefined;
    case "close":
      if (closedWhy) return closedWhy;
      if (!CLOSE_REASONS.includes(step.reason)) return "Choose a close reason";
      if (!step.note.trim()) return "Add a note on why it closed";
      return undefined;
    case "review":
      if (closedWhy) return closedWhy;
      if (o.reviews.some((r) => r.month === at.slice(0, 7))) return "Already reviewed this month";
      return undefined;
    case "request":
      if (closedWhy) return closedWhy;
      if (!oppParties(dr, o)[step.to]) return `This opportunity has no ${step.to}`;
      return undefined;
  }
}

/** One change to an opportunity, or null when a rule refuses it (`stepRefusal` says why). */
export function applyStep(ctx: Ctx, dr: DealRoomState, o: DrOpportunity, step: DrScriptStep, by: string, at: string): DealRoomState | null {
  if (stepRefusal(dr, o, step, at)) return null;
  const day = at.slice(0, 10);
  const log = (x: DrOpportunity, what: string) => ({ ...x, history: [...x.history, { at, by, what }] });
  switch (step.kind) {
    case "stage": {
      if (!oppOpen(o) || step.stage === o.stage || ![...OPEN_STAGES, "Closed – won"].includes(step.stage)) return null;
      if ((step.stage === "Diligence" || step.stage === "Negotiation") && !step.evidence.trim()) return null;
      // won means a signed commitment is on the record; a promise is not enough
      if (step.stage === "Closed – won" && !o.outcomes.some((x) => SIGNED.includes(x.kind))) return null;
      const evidence = step.stage === "Closed – won" ? step.evidence.trim() || "Signed commitment on the record" : step.evidence.trim();
      return patchOpp(dr, o.id, (x) => log({ ...x, stage: step.stage, stageDates: { ...x.stageDates, [step.stage]: at }, stageEvidence: { ...x.stageEvidence, [step.stage]: evidence } }, `Moved to ${step.stage}${evidence ? `: ${evidence}` : ""}`));
    }
    case "outcome": {
      const x = step.outcome;
      if (o.closed || !x.date || x.date > day || !x.evidence.trim()) return null;
      // a signed commitment and what follows it carry an amount; a signed one names its pathway
      if (SIGNED.includes(x.kind) && (!x.amount || x.amount <= 0 || !x.currency)) return null;
      if (x.kind === "Signed commitment" && !x.instrument) return null;
      const what = TIER_WORDS[x.kind];
      return patchOpp(dr, o.id, (y) => log({ ...y, outcomes: [...y.outcomes, { ...x, evidence: x.evidence.trim(), id: ctx.newId("oo"), by, at }] }, `Recorded ${what}, dated ${x.date}`));
    }
    case "update": {
      if (!step.text.trim()) return null;
      let answered = false;
      return patchOpp(dr, o.id, (y) => ({
        ...y,
        updates: [...y.updates, { id: ctx.newId("up"), from: step.from, text: step.text.trim(), at, by, doc: step.doc }],
        // a participant's reply answers the oldest request still open for their side
        requests: y.requests.map((r) => (!answered && step.from !== "owner" && r.to === step.from && !r.answeredAt ? ((answered = true), { ...r, answeredAt: at }) : r)),
      }));
    }
    case "next": {
      if (!oppOpen(o) || !step.nextAction.trim() || !step.due || step.due < day) return null;
      return patchOpp(dr, o.id, (y) => log({ ...y, nextAction: step.nextAction.trim(), due: step.due }, `Next action: ${step.nextAction.trim()}, due ${step.due}`));
    }
    case "close": {
      if (!oppOpen(o) || !CLOSE_REASONS.includes(step.reason) || !step.note.trim()) return null;
      return patchOpp(dr, o.id, (y) => log({ ...y, stage: "Closed – lost", stageDates: { ...y.stageDates, "Closed – lost": at }, closed: { reason: step.reason, note: step.note.trim(), by, at } }, `Closed, lost: ${step.reason}`));
    }
    case "review": {
      const month = at.slice(0, 7);
      if (!oppOpen(o) || o.reviews.some((r) => r.month === month)) return null;
      return patchOpp(dr, o.id, (y) => log({ ...y, reviews: [...y.reviews, { month, by, at, note: step.note.trim() }] }, `Reviewed for ${MONTH(month)}`));
    }
    case "request": {
      if (!oppOpen(o)) return null;
      const app = oppParties(dr, o)[step.to];
      if (!app) return null;
      const next = patchOpp(dr, o.id, (y) => log({ ...y, requests: [...y.requests, { id: ctx.newId("rq"), to: step.to, at, by }] }, `Status update requested from the ${step.to}`));
      return sendAt(ctx, next, at, o.eventId, app.id, `The Deal Room team asks for an update, ${new Date(day + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`, followUpsLink(app.id));
    }
  }
}

export function drConvReducer(state: AppState, action: DrConvAction, ctx: Ctx): AppState {
  const dr = state.dealRoom;
  const at = ctx.now;
  const me = staffOf(dr, ctx.actor);

  // the scheduled jobs (M4.2): the worker runs each once for its period, under the event's lock
  if (isJob(action)) {
    if (ctx.actor?.kind !== "system") return no(ctx, state, "Scheduled jobs are run by the system");
    if (action.type === "dr/overdueNotice") {
      const o = dr.opportunities.find((x) => x.id === action.oppId);
      if (!o) return no(ctx, state, "No such opportunity");
      if (!overdueToTell(dr, o.eventId, at).some((x) => x.id === o.id)) return no(ctx, state, "Nothing overdue to tell");
      const { seeker, provider } = oppParties(dr, o);
      let next = patchOpp(dr, o.id, (y) => ({ ...y, overdueTold: y.due }));
      next = send(ctx, next, o.eventId, o.owner, `A next action is overdue: ${seeker?.org.name ?? "a seeker"} with ${provider?.org.name ?? "a provider"}, due ${o.due}`, `/dealroom/opportunities/${o.id}`, "Email");
      return withDr(state, next);
    }
    const c = dr.configs[action.eventId];
    const ev = state.events.find((e) => e.id === c?.eventId);
    if (!c || !ev) return no(ctx, state, "No Deal Room for this event");
    const open = dr.opportunities.filter((o) => o.eventId === c.eventId && oppOpen(o));
    if (action.type === "dr/weeklyDigest") {
      if (digestWeek(ev.endDate, c.rules.conversionEnd, at) !== action.week) return no(ctx, state, "This week's digest isn't due");
      const owners = [...new Set(open.map((o) => o.owner))];
      if (!owners.length) return no(ctx, state, "No open opportunity to digest");
      let next = dr;
      for (const owner of owners) {
        const mine = open.filter((o) => o.owner === owner);
        const late = mine.filter((o) => oppOverdue(o, at)).length;
        next = send(ctx, next, c.eventId, owner, `Weekly digest, ${Number(action.week.slice(8))} ${MONTH(action.week.slice(0, 7)).split(" ")[0]}: ${mine.length} open opportunit${mine.length === 1 ? "y" : "ies"}, ${late} overdue`, "/dealroom/opportunities", "Email");
      }
      return withDr(state, next);
    }
    if (action.type === "dr/monthlyReport") {
      if (reportMonth(ev.endDate, c.rules.conversionEnd, at) !== action.month) return no(ctx, state, "This month's report isn't due");
      const all = dr.opportunities.filter((o) => o.eventId === c.eventId);
      const won = all.filter((o) => o.stage === "Closed – won").length;
      const lost = all.filter((o) => o.closed).length;
      const late = open.filter((o) => oppOverdue(o, at)).length;
      const subject = `Monthly conversion report, ${MONTH(action.month)}: ${open.length} open (${late} overdue), ${won} won, ${lost} lost. Review the open ones for ${MONTH(at.slice(0, 7))}`;
      return withDr(state, send(ctx, dr, c.eventId, leadOf(dr, c.eventId), subject, "/dealroom/opportunities", "Email"));
    }
    // the archive: tracking ended; the Deal Room becomes read-only and the post-summit pack goes to the lead (DA-8)
    if (!archiveDue(dr, c.eventId, at)) return no(ctx, state, dr.archivedAt ? "The Deal Room is archived already" : "Tracking hasn't ended yet");
    const archivedAt = `${c.rules.conversionEnd} 23:59`;
    const what = `Archived at the conversion end: tracking ended on ${c.rules.conversionEnd}, ${open.length} opportunit${open.length === 1 ? "y" : "ies"} still open`;
    let next: DealRoomState = { ...dr, archivedAt, adminLog: [{ at, by: "system", what }, ...dr.adminLog] };
    next = send(ctx, next, c.eventId, leadOf(next, c.eventId), "The Deal Room is archived: the post-summit pack is ready", "/dealroom/opportunities?tab=Export", "Email");
    return withDr(state, next);
  }

  if (action.type === "dr/retention") {
    // documents are deleted retentionMonths after the conversion end, unless the lead extends it with a reason (PRD)
    const c = dr.configs[action.eventId];
    if (!c) return no(ctx, state, "No Deal Room for this event");
    if (me?.role !== "Lead" || !me.active) return no(ctx, state, "Only the lead can extend document retention");
    if (!Number.isInteger(action.months) || action.months < 1 || action.months > 24) return no(ctx, state, "Extend by 1 to 24 months at a time");
    if (!action.reason.trim()) return no(ctx, state, "An extension needs a reason");
    const what = `Document retention extended by ${action.months} months: ${action.reason.trim()}`;
    return withDr(state, { ...dr, configs: { ...dr.configs, [c.eventId]: { ...c, rules: { ...c.rules, retentionMonths: c.rules.retentionMonths + action.months }, log: [...c.log, { at, by: me!.id, what }] } }, adminLog: [{ at, by: me!.id, what }, ...dr.adminLog] });
  }

  // tracking ends on the event's conversion end date: the records are then read-only, and exportable (PRD Conversion req. 7)
  const ended = (eventId: string) => {
    const end = dr.configs[eventId]?.rules.conversionEnd;
    return end && at.slice(0, 10) > end ? `Tracking ended on ${end}: the records are read-only` : undefined;
  };

  if (action.type === "dr/oppReview") {
    if (!drCan(me, "conversion")) return no(ctx, state, "Only the lead and coordinators review the pipeline");
    let next = dr;
    let why: string | undefined;
    for (const id of action.oppIds) {
      const o = next.opportunities.find((x) => x.id === id);
      if (!o) continue;
      why = ended(o.eventId) ?? stepRefusal(next, o, { kind: "review", note: action.note }, at);
      const r = !why && applyStep(ctx, next, o, { kind: "review", note: action.note }, me!.id, at);
      if (r) next = r;
    }
    return next === dr ? no(ctx, state, why ?? "Nothing to review") : withDr(state, next);
  }

  const o = dr.opportunities.find((x) => x.id === action.oppId);
  if (!o) return no(ctx, state, "No such opportunity");
  const end = ended(o.eventId);
  if (end) return no(ctx, state, end);
  const refuse = (step: DrScriptStep) => stepRefusal(dr, o, step, at);

  // participants answer a status request from their portal; the owner keeps the stage (PRD Conversion req. 6)
  if (action.type === "dr/oppReply") {
    const app = oppParties(dr, o)[action.side];
    if (!app) return no(ctx, state, `This opportunity has no ${action.side}`);
    // only that side's own account answers for it
    if (ctx.actor && !(ctx.actor.kind === "applicant" && ctx.actor.appId === app.id)) return no(ctx, state, "You can answer only for your own organisation");
    const step = { kind: "update" as const, from: action.side, text: action.text, doc: action.doc };
    const why = refuse(step);
    if (why) return no(ctx, state, why);
    let next = applyStep(ctx, dr, o, step, app.id, at)!;
    next = send(ctx, next, o.eventId, o.owner, `A participant sent an update on an opportunity you own`, `/dealroom/opportunities/${o.id}`, "Email");
    return withDr(state, next);
  }

  // the owner works the record; the lead can work any of them
  if (!me?.active) return no(ctx, state, "Only the Deal Room team works the pipeline");
  const works = me.role === "Lead" || me.id === o.owner;
  if (!works && action.type !== "dr/oppReassign") return no(ctx, state, "Only its owner or the lead works this opportunity");

  const step: DrScriptStep | null =
    action.type === "dr/oppStage" ? { kind: "stage", stage: action.stage, evidence: action.evidence }
    : action.type === "dr/oppOutcome" ? { kind: "outcome", outcome: action.outcome }
    : action.type === "dr/oppNext" ? { kind: "next", nextAction: action.nextAction, due: action.due }
    : action.type === "dr/oppNote" ? { kind: "update", from: "owner", text: action.text, doc: action.doc }
    : action.type === "dr/oppClose" ? { kind: "close", reason: action.reason, note: action.note }
    : null;
  if (step) {
    const why = refuse(step);
    if (why) return no(ctx, state, why);
  }

  let next: DealRoomState | null = null;
  switch (action.type) {
    case "dr/oppStage":
      next = applyStep(ctx, dr, o, { kind: "stage", stage: action.stage, evidence: action.evidence }, me!.id, at);
      break;
    case "dr/oppOutcome":
      next = applyStep(ctx, dr, o, { kind: "outcome", outcome: action.outcome }, me!.id, at);
      break;
    case "dr/oppNext":
      next = applyStep(ctx, dr, o, { kind: "next", nextAction: action.nextAction, due: action.due }, me!.id, at);
      break;
    case "dr/oppNote":
      next = applyStep(ctx, dr, o, { kind: "update", from: "owner", text: action.text, doc: action.doc }, me!.id, at);
      break;
    case "dr/oppClose":
      next = applyStep(ctx, dr, o, { kind: "close", reason: action.reason, note: action.note }, me!.id, at);
      break;
    case "dr/oppRequest": {
      if (!action.to.length) return no(ctx, state, "Choose who to ask");
      for (const to of action.to) {
        const why = refuse({ kind: "request", to });
        if (why) return no(ctx, state, why);
      }
      next = dr;
      for (const to of action.to) next = applyStep(ctx, next, next.opportunities.find((x) => x.id === o.id)!, { kind: "request", to }, me!.id, at) ?? next;
      break;
    }
    case "dr/oppReassign": {
      if (!drCan(me, "conversion")) return no(ctx, state, "Only the lead and coordinators reassign an opportunity");
      if (!oppOpen(o)) return no(ctx, state, "This opportunity is closed");
      // an owner works the record for months: the lead, a reviewer or a coordinator; not operations, never oversight
      const to = dr.staff.find((s) => s.id === action.owner && s.active && s.role !== "Operations" && s.role !== "Oversight");
      if (!to) return no(ctx, state, "Choose someone on the team who can own it");
      if (to.id === o.owner) return no(ctx, state, `${to.name} already owns it`);
      if (!action.reason.trim()) return no(ctx, state, "Say why it is reassigned");
      next = patchOpp(dr, o.id, (y) => ({ ...y, owner: to.id, history: [...y.history, { at, by: me!.id, what: `Reassigned from ${staffName(dr, o.owner)} to ${to.name}: ${action.reason.trim()}` }] }));
      next = send(ctx, next, o.eventId, to.id, "A Deal Room opportunity is reassigned to you", `/dealroom/opportunities/${o.id}`, "Email");
      break;
    }
  }
  return next ? withDr(state, next) : no(ctx, state, "This change wasn't made");
}

/**
 * Moving the clock from `from` to `to`: the seeded timeline plays its steps in order, each owner gets the
 * weekly digest for the last Monday passed, and the lead gets a conversion report for each month that ended.
 */
export function playForward(ctx: Ctx, dr: DealRoomState, events: AppState["events"], from: string, to: string): DealRoomState {
  const script = dr.script ?? [];
  const now = script.filter((s) => s.at > from && s.at <= to).sort((a, b) => a.at.localeCompare(b.at));
  let next: DealRoomState = { ...dr, script: script.filter((s) => !(s.at > from && s.at <= to)) };
  for (const s of now) {
    const o = next.opportunities.find((x) => x.id === s.oppId);
    const r = o && applyStep(ctx, next, o, s.step, s.by, s.at);
    if (r) next = r;
  }
  let sent = false;
  for (const c of Object.values(next.configs)) {
    const ev = events.find((e) => e.id === c.eventId);
    if (!ev) continue;
    const start = ev.endDate > from.slice(0, 10) ? ev.endDate : from.slice(0, 10);
    const end = c.rules.conversionEnd < to.slice(0, 10) ? c.rules.conversionEnd : to.slice(0, 10);
    // weekly: Monday 08:00; only the latest digest is worth sending once the clock has moved past several
    let monday: string | undefined;
    for (let d = new Date(start + "T12:00:00Z"); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      const stamp = `${iso} 08:00`;
      if (d.getUTCDay() === 1 && stamp > from && stamp <= to) monday = iso;
      // monthly: the first of each month after the summit, for the month that just ended (PRD Reporting req. 4)
      if (iso.endsWith("-01") && stamp > from && stamp <= to && iso > ev.endDate) {
        const prev = new Date(iso + "T12:00:00Z");
        prev.setUTCMonth(prev.getUTCMonth() - 1);
        next = sendAt(ctx, next, stamp, c.eventId, leadOf(next, c.eventId), `Monthly conversion report, ${MONTH(prev.toISOString().slice(0, 7))}`, "/dealroom/reports?tab=Conversion");
        sent = true;
      }
    }
    if (monday) {
      const owners = [...new Set(next.opportunities.filter((o) => o.eventId === c.eventId && oppOpen(o)).map((o) => o.owner))];
      for (const owner of owners) {
        const mine = next.opportunities.filter((o) => o.owner === owner && oppOpen(o));
        const late = mine.filter((o) => oppOverdue(o, `${monday} 08:00`)).length;
        next = sendAt(ctx, next, `${monday} 08:00`, c.eventId, owner, `Weekly digest, ${Number(monday.slice(8))} ${MONTH(monday.slice(0, 7)).split(" ")[0]}: ${mine.length} open opportunities, ${late} overdue`, "/dealroom/opportunities");
        sent = true;
      }
    }
  }
  return sent ? { ...next, outbox: [...next.outbox].sort((a, b) => b.at.localeCompare(a.at)) } : next;
}
