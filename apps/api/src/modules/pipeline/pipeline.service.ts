/**
 * The pipeline after the summit (backend-plan.md, M4.1; Deal Room PRD, Conversion tracking).
 *
 * - The list comes from the opportunity table's columns and the few records it names (pipeline.repo.ts). The lead
 *   and coordinators see every opportunity, review them monthly and reassign them; anyone else on the team who owns
 *   one sees their own. Oversight reads the reports instead (M4.3).
 * - One opportunity, and every change to it, goes through the Deal Room's rules (domain dealroom/conversion.ts) under
 *   the event's lock: its owner or the lead moves the stage with its evidence, records outcomes in five tiers, sets
 *   the next action, adds notes, asks either side for an update, and closes it with a reason.
 * - A participant reads the team's requests and replies from their own page: never the stage, the team's notes or the
 *   other side's replies (PRD Confidentiality, tier 4). Their reply is attached; the stage stays the owner's.
 * - After the event's conversion end date every record is read-only (PRD Conversion req. 7); the rules refuse changes.
 */
import type { MyFollowUps, OppView, OutcomeInput, PipelineRow, PipelineView } from "@excursia/contracts/pipeline";
import type { Action } from "@excursia/domain/core/reducer";
import { nairobiNow, type Actor } from "@excursia/domain/ctx";
import { SIGNED } from "@excursia/domain/dealroom/conversion";
import { OUTCOME_NEEDS, STAGE_EVIDENCE, drCan, lastActivity, oppOpen, oppOverdue, oppParties, oppStalled, participantLabel, reviewedThisMonth, staffName } from "@excursia/domain/dealroom/logic";
import type { CloseReason, DealRoomState, DrApplication, DrConfig, DrOpportunity, DrStaff, OppStage, OutcomeKind } from "@excursia/domain/dealroom/types";
import type { AppState } from "@excursia/domain/types";
import { HttpError } from "../../http/errors";
import type { Resolved } from "../auth/auth.service";
import { stateOf, type Commands } from "../dealroom/dealroom.commands";
import type { DrConfigRecord } from "../dealroom/dealroom.mapper";
import type { DealRoomRepo } from "../dealroom/dealroom.repo";
import { whereOf } from "../meetings/meetings.service";
import type { PipelineRepo } from "./pipeline.repo";

export type PipelineDeps = { repo: PipelineRepo; drRepo: DealRoomRepo; commands: Commands; now: () => Date };

/** The roles that own opportunities after the summit (domain conversion.ts, reassigning). */
const OWNER_ROLES: DrStaff["role"][] = ["Lead", "Reviewer", "Coordinator"];
const TIERS: OutcomeKind[] = ["Expression of interest", "Indicative commitment", "Signed commitment", "Approved, not disbursed", "Deployed"];
const STAGES: OppStage[] = ["Follow-up", "Diligence", "Negotiation", "Closed – won", "Closed – lost"];
const readOnly = (cfg: DrConfig, now: string) => now.slice(0, 10) > cfg.rules.conversionEnd;

/** Value at the stage it is evidenced, per currency (domain conversionValues, from the records the list read). */
function values(rows: { o: DrOpportunity; seeker?: DrApplication }[]) {
  const t: PipelineView["values"] = {};
  const add = (cur: string, k: keyof PipelineView["values"][string], n = 0) => {
    t[cur] ??= { sought: 0, promised: 0, committed: 0, received: 0 };
    t[cur][k] += n;
  };
  for (const { o, seeker } of rows) {
    if (seeker?.ask && !o.closed) add(seeker.ask.currency, "sought", seeker.ask.amount);
    for (const x of o.outcomes) {
      const k = x.kind === "Indicative commitment" ? "promised" : x.kind === "Signed commitment" || x.kind === "Approved, not disbursed" ? "committed" : x.kind === "Deployed" ? "received" : undefined;
      if (k && x.amount) add(x.currency ?? seeker?.ask?.currency ?? "USD", k, x.amount);
    }
  }
  return t;
}

