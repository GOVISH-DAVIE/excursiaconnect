/**
 * The pipeline's rules say why they refuse (M4.1), as the meetings and sessions do: who works a record, the evidence
 * each stage needs, what each outcome tier needs, closing and reassigning; a participant answers only for their own
 * side; and after the event's conversion end date every record is read-only (PRD Conversion req. 7).
 */
import { describe, expect, test } from "vitest";
import { apply } from "@excursia/domain/core/reducer";
import { fixedCtx, type Actor } from "@excursia/domain/ctx";
import { oppParties } from "@excursia/domain/dealroom/logic";
import { seed } from "@excursia/domain/seed";
import type { AppState } from "@excursia/domain/types";

const dr = seed.dealRoom;
const at = dr.clock;
const opp = dr.opportunities.find((o) => !o.closed && o.stage === "Follow-up" && o.owner !== "st_lead")!;
const owner: Actor = { kind: "staff", id: opp.owner };
const lead: Actor = { kind: "staff", id: "st_lead" };
const coord: Actor = { kind: "staff", id: "st_coord1" };
const { seeker, provider } = oppParties(dr, opp);
const run = (action: unknown, actor: Actor | null, state: AppState = seed, when = at) => apply(state, action as never, fixedCtx(when, actor));
const today = at.slice(0, 10);

