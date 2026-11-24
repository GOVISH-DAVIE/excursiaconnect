/** The reports' handlers: JSON for the screens, CSV for downloads. Never cached: all of it is private. */
import type { RequestHandler, Response } from "express";
import { ReportParams, ReportQuery, ReportsParams } from "@excursia/contracts/reports";
import { sessionOf } from "../../http/session";
import type { ReportsService } from "./reports.service";

const PRIVATE = { "Cache-Control": "private, no-store" };
const csv = (res: Response, f: { filename: string; text: string }) =>
  res.set({ ...PRIVATE, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${f.filename}"` }).send(`﻿${f.text}`);

export function createReportsController(service: ReportsService) {
  return {
    index: (async (req, res) => {
      const { eventId } = ReportsParams.parse(req.params);
      res.set(PRIVATE).json(await service.index(sessionOf(res), eventId));
    }) satisfies RequestHandler,
    report: (async (req, res) => {
      const { eventId, report } = ReportParams.parse(req.params);
      res.set(PRIVATE).json(await service.report(sessionOf(res), eventId, report, ReportQuery.parse(req.query).by));
    }) satisfies RequestHandler,
    csv: (async (req, res) => {
      const { eventId, report } = ReportParams.parse(req.params);
      csv(res, await service.csv(sessionOf(res), eventId, report, ReportQuery.parse(req.query).by));
    }) satisfies RequestHandler,
    pack: (async (req, res) => {
      const { eventId } = ReportsParams.parse(req.params);
      csv(res, await service.pack(sessionOf(res), eventId));
    }) satisfies RequestHandler,
  };
}
export type ReportsController = ReturnType<typeof createReportsController>;
