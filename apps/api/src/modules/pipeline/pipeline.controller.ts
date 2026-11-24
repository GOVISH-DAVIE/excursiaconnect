/** The pipeline's handlers: parse with the contracts, call the service, answer. Never cached: all of it is private. */
import type { Request, RequestHandler, Response } from "express";
import {
  CloseInput, FollowUpParams, FollowUpsParams, NextInput, NoteInput, OppParams, OutcomeInput, PipelineParams, PipelineQuery, ReassignInput, ReplyInput, RequestInput, ReviewInput, StageInput,
} from "@excursia/contracts/pipeline";
import { sessionOf } from "../../http/session";
import type { PipelineService } from "./pipeline.service";

const ip = (req: Request) => req.ip ?? null;
const send = (res: Response, body: unknown) => res.set("Cache-Control", "private, no-store").json(body);

export function createPipelineController(service: PipelineService) {
  const opp = (req: Request) => OppParams.parse(req.params);
  return {
    list: (async (req, res) => {
      const { eventId } = PipelineParams.parse(req.params);
      send(res, await service.list(sessionOf(res), eventId, PipelineQuery.parse(req.query).view));
    }) satisfies RequestHandler,
    get: (async (req, res) => {
      const { eventId, oppId } = opp(req);
      send(res, await service.get(sessionOf(res), eventId, oppId));
    }) satisfies RequestHandler,
    stage: (async (req, res) => {
      const { eventId, oppId } = opp(req);
      const b = StageInput.parse(req.body);
      send(res, await service.stage(sessionOf(res), eventId, oppId, b.stage, b.evidence, ip(req)));
    }) satisfies RequestHandler,
    outcome: (async (req, res) => {
      const { eventId, oppId } = opp(req);
      send(res, await service.outcome(sessionOf(res), eventId, oppId, OutcomeInput.parse(req.body), ip(req)));
    }) satisfies RequestHandler,
    next: (async (req, res) => {
      const { eventId, oppId } = opp(req);
      const b = NextInput.parse(req.body);
      send(res, await service.next(sessionOf(res), eventId, oppId, b.nextAction, b.due, ip(req)));
    }) satisfies RequestHandler,
    note: (async (req, res) => {
      const { eventId, oppId } = opp(req);
      send(res, await service.note(sessionOf(res), eventId, oppId, NoteInput.parse(req.body).text, ip(req)));
    }) satisfies RequestHandler,
    close: (async (req, res) => {
      const { eventId, oppId } = opp(req);
      const b = CloseInput.parse(req.body);
      send(res, await service.close(sessionOf(res), eventId, oppId, b.reason, b.note, ip(req)));
    }) satisfies RequestHandler,
    request: (async (req, res) => {
      const { eventId, oppId } = opp(req);
      send(res, await service.request(sessionOf(res), eventId, oppId, RequestInput.parse(req.body).to, ip(req)));
    }) satisfies RequestHandler,
    reassign: (async (req, res) => {
      const { eventId, oppId } = opp(req);
      const b = ReassignInput.parse(req.body);
      send(res, await service.reassign(sessionOf(res), eventId, oppId, b.owner, b.reason, ip(req)));
    }) satisfies RequestHandler,
    review: (async (req, res) => {
      const { eventId } = PipelineParams.parse(req.params);
      const b = ReviewInput.parse(req.body);
      send(res, await service.review(sessionOf(res), eventId, b.oppIds, b.note, ip(req)));
    }) satisfies RequestHandler,
    mine: (async (req, res) => {
      const { slug } = FollowUpsParams.parse(req.params);
      send(res, await service.myFollowUps(sessionOf(res), slug));
    }) satisfies RequestHandler,
    reply: (async (req, res) => {
      const { slug, oppId } = FollowUpParams.parse(req.params);
      send(res, await service.reply(sessionOf(res), slug, oppId, ReplyInput.parse(req.body).text, ip(req)));
    }) satisfies RequestHandler,
  };
}
export type PipelineController = ReturnType<typeof createPipelineController>;