export function createPipelineService({ repo, drRepo, commands, now }: PipelineDeps) {
  /**
   * Someone who may own an opportunity, and so read the pipeline: the lead, reviewers and coordinators. Operations
   * hands each one to an owner on the day; oversight reads the pipeline in the reports (M4.3).
   */
  async function member(session: Resolved, eventId: string): Promise<{ actor: Actor; staff: DrStaff }> {
    const row = await drRepo.staffForUser(session.user.id, eventId);
    if (!row) throw new HttpError("forbidden", "You're not on this event's Deal Room team.");
    const staff = row.record as unknown as DrStaff;
    if (!OWNER_ROLES.includes(staff.role)) throw new HttpError("forbidden", staff.role === "Oversight" ? "Your role, Oversight, reads the pipeline in the reports." : `Your role, ${staff.role}, doesn't own opportunities.`);
    return { actor: { kind: "staff", id: row.id }, staff };
  }
  const seesAll = (s: DrStaff) => drCan(s, "conversion");

  async function load(eventId: string) {
    const stored = await drRepo.load(eventId);
    if (!stored) throw new HttpError("not_found", "This event has no Deal Room.");
    const at = nairobiNow(now());
    const state = stateOf(eventId, stored, at);
    return { state, dr: state.dealRoom, cfg: state.dealRoom.configs[eventId], at };
  }

  function view(state: AppState, cfg: DrConfig, o: DrOpportunity, staff: DrStaff, at: string): OppView {
    const dr = state.dealRoom;
    const { seeker, provider } = oppParties(dr, o);
    const meeting = dr.meetings.find((m) => m.id === o.meetingId);
    const who = (a: DrApplication | undefined) => ({ id: a?.id ?? "", org: a?.org.name ?? "Unknown", person: a?.contact?.name ?? null, label: a ? participantLabel(a) : "", country: a?.org.country ?? "" });
    const name = (by: string) => (by === seeker?.id ? seeker.org.name : by === provider?.id ? provider.org.name : staffName(dr, by));
    const locked = readOnly(cfg, at);
    const conv = seesAll(staff);
    return {
      id: o.id,
      event: { id: o.eventId, now: at, conversionEnd: cfg.rules.conversionEnd, readOnly: locked },
      seeker: { ...who(seeker), ask: seeker?.ask ? { amount: seeker.ask.amount, currency: seeker.ask.currency, instrument: seeker.ask.instrument } : null },
      provider: who(provider),
      owner: { id: o.owner, name: staffName(dr, o.owner) },
      meeting: meeting ? { start: meeting.start, where: whereOf(state, cfg, meeting), outcome: meeting.outcome?.category ?? null } : null,
      stage: o.stage,
      closed: o.closed ? { reason: o.closed.reason, note: o.closed.note, by: staffName(dr, o.closed.by), at: o.closed.at } : null,
      stages: STAGES.map((s) => ({ stage: s, at: o.stageDates[s] ?? null, evidence: o.stageEvidence?.[s] ?? null, needs: STAGE_EVIDENCE[s] })),
      nextAction: o.nextAction,
      due: o.due || null,
      overdue: oppOverdue(o, at),
      outcomes: o.outcomes.map((x) => ({ id: x.id, kind: x.kind, amount: x.amount ?? null, currency: x.currency ?? null, instrument: x.instrument ?? null, date: x.date, evidence: x.evidence, by: staffName(dr, x.by), at: x.at })),
      updates: o.updates.map((u) => ({ id: u.id, from: u.from, who: u.from === "owner" ? staffName(dr, u.by) : name(u.by), text: u.text, at: u.at })),
      requests: o.requests.map((r) => ({ to: r.to, at: r.at, answeredAt: r.answeredAt ?? null })),
      reviews: o.reviews.map((r) => ({ month: r.month, by: staffName(dr, r.by), at: r.at, note: r.note })),
      history: o.history.map((h) => ({ at: h.at, who: name(h.by), what: h.what })),
      tiers: TIERS.map((k) => ({ kind: k, needs: OUTCOME_NEEDS[k], signed: SIGNED.includes(k) })),
      owners: dr.staff.filter((s) => s.eventId === o.eventId && s.active && OWNER_ROLES.includes(s.role)).map((s) => ({ id: s.id, name: s.name, role: s.role })),
      can: {
        work: !locked && staff.active && (staff.role === "Lead" || staff.id === o.owner),
        reassign: !locked && conv && oppOpen(o),
        review: !locked && conv && oppOpen(o) && !reviewedThisMonth(o, at),
      },
    };
  }

  /** One opportunity this person may read: any of them for the lead and coordinators, their own for an owner. */
  async function readable(session: Resolved, eventId: string, oppId: string) {
    const m = await member(session, eventId);
    const l = await load(eventId);
    const o = l.dr.opportunities.find((x) => x.id === oppId && x.eventId === eventId);
    if (!o || (!seesAll(m.staff) && o.owner !== m.staff.id)) throw new HttpError("not_found", "No such opportunity in your pipeline.");
    return { ...m, ...l, o };
  }

  /** A change through the rules, under the lock; answers with the opportunity's new view. */
  async function change(session: Resolved, eventId: string, oppId: string, ip: string | null, build: (o: DrOpportunity) => Action[]): Promise<OppView> {
    const { actor, staff } = await readable(session, eventId, oppId);
    const state = await commands.run({
      eventId,
      actor,
      userId: session.user.id,
      ip,
      owned: (s) => {
        if (!s.dealRoom.opportunities.some((x) => x.id === oppId && x.eventId === eventId)) throw new HttpError("not_found", "No such opportunity.");
      },
      actions: (s) => build(s.dealRoom.opportunities.find((x) => x.id === oppId)!),
    });
    const at = nairobiNow(now());
    return view(state, state.dealRoom.configs[eventId], state.dealRoom.opportunities.find((x) => x.id === oppId)!, staff, at);
  }

  /* ----- the participant ----- */

  async function participantOf(session: Resolved, slug: string) {
    if (session.user.kind !== "participant" || !session.user.email) throw new HttpError("forbidden", "Follow-ups open from a participant's account. Sign in with the email you applied with.");
    const e = await repo.eventBySlug(slug);
    if (!e) throw new HttpError("not_found", "This event has no Deal Room.");
    return { e, ids: new Set(await repo.appIdsOf(e.id, session.user.email.toLowerCase())) };
  }

  function mine(dr: DealRoomState, ids: Set<string>, o: DrOpportunity) {
    const { seeker, provider } = oppParties(dr, o);
    const side: "seeker" | "provider" | null = seeker && ids.has(seeker.id) ? "seeker" : provider && ids.has(provider.id) ? "provider" : null;
    return side ? { side, app: (side === "seeker" ? seeker : provider)!, other: (side === "seeker" ? provider : seeker) } : null;
  }

  return {
    /** The list: from the table's columns and the records it names, not the whole Deal Room. */
    async list(session: Resolved, eventId: string, want: "mine" | "all" | undefined): Promise<PipelineView> {
      const { staff } = await member(session, eventId);
      const all = seesAll(staff) && want !== "mine";
      const [rows, cfgRow, staffRows] = await Promise.all([repo.opportunities(eventId, all ? null : staff.id), repo.config(eventId), repo.staff(eventId)]);
      if (!cfgRow) throw new HttpError("not_found", "This event has no Deal Room.");
      const cfg = (cfgRow.record as unknown as DrConfigRecord).config;
      const matches = await repo.matches([...new Set(rows.map((r) => r.matchId))]);
      const apps = new Map((await repo.applications([...new Set(matches.flatMap((m) => [m.seekerId, m.providerId]))])).map((a) => [a.id, a.record as unknown as DrApplication]));
      const byMatch = new Map(matches.map((m) => [m.id, m]));
      const names = new Map(staffRows.map((s) => [s.id, (s.record as unknown as DrStaff).name]));
      const at = nairobiNow(now());
      const read = rows.map((r) => {
        const o = r.record as unknown as DrOpportunity;
        const m = byMatch.get(r.matchId);
        return { r, o, seeker: m ? apps.get(m.seekerId) : undefined, provider: m ? apps.get(m.providerId) : undefined };
      });
      const list: PipelineRow[] = read.map(({ r, o, seeker, provider }) => ({
        id: r.id,
        seeker: { id: seeker?.id ?? "", org: seeker?.org.name ?? "Unknown" },
        provider: { id: provider?.id ?? "", org: provider?.org.name ?? "Unknown" },
        owner: { id: r.ownerId, name: names.get(r.ownerId) ?? r.ownerId },
        stage: r.stage as OppStage,
        nextAction: o.nextAction,
        due: r.due ? r.due.toISOString().slice(0, 10) : null,
        overdue: oppOverdue(o, at),
        stalled: oppStalled(o, at),
        lastActivity: lastActivity(o),
        reviewedThisMonth: reviewedThisMonth(o, at),
        waitingOn: [...new Set(o.requests.filter((q) => !q.answeredAt).map((q) => q.to))],
        tier: [...o.outcomes].sort((a, b) => TIERS.indexOf(a.kind) - TIERS.indexOf(b.kind)).pop()?.kind ?? null,
      }));
      const open = read.filter(({ o }) => oppOpen(o));
      return {
        event: { id: eventId, name: cfgRow.event.name, now: at, conversionEnd: cfg.rules.conversionEnd, readOnly: readOnly(cfg, at) },
        scope: all ? "all" : "mine",
        rows: list,
        counts: {
          open: open.length,
          byStage: Object.fromEntries(STAGES.map((s) => [s, list.filter((x) => x.stage === s).length])) as PipelineView["counts"]["byStage"],
          overdue: list.filter((x) => x.overdue).length,
          stalled: list.filter((x) => x.stalled).length,
          unreviewed: open.filter(({ o }) => !reviewedThisMonth(o, at)).length,
        },
        values: values(read),
        can: { all: seesAll(staff), review: seesAll(staff) && !readOnly(cfg, at) },
      };
    },

    async get(session: Resolved, eventId: string, oppId: string): Promise<OppView> {
      const { state, cfg, o, staff, at } = await readable(session, eventId, oppId);
      return view(state, cfg, o, staff, at);
    },

    stage: (s: Resolved, eventId: string, oppId: string, stage: OppStage, evidence: string, ip: string | null) => change(s, eventId, oppId, ip, () => [{ type: "dr/oppStage", oppId, stage, evidence }]),
    outcome: (s: Resolved, eventId: string, oppId: string, input: OutcomeInput, ip: string | null) =>
      change(s, eventId, oppId, ip, () => [{ type: "dr/oppOutcome", oppId, outcome: { kind: input.kind, date: input.date, evidence: input.evidence, amount: input.amount, currency: input.currency, instrument: input.instrument } }]),
    next: (s: Resolved, eventId: string, oppId: string, nextAction: string, due: string, ip: string | null) => change(s, eventId, oppId, ip, () => [{ type: "dr/oppNext", oppId, nextAction, due }]),
    note: (s: Resolved, eventId: string, oppId: string, text: string, ip: string | null) => change(s, eventId, oppId, ip, () => [{ type: "dr/oppNote", oppId, text }]),
    close: (s: Resolved, eventId: string, oppId: string, reason: CloseReason, note: string, ip: string | null) =>
      change(s, eventId, oppId, ip, () => [{ type: "dr/oppClose", oppId, reason, note }]),
    request: (s: Resolved, eventId: string, oppId: string, to: ("seeker" | "provider")[], ip: string | null) => change(s, eventId, oppId, ip, () => [{ type: "dr/oppRequest", oppId, to }]),
    reassign: (s: Resolved, eventId: string, oppId: string, owner: string, reason: string, ip: string | null) => change(s, eventId, oppId, ip, () => [{ type: "dr/oppReassign", oppId, owner, reason }]),

    /** The monthly review: the lead or a coordinator marks open opportunities reviewed for this month, logged on each. */
    async review(session: Resolved, eventId: string, oppIds: string[], note: string, ip: string | null): Promise<{ reviewed: number }> {
      const { actor, staff } = await member(session, eventId);
      if (!seesAll(staff)) throw new HttpError("forbidden", "Only the lead and coordinators review the pipeline.");
      let reviewed = 0;
      await commands.run({
        eventId,
        actor,
        userId: session.user.id,
        ip,
        actions: (s) => {
          const at = nairobiNow(now());
          const due = s.dealRoom.opportunities.filter((o) => oppIds.includes(o.id) && o.eventId === eventId && oppOpen(o) && !reviewedThisMonth(o, at)).map((o) => o.id);
          reviewed = due.length;
          if (!due.length) throw new HttpError("conflict", "Every one chosen is already reviewed this month, or closed.");
          return [{ type: "dr/oppReview", oppIds: due, note }];
        },
      });
      return { reviewed };
    },

    /** The participant's follow-ups: what the team asked of their side, and what they sent. */
    async myFollowUps(session: Resolved, slug: string): Promise<MyFollowUps> {
      const { e, ids } = await participantOf(session, slug);
      const { dr, cfg, at } = await load(e.id);
      const items = dr.opportunities.filter((o) => o.eventId === e.id).flatMap((o) => {
        const me = mine(dr, ids, o);
        if (!me) return [];
        const meeting = dr.meetings.find((m) => m.id === o.meetingId);
        return [
          {
            id: o.id,
            appId: me.app.id,
            with: me.other?.org.name ?? "your match",
            met: meeting?.start ?? null,
            open: oppOpen(o),
            requests: o.requests.filter((r) => r.to === me.side).map((r) => ({ at: r.at, answeredAt: r.answeredAt ?? null })).reverse(),
            sent: o.updates.filter((u) => u.from === me.side).map((u) => ({ at: u.at, text: u.text })),
          },
        ];
      });
      return { event: { name: e.name, slug: e.slug, readOnly: readOnly(cfg, at) }, items };
    },

    /** A participant's update on one follow-up: attached to the record, and the owner is told (PRD Conversion req. 6). */
    async reply(session: Resolved, slug: string, oppId: string, text: string, ip: string | null): Promise<MyFollowUps> {
      const { e, ids } = await participantOf(session, slug);
      const { dr } = await load(e.id);
      const o = dr.opportunities.find((x) => x.id === oppId && x.eventId === e.id);
      const me = o && mine(dr, ids, o);
      if (!o || !me) throw new HttpError("not_found", "No such follow-up.");
      await commands.run({ eventId: e.id, actor: { kind: "applicant", appId: me.app.id }, userId: session.user.id, ip, actions: () => [{ type: "dr/oppReply", oppId, side: me.side, text }] });
      return this.myFollowUps(session, slug);
    },
  };
}
export type PipelineService = ReturnType<typeof createPipelineService>;
