/**
 * The pipeline (M4.1), through the API: the list, read from the opportunity table's own columns, matches the records
 * one by one; who sees all of it, who sees their own and who sees none; an owner works a record through the rules,
 * each refusal with its reason, and the due-date column keeps in step; the monthly review; a participant asked for an
 * update answers from their own page, never seeing the stage or the team's notes; and after the conversion end date
 * the records are read-only.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ErrorBody } from "@excursia/contracts/http";
import { MyFollowUps, OppView, PipelineView } from "@excursia/contracts/pipeline";
import { createDb } from "@excursia/db";
import { oppOpen, oppParties } from "@excursia/domain/dealroom/logic";
import type { DrOpportunity } from "@excursia/domain/dealroom/types";
import { seed } from "@excursia/domain/seed";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { memoryMailer } from "../src/mail/mailer";
import { createSeedRepo } from "../src/modules/seed/seed.repo";
import { demoRows, demoUserId } from "../src/modules/seed/seed.service";
import { toInstant } from "../src/persistence/time";
import { hashToken, newToken } from "../src/security/secrets";

const WEB = "https://events.example.co.ke";
const EV = "ev_ca3";
const SLUG = "connected-africa-3";
const dr = seed.dealRoom;
const T = `/v1/pipeline/${EV}`;

/** An open opportunity a reviewer owns, with both sides on record. */
const opp = dr.opportunities.find((o) => oppOpen(o) && o.owner === "st_rev1" && oppParties(dr, o).seeker?.contact?.email)!;
const { seeker } = oppParties(dr, opp);
/** Another one, not the reviewer's. */
const others = dr.opportunities.find((o) => oppOpen(o) && o.owner !== "st_rev1")!;