describe("the pipeline's refusals say why", () => {
  test("only its owner or the lead works a record; anyone else is told so", () => {
    const other = dr.staff.find((s) => s.active && s.role === "Reviewer" && s.id !== opp.owner)!;
    expect(run({ type: "dr/oppNote", oppId: opp.id, text: "Checked in" }, { kind: "staff", id: other.id }).refusal).toBe("Only its owner or the lead works this opportunity");
    expect(run({ type: "dr/oppNote", oppId: opp.id, text: "Checked in" }, owner).refusal).toBeUndefined();
    expect(run({ type: "dr/oppNote", oppId: opp.id, text: "Checked in" }, lead).refusal).toBeUndefined();
    expect(run({ type: "dr/oppNote", oppId: "op_none", text: "x" }, lead).refusal).toBe("No such opportunity");
  });

  test("each stage asks for its evidence; won needs a signed commitment first", () => {
    expect(run({ type: "dr/oppStage", oppId: opp.id, stage: "Diligence", evidence: " " }, owner).refusal).toMatch(/^Diligence needs its evidence/);
    expect(run({ type: "dr/oppStage", oppId: opp.id, stage: "Negotiation", evidence: "" }, owner).refusal).toMatch(/^Negotiation needs its evidence/);
    expect(run({ type: "dr/oppStage", oppId: opp.id, stage: "Follow-up", evidence: "" }, owner).refusal).toBe("It is already at Follow-up");
    expect(run({ type: "dr/oppStage", oppId: opp.id, stage: "Closed – won", evidence: "" }, owner).refusal).toBe("Won needs a signed commitment recorded as an outcome first");
    const moved = run({ type: "dr/oppStage", oppId: opp.id, stage: "Diligence", evidence: "Data request received" }, owner);
    expect(moved.refusal).toBeUndefined();
    expect(moved.state.dealRoom.opportunities.find((o) => o.id === opp.id)!.stageEvidence?.Diligence).toBe("Data request received");
  });

  test("each outcome tier asks for what it needs; a signed one then lets it be won", () => {
    const out = (o: object) => run({ type: "dr/oppOutcome", oppId: opp.id, outcome: { kind: "Signed commitment", date: today, evidence: "Signed term sheet", ...o } }, owner);
    expect(out({ amount: undefined, currency: undefined }).refusal).toBe("Signed commitment needs an amount and a currency");
    expect(out({ amount: 500000, currency: "USD" }).refusal).toBe("A signed commitment names its pathway: debt, equity or another instrument");
    expect(out({ amount: 500000, currency: "USD", instrument: "Debt and credit", date: "2099-01-01" }).refusal).toBe("An outcome can't be dated in the future");
    expect(out({ amount: 500000, currency: "USD", instrument: "Debt and credit", evidence: " " }).refusal).toBe("Say what evidences it");
    const signed = out({ amount: 500000, currency: "USD", instrument: "Debt and credit" });
    expect(signed.refusal).toBeUndefined();
    const won = run({ type: "dr/oppStage", oppId: opp.id, stage: "Closed – won", evidence: "" }, owner, signed.state);
    expect(won.refusal).toBeUndefined();
    expect(run({ type: "dr/oppNext", oppId: opp.id, nextAction: "x", due: today }, owner, won.state).refusal).toBe("This opportunity is won and closed");
  });

  test("a next action needs its date, today or later; closing needs a reason and a note", () => {
    expect(run({ type: "dr/oppNext", oppId: opp.id, nextAction: " ", due: today }, owner).refusal).toBe("Say what the next action is");
    expect(run({ type: "dr/oppNext", oppId: opp.id, nextAction: "Call", due: "2020-01-01" }, owner).refusal).toBe("The due date has passed: choose today or later");
    expect(run({ type: "dr/oppClose", oppId: opp.id, reason: "Timing", note: " " }, owner).refusal).toBe("Add a note on why it closed");
    const closed = run({ type: "dr/oppClose", oppId: opp.id, reason: "Timing", note: "Fund closes its window in 2028" }, owner);
    expect(closed.refusal).toBeUndefined();
    expect(run({ type: "dr/oppNote", oppId: opp.id, text: "x" }, owner, closed.state).refusal).toBeUndefined();
    expect(run({ type: "dr/oppStage", oppId: opp.id, stage: "Diligence", evidence: "x" }, owner, closed.state).refusal).toBe("This opportunity is closed");
  });

  test("reassigning: the lead or a coordinator, to someone who can own it, with a reason", () => {
    expect(run({ type: "dr/oppReassign", oppId: opp.id, owner: "st_rev2", reason: "Cover" }, owner).refusal).toBe("Only the lead and coordinators reassign an opportunity");
    expect(run({ type: "dr/oppReassign", oppId: opp.id, owner: "st_ops1", reason: "Cover" }, coord).refusal).toBe("Choose someone on the team who can own it");
    expect(run({ type: "dr/oppReassign", oppId: opp.id, owner: "st_mom1", reason: "Cover" }, coord).refusal).toBe("Choose someone on the team who can own it");
    expect(run({ type: "dr/oppReassign", oppId: opp.id, owner: opp.owner, reason: "Cover" }, coord).refusal).toMatch(/already owns it$/);
    expect(run({ type: "dr/oppReassign", oppId: opp.id, owner: "st_lead", reason: " " }, coord).refusal).toBe("Say why it is reassigned");
    expect(run({ type: "dr/oppReassign", oppId: opp.id, owner: "st_lead", reason: "Owner on leave" }, coord).refusal).toBeUndefined();
  });

  test("a participant answers only for their own side; the reply is attached, the owner told, the stage untouched", () => {
    const asSeeker: Actor = { kind: "applicant", appId: seeker!.id };
    expect(run({ type: "dr/oppReply", oppId: opp.id, side: "provider", text: "All good" }, asSeeker).refusal).toBe("You can answer only for your own organisation");
    const asked = run({ type: "dr/oppRequest", oppId: opp.id, to: ["seeker"] }, owner);
    expect(asked.refusal).toBeUndefined();
    expect(asked.state.dealRoom.outbox[0]).toMatchObject({ to: seeker!.id, link: `/dr/${seeker!.id}?followups=1` });
    const r = run({ type: "dr/oppReply", oppId: opp.id, side: "seeker", text: "Data room shared on Monday" }, asSeeker, asked.state);
    expect(r.refusal).toBeUndefined();
    const o = r.state.dealRoom.opportunities.find((x) => x.id === opp.id)!;
    expect(o.updates.at(-1)).toMatchObject({ from: "seeker", text: "Data room shared on Monday" });
    expect(o.requests.at(-1)!.answeredAt).toBeTruthy();
    expect(o.stage).toBe(opp.stage);
    expect(r.state.dealRoom.outbox[0]).toMatchObject({ to: opp.owner, link: `/dealroom/opportunities/${opp.id}` });
    expect(provider).toBeDefined();
  });

  test("after the conversion end date every record is read-only", () => {
    const end = dr.configs[opp.eventId].rules.conversionEnd;
    const after = `${end.slice(0, 8)}${String(Number(end.slice(8)) + 1).padStart(2, "0")} 09:00`;
    expect(run({ type: "dr/oppNote", oppId: opp.id, text: "x" }, owner, seed, after).refusal).toBe(`Tracking ended on ${end}: the records are read-only`);
    expect(run({ type: "dr/oppReply", oppId: opp.id, side: "seeker", text: "x" }, { kind: "applicant", appId: seeker!.id }, seed, after).refusal).toMatch(/^Tracking ended/);
    expect(run({ type: "dr/oppReview", oppIds: [opp.id], note: "" }, lead, seed, after).refusal).toMatch(/^Tracking ended/);
  });
});
