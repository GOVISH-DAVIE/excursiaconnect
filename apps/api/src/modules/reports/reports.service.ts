/**
 * The Deal Room's reports (backend-plan.md, M4.3; Deal Room PRD, Reporting). Each report is one table: rows by a
 * breakdown the PRD lists (mission, pathway, reviewer, sector, ticket band, day, room, owner, month), columns by the
 * measures of that area, and a total. The rows come from reports.repo.ts (summary columns and a few record fields);
 * the counting reuses the rules' own definitions (qualified, roleOf, matchStage, oppOpen), so a report and the screens
 * behind it never disagree.
 *
 * Who reads what (PRD Reporting req. 5): reviewers the application reports and matchmaking; operations the meetings
 * and the summit days; coordinators matchmaking, meetings and conversion; the lead all of them and the post-summit
 * pack; oversight every report, which are figures only, but not the pack, which names each organisation.
 */
import type { ReportKey, ReportTable, ReportsIndex } from "@excursia/contracts/reports";
import { nairobiNow } from "@excursia/domain/ctx";
import { row as csvRow } from "@excursia/domain/csv";
import { ROLE_LABEL, lastActivity, matchStage, medianDays, oppOpen, oppOverdue, roleOf, ticketBand } from "@excursia/domain/dealroom/logic";
import type { DrApplication, DrConfig, DrMatch, DrOpportunity, DrStaff } from "@excursia/domain/dealroom/types";
import { HttpError } from "../../http/errors";
import type { Resolved } from "../auth/auth.service";
import type { DrConfigRecord } from "../dealroom/dealroom.mapper";
import type { DealRoomRepo } from "../dealroom/dealroom.repo";
import type { AppRow, MeetingRow, ReportsRepo } from "./reports.repo";

export type ReportsDeps = { repo: ReportsRepo; drRepo: DealRoomRepo; now: () => Date };

type Kind = ReportTable["columns"][number]["kind"];
type Measure<T> = { key: string; label: string; kind: Kind; count?: (r: T) => boolean; of?: (rows: T[]) => number | null };
type Breakdown<T> = { key: string; label: string; of: (r: T) => string; order?: (label: string) => string };

/** Rows grouped by one breakdown, each measure worked out per group and for all of them. */
function table<T>(rows: T[], breakdowns: Breakdown<T>[], measures: Measure<T>[], by: string | undefined) {
  const b = breakdowns.find((x) => x.key === by) ?? breakdowns[0];
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = b.of(r) || "Not given";
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const values = (list: T[]) => Object.fromEntries(measures.map((m) => [m.key, m.count ? list.filter(m.count).length : m.of!(list)]));
  const sorted = [...groups].sort(([a, la], [c, lc]) => (b.order ? b.order(a).localeCompare(b.order(c)) : lc.length - la.length || a.localeCompare(c)));
  return {
    by: b.key,
    breakdowns: breakdowns.map((x) => ({ key: x.key, label: x.label })),
    columns: measures.map((m) => ({ key: m.key, label: m.label, kind: m.kind })),
    rows: sorted.map(([label, list]) => ({ label, values: values(list) })),
    total: { label: "All", values: values(rows) },
  };
}

const daysOf = (pairs: [string | null, string | null][]) => medianDays(pairs.map(([a, b]) => [a ?? undefined, b ?? undefined])) ?? null;
const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : null);
const dayLabel = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const monthLabel = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
/** An application row as the rules' helpers read it: only the fields they look at. */
const asApp = (a: AppRow) => ({ type: a.type, providerKind: a.provider_kind ?? undefined, pathway: a.pathway ?? undefined, challenge: a.challenge ? {} : undefined }) as unknown as DrApplication;
const isQualified = (a: AppRow) => (a.type === "provider" ? a.verification === "Verified" : a.decision === "Qualified" || a.decision === "Conditional");

