/**
 * The pipeline after the summit (backend-plan.md, M4.1; Deal Room PRD, Conversion tracking). Every meeting that ends
 * with a next action opens an opportunity with one owner, one stage and a next-action date, tracked until it closes or
 * the event's conversion end date passes. Outcomes are recorded apart, in five tiers, and value is reported at the
 * stage it is evidenced, per currency. The owner works the record; the lead and coordinators see them all, review them
 * monthly and reassign them. Participants are asked for updates and reply from their own page: they never see the
 * stage, the team's notes or the other side's replies.
 */
import { z } from "zod";

const EventId = z.string().regex(/^ev_[a-z0-9_]+$/, "an event id");
const OppId = z.string().regex(/^op_[a-z0-9_]{2,80}$/, "an opportunity id");
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date");
const Slug = z.string().regex(/^[a-z0-9-]{2,80}$/, "an event address");

export const OPP_STAGES = ["Follow-up", "Diligence", "Negotiation", "Closed – won", "Closed – lost"] as const;
export const OppStage = z.enum(OPP_STAGES);
export const OUTCOME_KINDS = ["Expression of interest", "Indicative commitment", "Signed commitment", "Approved, not disbursed", "Deployed"] as const;
export const OutcomeKind = z.enum(OUTCOME_KINDS);
export const CLOSE_REASONS = ["No fit", "Timing", "Terms", "Diligence failed", "Other"] as const;
export const Currency = z.enum(["USD", "KES"]);
export const INSTRUMENTS = ["Equity", "Debt and credit", "Development and blended finance", "Procurement and contracts", "Strategic partnerships", "Project development", "Market access", "Pilots and deployment"] as const;

export const PipelineParams = z.object({ eventId: EventId });
export const OppParams = PipelineParams.extend({ oppId: OppId });
export const PipelineQuery = z.object({ view: z.enum(["mine", "all"]).optional() });

/* ----- the list ----- */

const Party = z.object({ id: z.string(), org: z.string() });
export const PipelineRow = z.object({
  id: z.string(),
  seeker: Party,
  provider: Party,
  owner: z.object({ id: z.string(), name: z.string() }),
  stage: OppStage,
  nextAction: z.string(),
  due: Day.nullable(),
  /** open, with its next action past its date */
  overdue: z.boolean(),
  /** open, with nothing moving for 30 days: the cue to reassign */
  stalled: z.boolean(),
  lastActivity: z.string(),
  reviewedThisMonth: z.boolean(),
  /** requests for an update a side hasn't answered yet */
  waitingOn: z.array(z.enum(["seeker", "provider"])),
  /** the newest outcome tier on the record, if any */
  tier: OutcomeKind.nullable(),
});
export type PipelineRow = z.infer<typeof PipelineRow>;

const Values = z.object({ sought: z.number(), promised: z.number(), committed: z.number(), received: z.number() });
export const PipelineView = z.object({
  event: z.object({ id: z.string(), name: z.string(), now: z.string(), conversionEnd: Day, readOnly: z.boolean() }),
  /** "all" for the lead and coordinators; "mine" for an owner */
  scope: z.enum(["all", "mine"]),
  rows: z.array(PipelineRow),
  counts: z.object({ open: z.number(), byStage: z.record(OppStage, z.number()), overdue: z.number(), stalled: z.number(), unreviewed: z.number() }),
  /** value at the stage it is evidenced, per currency: never added together (PRD Conversion req. 4) */
  values: z.record(z.string(), Values),
  can: z.object({ all: z.boolean(), review: z.boolean() }),
});
export type PipelineView = z.infer<typeof PipelineView>;

/* ----- one opportunity ----- */

