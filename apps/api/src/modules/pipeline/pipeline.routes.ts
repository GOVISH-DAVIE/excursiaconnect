/** The pipeline's endpoints: the team's under /v1/pipeline/:eventId, a participant's under /v1/follow-ups/:slug. */
import { Router } from "express";
import { requireSession } from "../../http/session";
import type { PipelineController } from "./pipeline.controller";

export function pipelineRoutes(c: PipelineController): { team: Router; participant: Router } {
  const team = Router();
  const staff = requireSession({ staff: true });
  team.get("/:eventId", staff, c.list);
  team.post("/:eventId/review", staff, c.review);
  team.get("/:eventId/:oppId", staff, c.get);
  team.post("/:eventId/:oppId/stage", staff, c.stage);
  team.post("/:eventId/:oppId/outcomes", staff, c.outcome);
  team.post("/:eventId/:oppId/next", staff, c.next);
  team.post("/:eventId/:oppId/notes", staff, c.note);
  team.post("/:eventId/:oppId/close", staff, c.close);
  team.post("/:eventId/:oppId/requests", staff, c.request);
  team.post("/:eventId/:oppId/reassign", staff, c.reassign);

  const participant = Router();
  const signedIn = requireSession();
  participant.get("/:slug", signedIn, c.mine);
  participant.post("/:slug/:oppId/reply", signedIn, c.reply);
  return { team, participant };
}