describe.skipIf(!process.env.TEST_DATABASE_URL)("the pipeline", () => {
  const db = createDb(process.env.TEST_DATABASE_URL, 4);
  const seedRepo = createSeedRepo(db);
  const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: "unused", WEB_ORIGINS: WEB, AUTH_SECRET: Buffer.alloc(32, 4).toString("base64") });
  let clock = toInstant(dr.clock);
  let server: Server;
  let base = "";
  const cookies: Record<string, string> = {};
  const users: string[] = [];

  async function call(method: string, path: string, who: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? "", ...(method !== "GET" ? { Origin: WEB } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  }
  const reason = (r: { json: unknown }) => ErrorBody.parse(r.json).error.message;
  async function signedIn(userId: string) {
    const token = newToken();
    await db.session.create({ data: { tokenHash: hashToken(token), userId, createdAt: clock, lastSeenAt: clock, expiresAt: new Date(clock.getTime() + 400 * 86_400_000), stepUpAt: clock } });
    return `sid=${token}`;
  }
  const record = async (id: string) => (await db.drOpportunity.findUniqueOrThrow({ where: { id } }));

  beforeAll(async () => {
    await seedRepo.replaceDemo(demoRows());
    for (const id of ["st_lead", "st_rev1", "st_coord1", "st_ops1", "st_mom1"]) cookies[id] = await signedIn(demoUserId(id));
    const u = await db.user.upsert({ where: { email: seeker!.contact!.email }, create: { kind: "participant", email: seeker!.contact!.email, name: seeker!.org.name }, update: {} });
    users.push(u.id);
    cookies.seeker = await signedIn(u.id);
    const app = createApp({ config, db, mailer: memoryMailer(), now: () => clock, logError: (e) => console.error(e) });
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await db.session.deleteMany({ where: { userId: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users }, demo: false } });
    await seedRepo.removeDemo();
    await db.$disconnect();
  });

  test("the list matches its records, one by one", async () => {
    const v = PipelineView.parse((await call("GET", T, "st_lead")).json);
    const rows = await db.drOpportunity.findMany({ where: { eventId: EV } });
    expect(v.scope).toBe("all");
    expect(v.rows).toHaveLength(rows.length);
    for (const r of rows) {
      const o = r.record as unknown as DrOpportunity;
      const row = v.rows.find((x) => x.id === r.id)!;
      expect({ stage: row.stage, owner: row.owner.id, due: row.due, next: row.nextAction }).toEqual({ stage: o.stage, owner: o.owner, due: o.due || null, next: o.nextAction });
      // the columns the list reads agree with the record they summarise
      expect({ stage: r.stage, owner: r.ownerId, closed: r.closed, due: r.due?.toISOString().slice(0, 10) ?? null }).toEqual({ stage: o.stage, owner: o.owner, closed: !!o.closed, due: o.due || null });
    }
    expect(v.counts.open).toBe(rows.filter((r) => oppOpen(r.record as unknown as DrOpportunity)).length);
    expect(Object.keys(v.values).length).toBeGreaterThan(0);
  });

  test("the lead and coordinators see all of it; a reviewer, their own; operations and oversight, none", async () => {
    expect(PipelineView.parse((await call("GET", T, "st_coord1")).json).scope).toBe("all");
    const mine = PipelineView.parse((await call("GET", T, "st_rev1")).json);
    expect(mine.scope).toBe("mine");
    expect(mine.rows.length).toBeGreaterThan(0);
    expect(mine.rows.every((r) => r.owner.id === "st_rev1")).toBe(true);
    expect((await call("GET", `${T}/${opp.id}`, "st_rev1")).status).toBe(200);
    expect((await call("GET", `${T}/${others.id}`, "st_rev1")).status).toBe(404);
    expect((await call("GET", T, "st_ops1")).status).toBe(403);
    const oversight = await call("GET", T, "st_mom1");
    expect(oversight.status).toBe(403);
    expect(reason(oversight)).toMatch(/reports/);
  });

  test("the owner works the record through the rules, each refusal with its reason; the due column keeps in step", async () => {
    const due = "2027-03-01";
    const next = OppView.parse((await call("POST", `${T}/${opp.id}/next`, "st_rev1", { nextAction: "Send the data room link", due })).json);
    expect(next).toMatchObject({ nextAction: "Send the data room link", due });
    expect((await record(opp.id)).due?.toISOString().slice(0, 10)).toBe(due);

    const bare = await call("POST", `${T}/${opp.id}/stage`, "st_rev1", { stage: "Negotiation", evidence: "" });
    expect(bare.status).toBe(409);
    expect(reason(bare)).toMatch(/^Negotiation needs its evidence/);
    expect(OppView.parse((await call("POST", `${T}/${opp.id}/stage`, "st_rev1", { stage: "Diligence", evidence: "Provider asked for audited accounts" })).json).stage).toBe("Diligence");
    expect((await record(opp.id)).stage).toBe("Diligence");

    const noAmount = await call("POST", `${T}/${opp.id}/outcomes`, "st_rev1", { kind: "Signed commitment", date: dr.clock.slice(0, 10), evidence: "Signed term sheet" });
    expect(reason(noAmount)).toBe("Signed commitment needs an amount and a currency");
    const signed = OppView.parse(
      (await call("POST", `${T}/${opp.id}/outcomes`, "st_rev1", { kind: "Signed commitment", date: dr.clock.slice(0, 10), evidence: "Signed term sheet", amount: 750000, currency: "USD", instrument: "Debt and credit" })).json,
    );
    expect(signed.outcomes.at(-1)).toMatchObject({ kind: "Signed commitment", amount: 750000, currency: "USD" });
    // someone else's record is not theirs to work
    expect((await call("POST", `${T}/${others.id}/notes`, "st_rev1", { text: "x" })).status).toBe(404);
    // the lead may work any of them
    expect((await call("POST", `${T}/${others.id}/notes`, "st_lead", { text: "Checked with the owner" })).status).toBe(200);
  });

  test("the monthly review: the lead or a coordinator marks open ones reviewed, once a month", async () => {
    expect((await call("POST", `${T}/review`, "st_rev1", { oppIds: [others.id] })).status).toBe(403);
    const v = PipelineView.parse((await call("GET", T, "st_coord1")).json);
    const two = v.rows.filter((r) => !r.stage.startsWith("Closed") && !r.reviewedThisMonth).slice(0, 2).map((r) => r.id);
    expect((await call("POST", `${T}/review`, "st_coord1", { oppIds: two, note: "On track" })).json).toEqual({ reviewed: 2 });
    const again = await call("POST", `${T}/review`, "st_coord1", { oppIds: two });
    expect(again.status).toBe(409);
    const after = PipelineView.parse((await call("GET", T, "st_coord1")).json);
    expect(after.rows.filter((r) => two.includes(r.id)).every((r) => r.reviewedThisMonth)).toBe(true);
  });

  test("a participant asked for an update answers from their page; they never see the stage or the team's notes", async () => {
    await call("POST", `${T}/${opp.id}/notes`, "st_rev1", { text: "Internal: sponsor is nervous about FX" });
    expect(OppView.parse((await call("POST", `${T}/${opp.id}/requests`, "st_rev1", { to: ["seeker"] })).json).requests.at(-1)).toMatchObject({ to: "seeker", answeredAt: null });
    expect(await db.outboxMessage.count({ where: { recipient: seeker!.id, link: `/dr/${seeker!.id}?followups=1` } })).toBe(1);

    const page = await call("GET", `/v1/follow-ups/${SLUG}`, "seeker");
    expect(page.status).toBe(200);
    const mine = MyFollowUps.parse(page.json);
    const item = mine.items.find((x) => x.id === opp.id)!;
    expect(item.requests[0]).toMatchObject({ answeredAt: null });
    const text = JSON.stringify(page.json);
    expect(text).not.toMatch(/Diligence|nervous|audited|Negotiation|stage/i);

    const sent = MyFollowUps.parse((await call("POST", `/v1/follow-ups/${SLUG}/${opp.id}/reply`, "seeker", { text: "Accounts sent on Friday" })).json);
    expect(sent.items.find((x) => x.id === opp.id)).toMatchObject({ sent: [expect.objectContaining({ text: "Accounts sent on Friday" })], requests: [expect.objectContaining({ answeredAt: expect.any(String) })] });
    const team = OppView.parse((await call("GET", `${T}/${opp.id}`, "st_rev1")).json);
    expect(team.updates.at(-1)).toMatchObject({ from: "seeker", text: "Accounts sent on Friday" });
    expect(team.stage).toBe("Diligence");
    expect(await db.outboxMessage.count({ where: { recipient: opp.owner, subject: "A participant sent an update on an opportunity you own" } })).toBeGreaterThanOrEqual(1);
    // someone else's follow-up isn't theirs to answer
    const notMine = dr.opportunities.find((o) => { const p = oppParties(dr, o); return p.seeker?.id !== seeker!.id && p.provider?.id !== seeker!.id; })!;
    expect((await call("POST", `/v1/follow-ups/${SLUG}/${notMine.id}/reply`, "seeker", { text: "x" })).status).toBe(404);
    // and the team's pipeline isn't a participant's
    expect((await call("GET", T, "seeker")).status).toBe(403);
  });

  test("after the conversion end date the records are read-only", async () => {
    const end = dr.configs[EV].rules.conversionEnd;
    clock = toInstant(`${end} 23:59`);
    clock = new Date(clock.getTime() + 60 * 60_000);
    // a sign-in from that day: the earlier ones have long gone idle
    cookies.st_lead = await signedIn(demoUserId("st_lead"));
    const v = PipelineView.parse((await call("GET", T, "st_lead")).json);
    expect(v.event.readOnly).toBe(true);
    const r = await call("POST", `${T}/${opp.id}/notes`, "st_lead", { text: "Late note" });
    expect(r.status).toBe(409);
    expect(reason(r)).toBe(`Tracking ended on ${end}: the records are read-only`);
    expect(OppView.parse((await call("GET", `${T}/${opp.id}`, "st_lead")).json).can).toEqual({ work: false, reassign: false, review: false });
  });
});
