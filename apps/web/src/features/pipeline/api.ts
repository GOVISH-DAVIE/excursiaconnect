/** The pipeline's calls to the API (M4.1): the only file in the web app that knows these paths. */
import { z } from "zod";
import { MyFollowUps, OppView, PipelineView, type OutcomeInput } from "@excursia/contracts/pipeline";
import { http } from "../http";

const team = (eventId: string) => `/v1/pipeline/${eventId}`;
const one = (eventId: string, oppId: string) => `${team(eventId)}/${oppId}`;

export const pipelineApi = {
  /* the team's */
  list: (eventId: string, view?: "mine" | "all") => http.get(team(eventId), { query: { view }, schema: PipelineView }),
  get: (eventId: string, oppId: string) => http.get(one(eventId, oppId), { schema: OppView }),
  stage: (eventId: string, oppId: string, input: { stage: string; evidence: string }) => http.post(`${one(eventId, oppId)}/stage`, { body: input, schema: OppView }),
  outcome: (eventId: string, oppId: string, input: OutcomeInput) => http.post(`${one(eventId, oppId)}/outcomes`, { body: input, schema: OppView }),
  next: (eventId: string, oppId: string, input: { nextAction: string; due: string }) => http.post(`${one(eventId, oppId)}/next`, { body: input, schema: OppView }),
  note: (eventId: string, oppId: string, text: string) => http.post(`${one(eventId, oppId)}/notes`, { body: { text }, schema: OppView }),
  close: (eventId: string, oppId: string, input: { reason: string; note: string }) => http.post(`${one(eventId, oppId)}/close`, { body: input, schema: OppView }),
  request: (eventId: string, oppId: string, to: ("seeker" | "provider")[]) => http.post(`${one(eventId, oppId)}/requests`, { body: { to }, schema: OppView }),
  reassign: (eventId: string, oppId: string, input: { owner: string; reason: string }) => http.post(`${one(eventId, oppId)}/reassign`, { body: input, schema: OppView }),
  review: (eventId: string, oppIds: string[], note: string) => http.post(`${team(eventId)}/review`, { body: { oppIds, note }, schema: z.object({ reviewed: z.number() }) }),

  /* the participant's */
  mine: (slug: string) => http.get(`/v1/follow-ups/${slug}`, { schema: MyFollowUps }),
  reply: (slug: string, oppId: string, text: string) => http.post(`/v1/follow-ups/${slug}/${oppId}/reply`, { body: { text }, schema: MyFollowUps }),
};