const Who = z.object({ id: z.string(), org: z.string(), person: z.string().nullable(), label: z.string(), country: z.string() });
export const OppView = z.object({
  id: z.string(),
  event: z.object({ id: z.string(), now: z.string(), conversionEnd: Day, readOnly: z.boolean() }),
  seeker: Who.extend({ ask: z.object({ amount: z.number(), currency: z.string(), instrument: z.string() }).nullable() }),
  provider: Who,
  owner: z.object({ id: z.string(), name: z.string() }),
  meeting: z.object({ start: z.string(), where: z.string(), outcome: z.string().nullable() }).nullable(),
  stage: OppStage,
  closed: z.object({ reason: z.string(), note: z.string(), by: z.string(), at: z.string() }).nullable(),
  stages: z.array(z.object({ stage: OppStage, at: z.string().nullable(), evidence: z.string().nullable(), needs: z.string() })),
  nextAction: z.string(),
  due: Day.nullable(),
  overdue: z.boolean(),
  outcomes: z.array(z.object({ id: z.string(), kind: OutcomeKind, amount: z.number().nullable(), currency: z.string().nullable(), instrument: z.string().nullable(), date: Day, evidence: z.string(), by: z.string(), at: z.string() })),
  /** the owner's notes and both sides' replies, oldest first */
  updates: z.array(z.object({ id: z.string(), from: z.enum(["owner", "seeker", "provider"]), who: z.string(), text: z.string(), at: z.string() })),
  requests: z.array(z.object({ to: z.enum(["seeker", "provider"]), at: z.string(), answeredAt: z.string().nullable() })),
  reviews: z.array(z.object({ month: z.string(), by: z.string(), at: z.string(), note: z.string() })),
  history: z.array(z.object({ at: z.string(), who: z.string(), what: z.string() })),
  /** what each outcome tier needs, for the form */
  tiers: z.array(z.object({ kind: OutcomeKind, needs: z.string(), signed: z.boolean() })),
  owners: z.array(z.object({ id: z.string(), name: z.string(), role: z.string() })),
  can: z.object({ work: z.boolean(), reassign: z.boolean(), review: z.boolean() }),
});
export type OppView = z.infer<typeof OppView>;

/* ----- what the team does ----- */

export const StageInput = z.object({ stage: z.enum(["Follow-up", "Diligence", "Negotiation", "Closed – won"]), evidence: z.string().trim().max(500).default("") });
export const OutcomeInput = z.object({
  kind: OutcomeKind,
  date: Day,
  evidence: z.string().trim().min(1, "say what evidences it").max(500),
  amount: z.number().positive().max(1e12).optional(),
  currency: Currency.optional(),
  instrument: z.enum(INSTRUMENTS).optional(),
});
export type OutcomeInput = z.infer<typeof OutcomeInput>;
export const NextInput = z.object({ nextAction: z.string().trim().min(1, "say what happens next").max(300), due: Day });
export const NoteInput = z.object({ text: z.string().trim().min(1, "write the note").max(2000) });
export const CloseInput = z.object({ reason: z.enum(CLOSE_REASONS), note: z.string().trim().min(1, "add a note").max(500) });
export const RequestInput = z.object({ to: z.array(z.enum(["seeker", "provider"])).min(1, "choose who to ask").max(2) });
export const ReassignInput = z.object({ owner: z.string().regex(/^st_[a-z0-9_]+$/), reason: z.string().trim().min(1, "say why").max(300) });
export const ReviewInput = z.object({ oppIds: z.array(OppId).min(1).max(500), note: z.string().trim().max(300).default("") });

/* ----- the participant's side ----- */

export const FollowUpsParams = z.object({ slug: Slug });
export const FollowUpParams = FollowUpsParams.extend({ oppId: OppId });

/** One follow-up as a participant sees it: who with, what the team asked, and what they sent. No stage, no notes. */
export const MyFollowUp = z.object({
  id: z.string(),
  appId: z.string(),
  with: z.string(),
  met: z.string().nullable(),
  open: z.boolean(),
  /** the team's requests to this side, newest first, and whether each is answered */
  requests: z.array(z.object({ at: z.string(), answeredAt: z.string().nullable() })),
  /** what this side sent, oldest first */
  sent: z.array(z.object({ at: z.string(), text: z.string() })),
});
export type MyFollowUp = z.infer<typeof MyFollowUp>;
export const MyFollowUps = z.object({ event: z.object({ name: z.string(), slug: z.string(), readOnly: z.boolean() }), items: z.array(MyFollowUp) });
export type MyFollowUps = z.infer<typeof MyFollowUps>;
export const ReplyInput = z.object({ text: z.string().trim().min(1, "write your update").max(2000) });
