/**
 * The Deal Room's reports (backend-plan.md, M4.3; Deal Room PRD, Reporting): one funnel from lead to funds received,
 * against Bouer's targets, and one table per area, broken down the ways the PRD lists, each downloadable as CSV.
 * Read from the tables' columns and the few record fields each needs, never the whole Deal Room. Role limits apply
 * (PRD Reporting req. 5): reviewers read qualification and matching, operations the meetings, coordinators matching,
 * meetings and conversion, the lead everything, and oversight every report, as figures only. The post-summit pack,
 * one row per opportunity, is the lead's.
 */
import { z } from "zod";

const EventId = z.string().regex(/^ev_[a-z0-9_]+$/, "an event id");

export const REPORTS = ["mobilisation", "qualification", "verification", "matchmaking", "meetings", "daily", "conversion"] as const;
export const ReportKey = z.enum(REPORTS);
export type ReportKey = z.infer<typeof ReportKey>;

export const ReportsParams = z.object({ eventId: EventId });
export const ReportParams = ReportsParams.extend({ report: ReportKey });
export const ReportQuery = z.object({ by: z.string().regex(/^[a-z]{2,20}$/).optional() });

/** The reports index: the event, the targets beside the actuals, and the reports this person may read. */
export const ReportsIndex = z.object({
  event: z.object({ id: z.string(), name: z.string(), now: z.string(), conversionEnd: z.string() }),
  targets: z.array(z.object({ label: z.string(), value: z.number(), target: z.number().nullable(), due: z.string(), sub: z.string() })),
  /** applicants, approved participants, meetings, active opportunities, commitments and funds received, kept apart (req. 2) */
  funnel: z.array(z.object({ label: z.string(), value: z.number() })),
  reports: z.array(z.object({ key: ReportKey, title: z.string() })),
  pack: z.boolean(),
});
export type ReportsIndex = z.infer<typeof ReportsIndex>;

/** One report: a table broken down one way, its columns, its rows and their total. */
export const ReportTable = z.object({
  report: ReportKey,
  title: z.string(),
  lede: z.string(),
  by: z.string(),
  breakdowns: z.array(z.object({ key: z.string(), label: z.string() })),
  columns: z.array(z.object({ key: z.string(), label: z.string(), kind: z.enum(["count", "days", "money", "percent"]) })),
  rows: z.array(z.object({ label: z.string(), values: z.record(z.string(), z.number().nullable()) })),
  total: z.object({ label: z.string(), values: z.record(z.string(), z.number().nullable()) }),
});
export type ReportTable = z.infer<typeof ReportTable>;