/** Who reads which report (PRD Reporting req. 5); oversight reads every one. */
const READERS: Record<ReportKey, DrStaff["role"][]> = {
  mobilisation: ["Lead", "Reviewer", "Oversight"],
  qualification: ["Lead", "Reviewer", "Oversight"],
  verification: ["Lead", "Reviewer", "Oversight"],
  matchmaking: ["Lead", "Reviewer", "Coordinator", "Oversight"],
  meetings: ["Lead", "Operations", "Coordinator", "Oversight"],
  daily: ["Lead", "Operations", "Coordinator", "Oversight"],
  conversion: ["Lead", "Coordinator", "Oversight"],
};
const TITLES: Record<ReportKey, { title: string; lede: string }> = {
  mobilisation: { title: "Mobilisation", lede: "From lead to submitted application, and the days from submission to its first review." },
  qualification: { title: "Qualification", lede: "Where submitted applications stand, how they were decided, and the days to a decision." },
  verification: { title: "Verification", lede: "Investors, partners and institutions: verified, NDA signed, KYC still to check." },
  matchmaking: { title: "Matchmaking", lede: "Every pair from suggestion to an accepted introduction, and how often each side accepts." },
  meetings: { title: "Meetings", lede: "Every meeting by where it stands: proposed, confirmed, held, missed, cancelled or moved." },
  daily: { title: "Summit days", lede: "Each day of the summit: meetings held and missed, outcomes recorded, sessions and arrivals. The 19:00 report says the same." },
  conversion: { title: "Conversion", lede: "Every opportunity after the summit by stage, with value at the stage it is evidenced, per currency." },
};

