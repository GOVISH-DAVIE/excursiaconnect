/** The reports module, assembled (M4.3): its own reads → service → controller → routes under /v1/reports/:eventId. */
import { Router } from "express";
import type { Db } from "@excursia/db";
import { requireSession } from "../../http/session";
import { createDealRoomRepo } from "../dealroom/dealroom.repo";
import { createReportsController } from "./reports.controller";
import { createReportsRepo } from "./reports.repo";
import { createReportsService } from "./reports.service";

export function reportsModule(deps: { db: Db; now: () => Date }): Router {
  const c = createReportsController(createReportsService({ repo: createReportsRepo(deps.db), drRepo: createDealRoomRepo(deps.db), now: deps.now }));
  const r = Router();
  const staff = requireSession({ staff: true });
  r.get("/:eventId", staff, c.index);
  r.get("/:eventId/pack.csv", staff, c.pack);
  r.get("/:eventId/:report.csv", staff, c.csv);
  r.get("/:eventId/:report", staff, c.report);
  return r;
}