export function createReportsService({ repo, drRepo, now }: ReportsDeps) {
  async function reader(session: Resolved, eventId: string): Promise<DrStaff> {
    const row = await drRepo.staffForUser(session.user.id, eventId);
    if (!row) throw new HttpError("forbidden", "You're not on this event's Deal Room team.");
    return row.record as unknown as DrStaff;
  }
  const may = (s: DrStaff, r: ReportKey) => s.active && READERS[r].includes(s.role);

  async function context(eventId: string) {
    const c = await repo.config(eventId);
    if (!c) throw new HttpError("not_found", "This event has no Deal Room.");
    const cfg = (c.record as unknown as DrConfigRecord).config;
    const staff = new Map((await repo.staff(eventId)).map((s) => [s.id, (s.record as unknown as DrStaff).name]));
    return { cfg, event: c.event, staff, at: nairobiNow(now()) };
  }
  const mission = (cfg: DrConfig, id: string | null) => cfg.missions.find((m) => m.id === id)?.name ?? (id ? "Other mission" : "");

  async function build(report: ReportKey, eventId: string, by: string | undefined): Promise<ReportTable> {
    const { cfg, event, staff, at } = await context(eventId);
    const name = (id: string | null) => (id ? staff.get(id) ?? id : "");
    const head = { report, ...TITLES[report] };

    if (report === "mobilisation" || report === "qualification" || report === "verification") {
      const apps = await repo.applications(eventId);
      const pathway: Breakdown<AppRow> = { key: "pathway", label: "Pathway", of: (a) => ROLE_LABEL[roleOf(asApp(a))] };
      const byMission: Breakdown<AppRow> = { key: "mission", label: "Mission", of: (a) => mission(cfg, a.mission) };
      if (report === "mobilisation")
        return {
          ...head,
          ...table(apps, [byMission, { key: "source", label: "Source", of: (a) => a.source ?? "" }, { key: "owner", label: "Brought by", of: (a) => name(a.owner) }, pathway], [
            { key: "leads", label: "Leads", kind: "count", count: (a) => a.status === "Lead" || a.status === "Invited" },
            { key: "started", label: "Started", kind: "count", count: (a) => a.status !== "Lead" && a.status !== "Invited" },
            { key: "submitted", label: "Submitted", kind: "count", count: (a) => !!a.ref },
            { key: "toReview", label: "Days to first review", kind: "days", of: (l) => daysOf(l.map((a) => [a.submitted_at, a.first_review_at])) },
          ], by),
        };
      if (report === "qualification") {
        const submitted = apps.filter((a) => a.ref);
        return {
          ...head,
          ...table(submitted, [byMission, pathway, { key: "reviewer", label: "Reviewer", of: (a) => name(a.assignee_id) || "Not assigned" }], [
            { key: "submitted", label: "Submitted", kind: "count", count: () => true },
            { key: "inReview", label: "In review", kind: "count", count: (a) => a.status === "Submitted" || a.status === "In review" },
            { key: "info", label: "Information requested", kind: "count", count: (a) => a.status === "Information requested" },
            { key: "decided", label: "Decided", kind: "count", count: (a) => a.status === "Decided" },
            { key: "qualified", label: "Qualified", kind: "count", count: (a) => a.decision === "Qualified" },
            { key: "conditional", label: "Conditional", kind: "count", count: (a) => a.decision === "Conditional" },
            { key: "referred", label: "Referred", kind: "count", count: (a) => a.decision === "Referred" },
            { key: "declined", label: "Declined", kind: "count", count: (a) => a.decision === "Declined" || a.verification === "Declined" },
            { key: "ready", label: "Deal Room Ready", kind: "count", count: (a) => a.type === "seeker" && isQualified(a) && a.readiness === "Deal Room Ready" },
            { key: "toDecision", label: "Days to a decision", kind: "days", of: (l) => daysOf(l.map((a) => [a.submitted_at, a.decided_at])) },
          ], by),
        };
      }
      const providers = apps.filter((a) => a.type === "provider" && a.ref);
      return {
        ...head,
        ...table(providers, [pathway, { key: "kind", label: "Organisation type", of: (a) => a.provider_kind ?? "" }], [
          { key: "providers", label: "Applied", kind: "count", count: () => true },
          { key: "verified", label: "Verified", kind: "count", count: (a) => a.verification === "Verified" },
          { key: "nda", label: "NDA signed", kind: "count", count: (a) => a.nda },
          { key: "kyc", label: "KYC to check", kind: "count", count: (a) => a.kyc_open },
          { key: "declined", label: "Declined", kind: "count", count: (a) => a.verification === "Declined" },
        ], by),
      };
    }

    if (report === "matchmaking") {
      const [matches, apps] = await Promise.all([repo.matches(eventId), repo.applications(eventId)]);
      const app = new Map(apps.map((a) => [a.id, a]));
      type M = (typeof matches)[number] & { stage: string; seeker?: AppRow };
      const rows: M[] = matches.map((m) => ({ ...m, seeker: app.get(m.seeker_id), stage: matchStage({ decision: m.decision, intro: m.intro ?? undefined } as unknown as DrMatch, cfg, at) }));
      const said = (l: M[], side: "seeker" | "provider") => {
        const asked = l.filter((m) => (m.intro as { [k: string]: { response?: string } } | null)?.[side]?.response);
        return pct(asked.filter((m) => (m.intro as { [k: string]: { response?: string } })[side].response === "Accepted").length, asked.length);
      };
      return {
        ...head,
        ...table(rows, [
          { key: "mission", label: "Mission", of: (m) => mission(cfg, m.seeker?.mission ?? null) },
          { key: "sector", label: "Sector", of: (m) => m.seeker?.sector ?? "" },
          { key: "ticket", label: "Ticket band", of: (m) => (m.seeker?.ask_amount ? ticketBand(m.seeker.ask_amount) : ""), order: (l) => ["Under USD 1m", "USD 1m to 5m", "USD 5m and over"].indexOf(l).toString() },
        ], [
          { key: "suggested", label: "Proposed", kind: "count", count: (m) => m.stage === "Suggested" || m.stage === "Deferred" },
          { key: "approved", label: "Approved", kind: "count", count: (m) => m.stage === "Approved" },
          { key: "introduced", label: "Introduced", kind: "count", count: (m) => m.stage === "Introduced" },
          { key: "accepted", label: "Accepted", kind: "count", count: (m) => m.stage === "Accepted" },
          { key: "declined", label: "Declined", kind: "count", count: (m) => m.stage === "Declined" || m.stage === "Rejected" },
          { key: "expired", label: "Expired", kind: "count", count: (m) => m.stage === "Expired" },
          { key: "seekerYes", label: "Seekers who accept", kind: "percent", of: (l) => said(l, "seeker") },
          { key: "providerYes", label: "Providers who accept", kind: "percent", of: (l) => said(l, "provider") },
        ], by),
      };
    }

    if (report === "meetings" || report === "daily") {
      const [meetings, apps] = await Promise.all([repo.meetings(eventId), repo.applications(eventId)]);
      const app = new Map(apps.map((a) => [a.id, a]));
      const room = (m: MeetingRow) => (m.room_id ? (cfg.rooms[m.room_id]?.name ?? cfg.sessionRoomNames?.[m.room_id] ?? m.room_id) : "Online");
      if (report === "meetings")
        return {
          ...head,
          ...table(meetings, [
            { key: "day", label: "Day", of: (m) => dayLabel(m.start), order: (l) => meetings.find((m) => dayLabel(m.start) === l)?.start.slice(0, 10) ?? l },
            { key: "room", label: "Room", of: room },
            { key: "pathway", label: "Counterparty pathway", of: (m) => { const p = app.get(m.provider_id); return p ? ROLE_LABEL[roleOf(asApp(p))] : ""; } },
          ], [
            { key: "proposed", label: "Proposed", kind: "count", count: (m) => m.status === "Proposed" || m.status === "Change requested" },
            { key: "confirmed", label: "Confirmed", kind: "count", count: (m) => m.status === "Confirmed" || m.status === "In progress" },
            { key: "held", label: "Held", kind: "count", count: (m) => m.status === "Held" },
            { key: "noShow", label: "No-show", kind: "count", count: (m) => m.status === "No-show" },
            { key: "cancelled", label: "Cancelled", kind: "count", count: (m) => m.status === "Cancelled" },
            { key: "moved", label: "Moved", kind: "count", count: (m) => m.moved },
          ], by),
        };
      const [sessions, arrivals] = await Promise.all([repo.sessions(eventId), repo.arrivals(eventId)]);
      const days: string[] = [];
      for (let d = event.startDate.toISOString().slice(0, 10); d <= event.endDate.toISOString().slice(0, 10); d = new Date(new Date(`${d}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10)) days.push(d);
      const of = (d: string) => ({ meetings: meetings.filter((m) => m.start.startsWith(d)), sessions: sessions.filter((s) => s.start.startsWith(d) && !s.cancelled), arrivals: arrivals.find((a) => a.day === d)?.n ?? 0 });
      const values = (list: string[]) => {
        const all = list.map(of);
        const sum = (f: (x: ReturnType<typeof of>) => number) => all.reduce((n, x) => n + f(x), 0);
        return {
          held: sum((x) => x.meetings.filter((m) => m.status === "Held").length),
          noShow: sum((x) => x.meetings.filter((m) => m.status === "No-show").length),
          outcomes: sum((x) => x.meetings.filter((m) => m.outcome).length),
          noOutcome: sum((x) => x.meetings.filter((m) => m.status === "Held" && !m.outcome).length),
          sessions: sum((x) => x.sessions.filter((s) => s.start.slice(0, 10) <= at.slice(0, 10)).length),
          attended: sum((x) => x.sessions.reduce((n, s) => n + s.attended, 0)),
          arrivals: sum((x) => x.arrivals),
        };
      };
      return {
        ...head,
        by: "day",
        breakdowns: [{ key: "day", label: "Day" }],
        columns: [
          { key: "held", label: "Meetings held", kind: "count" },
          { key: "noShow", label: "No-shows", kind: "count" },
          { key: "outcomes", label: "Outcomes recorded", kind: "count" },
          { key: "noOutcome", label: "Held, outcome missing", kind: "count" },
          { key: "sessions", label: "Sessions", kind: "count" },
          { key: "attended", label: "Attendances", kind: "count" },
          { key: "arrivals", label: "Arrivals at the desk", kind: "count" },
        ],
        rows: days.map((d, i) => ({ label: `Day ${i + 1}, ${dayLabel(d)}`, values: values([d]) })),
        total: { label: "The summit", values: values(days) },
      };
    }

    // conversion: every opportunity by stage, value per currency at the stage it is evidenced
    const [rows, apps, matches] = await Promise.all([repo.opportunities(eventId), repo.applications(eventId), repo.matches(eventId)]);
    const app = new Map(apps.map((a) => [a.id, a]));
    const seekerOf = new Map(matches.map((m) => [m.id, app.get(m.seeker_id)]));
    const opps = rows.map((r) => ({ o: r.record as unknown as DrOpportunity, seeker: seekerOf.get(r.matchId) }));
    type O = (typeof opps)[number];
    const currencies = [...new Set(opps.flatMap(({ o, seeker }) => [...o.outcomes.map((x) => x.currency ?? seeker?.ask_currency ?? "USD"), ...(seeker?.ask_currency ? [seeker.ask_currency] : [])]))].sort();
    const sum = (k: "promised" | "committed" | "received", cur: string) => (l: O[]) =>
      l.reduce((n, { o, seeker }) => n + o.outcomes.filter((x) => (k === "promised" ? x.kind === "Indicative commitment" : k === "committed" ? x.kind === "Signed commitment" || x.kind === "Approved, not disbursed" : x.kind === "Deployed") && (x.currency ?? seeker?.ask_currency ?? "USD") === cur).reduce((m, x) => m + (x.amount ?? 0), 0), 0);
    return {
      ...head,
      ...table(opps, [
        { key: "owner", label: "Owner", of: ({ o }) => name(o.owner) },
        { key: "mission", label: "Mission", of: ({ seeker }) => mission(cfg, seeker?.mission ?? null) },
        { key: "sector", label: "Sector", of: ({ seeker }) => seeker?.sector ?? "" },
        { key: "month", label: "Month opened", of: ({ o }) => monthLabel((o.stageDates["Follow-up"] ?? lastActivity(o)).slice(0, 7)), order: (l) => opps.find(({ o }) => monthLabel((o.stageDates["Follow-up"] ?? lastActivity(o)).slice(0, 7)) === l)?.o.stageDates["Follow-up"] ?? l },
      ], [
        { key: "open", label: "Open", kind: "count", count: ({ o }) => oppOpen(o) },
        { key: "followUp", label: "Follow-up", kind: "count", count: ({ o }) => o.stage === "Follow-up" },
        { key: "diligence", label: "Diligence", kind: "count", count: ({ o }) => o.stage === "Diligence" },
        { key: "negotiation", label: "Negotiation", kind: "count", count: ({ o }) => o.stage === "Negotiation" },
        { key: "won", label: "Won", kind: "count", count: ({ o }) => o.stage === "Closed – won" },
        { key: "lost", label: "Lost", kind: "count", count: ({ o }) => !!o.closed },
        { key: "overdue", label: "Overdue", kind: "count", count: ({ o }) => oppOverdue(o, at) },
        { key: "interest", label: "With interest expressed", kind: "count", count: ({ o }) => o.outcomes.some((x) => x.kind === "Expression of interest") },
        ...currencies.flatMap((cur) => [
          { key: `promised${cur}`, label: `Promised, ${cur}`, kind: "money" as const, of: sum("promised", cur) },
          { key: `committed${cur}`, label: `Committed, ${cur}`, kind: "money" as const, of: sum("committed", cur) },
          { key: `received${cur}`, label: `Received, ${cur}`, kind: "money" as const, of: sum("received", cur) },
        ]),
      ], by),
    };
  }

  return {
    /** The index: targets beside the actuals with their deadlines, the funnel's stages kept apart, and what this person reads. */
    async index(session: Resolved, eventId: string): Promise<ReportsIndex> {
      const me = await reader(session, eventId);
      const { cfg, event, at } = await context(eventId);
      const [apps, matches, meetings, opps] = await Promise.all([repo.applications(eventId), repo.matches(eventId), repo.meetings(eventId), repo.opportunities(eventId)]);
      const accepted = matches.filter((m) => matchStage({ decision: m.decision, intro: m.intro ?? undefined } as unknown as DrMatch, cfg, at) === "Accepted").length;
      const booked = meetings.filter((m) => ["Confirmed", "In progress", "Held"].includes(m.status)).length;
      const list = opps.map((r) => r.record as unknown as DrOpportunity);
      const day = (d: Date | string) => (typeof d === "string" ? d : d.toISOString().slice(0, 10));
      return {
        event: { id: eventId, name: event.name, now: at, conversionEnd: cfg.rules.conversionEnd },
        targets: [
          { label: "Qualified counterparties", value: apps.filter(isQualified).length, target: 150, due: cfg.rules.appClose, sub: "Seekers approved, investors and partners verified, by the close of applications" },
          { label: "Deal Room Ready, both sides", value: accepted, target: 60, due: day(event.startDate), sub: "Pairs counted once both accept the introduction, by the summit" },
          { label: "Booked meetings", value: booked, target: 200, due: day(event.endDate), sub: "Confirmed, under way or held, by the summit's last day" },
          { label: "Opportunities tracked", value: list.filter(oppOpen).length, target: null, due: cfg.rules.conversionEnd, sub: "Open after the summit, reviewed monthly until the conversion end" },
        ],
        funnel: [
          { label: "Applicants", value: apps.filter((a) => a.ref).length },
          { label: "Approved participants", value: apps.filter(isQualified).length },
          { label: "Meetings held", value: meetings.filter((m) => m.status === "Held").length },
          { label: "Active opportunities", value: list.filter(oppOpen).length },
          { label: "Commitments signed", value: list.filter((o) => o.outcomes.some((x) => x.kind === "Signed commitment")).length },
          { label: "Funds received", value: list.filter((o) => o.outcomes.some((x) => x.kind === "Deployed")).length },
        ],
        reports: (Object.keys(READERS) as ReportKey[]).filter((r) => may(me, r)).map((r) => ({ key: r, title: TITLES[r].title })),
        pack: me.active && me.role === "Lead",
      };
    },

    async report(session: Resolved, eventId: string, report: ReportKey, by: string | undefined): Promise<ReportTable> {
      const me = await reader(session, eventId);
      if (!may(me, report)) throw new HttpError("forbidden", `Your role, ${me.role}, doesn't read the ${TITLES[report].title.toLowerCase()} report.`);
      return build(report, eventId, by);
    },

    /** One report as CSV, as its table shows it (PRD Reporting req. 3). */
    async csv(session: Resolved, eventId: string, report: ReportKey, by: string | undefined): Promise<{ filename: string; text: string }> {
      const t = await this.report(session, eventId, report, by);
      const head = t.breakdowns.find((b) => b.key === t.by)?.label ?? "Group";
      const lines = [csvRow([head, ...t.columns.map((c) => c.label)]), ...[...t.rows, t.total].map((r) => csvRow([r.label, ...t.columns.map((c) => r.values[c.key] ?? "")]))];
      return { filename: `deal-room-${report}-by-${t.by}.csv`, text: `${lines.join("\r\n")}\r\n` };
    },

    /**
     * The post-summit pack (PRD Reporting req. 3): one row per opportunity with every stage date and outcome value.
     * The lead's: it names each organisation.
     */
    async pack(session: Resolved, eventId: string): Promise<{ filename: string; text: string }> {
      const me = await reader(session, eventId);
      if (!me.active || me.role !== "Lead") throw new HttpError("forbidden", "The post-summit pack is the lead's: it names each organisation.");
      const { staff } = await context(eventId);
      const [rows, matches] = await Promise.all([repo.opportunities(eventId), repo.matches(eventId)]);
      const names = new Map((await repo.orgNames(eventId)).map((a) => [a.id, a.org]));
      const pair = new Map(matches.map((m) => [m.id, m]));
      const tier = (o: DrOpportunity, k: string) => o.outcomes.filter((x) => x.kind === k).at(-1);
      const header = ["Opportunity", "Seeker", "Provider", "Owner", "Stage", "Follow-up", "Diligence", "Negotiation", "Won", "Lost", "Close reason", "Next action", "Due",
        "Interest dated", "Promised", "Promised currency", "Committed", "Committed currency", "Pathway", "Committed dated", "Approved, not disbursed", "Received", "Received currency", "Received dated", "Last activity", "Months reviewed"];
      const lines = [csvRow(header)];
      for (const r of rows) {
        const o = r.record as unknown as DrOpportunity;
        const m = pair.get(r.matchId);
        const [eoi, ind, sig, appr, dep] = ["Expression of interest", "Indicative commitment", "Signed commitment", "Approved, not disbursed", "Deployed"].map((k) => tier(o, k));
        lines.push(
          csvRow([
            o.id, names.get(m?.seeker_id ?? "") ?? "", names.get(m?.provider_id ?? "") ?? "", staff.get(o.owner) ?? o.owner, o.stage,
            o.stageDates["Follow-up"] ?? "", o.stageDates.Diligence ?? "", o.stageDates.Negotiation ?? "", o.stageDates["Closed – won"] ?? "", o.stageDates["Closed – lost"] ?? "", o.closed?.reason ?? "",
            o.closed ? "" : o.nextAction, o.closed ? "" : o.due, eoi?.date ?? "", ind?.amount ?? "", ind?.currency ?? "", sig?.amount ?? "", sig?.currency ?? "", sig?.instrument ?? "", sig?.date ?? "",
            appr?.amount ?? "", dep?.amount ?? "", dep?.currency ?? "", dep?.date ?? "", lastActivity(o), o.reviews.length,
          ]),
        );
      }
      return { filename: "deal-room-post-summit-pack.csv", text: `${lines.join("\r\n")}\r\n` };
    },
  };
}
export type ReportsService = ReturnType<typeof createReportsService>;
