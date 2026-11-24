/**
 * The reports (M4.3), through the API: oversight reads every report and every CSV without a refusal; each role reads
 * the reports of its own work and is refused the others, with the reason; the figures agree with the records, worked
 * out again here with the rules' own definitions, and every breakdown adds up to its total; the CSV is the table; the
 * post-summit pack is the lead's, one row per opportunity.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ErrorBody } from "@excursia/contracts/http";
import { REPORTS, ReportTable, ReportsIndex, type ReportKey } from "@excursia/contracts/reports";
import { splitCsv } from "@excursia/domain/csv";
import { createDb } from "@excursia/db";
import { bothAccepted, funnel, oppOpen } from "@excursia/domain/dealroom/logic";
import { seed } from "@excursia/domain/seed";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { memoryMailer } from "../src/mail/mailer";
import { stateOf } from "../src/modules/dealroom/dealroom.commands";
import { createDealRoomRepo } from "../src/modules/dealroom/dealroom.repo";
import { createSeedRepo } from "../src/modules/seed/seed.repo";
import { demoRows, demoUserId } from "../src/modules/seed/seed.service";
import { toInstant } from "../src/persistence/time";
import { hashToken, newToken } from "../src/security/secrets";

const WEB = "https://events.example.co.ke";
const EV = "ev_ca3";
const T = `/v1/reports/${EV}`;
const STAFF = { lead: "st_lead", reviewer: "st_rev1", operations: "st_ops1", coordinator: "st_coord1", oversight: "st_mom1" } as const;

describe.skipIf(!process.env.TEST_DATABASE_URL)("the reports", () => {
  const db = createDb(process.env.TEST_DATABASE_URL, 4);
  const seedRepo = createSeedRepo(db);
  const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: "unused", WEB_ORIGINS: WEB, AUTH_SECRET: Buffer.alloc(32, 2).toString("base64") });
  const clock = toInstant(seed.dealRoom.clock);
  let server: Server;
  let base = "";
  const cookies: Record<string, string> = {};

  async function get(path: string, who: string) {
    const res = await fetch(`${base}${path}`, { headers: { Cookie: cookies[who] ?? "" } });
    const text = await res.text();
    return { status: res.status, type: res.headers.get("content-type") ?? "", text, json: res.headers.get("content-type")?.includes("json") && text ? JSON.parse(text) : undefined };
  }
  const table = async (r: ReportKey, who: string = STAFF.lead, by?: string) => ReportTable.parse((await get(`${T}/${r}${by ? `?by=${by}` : ""}`, who)).json);
  /** The state the rules see, from the same database, to check the reports against. */
  const state = async () => stateOf(EV, (await createDealRoomRepo(db).load(EV))!, seed.dealRoom.clock);

  beforeAll(async () => {
    await seedRepo.replaceDemo(demoRows());
    for (const id of Object.values(STAFF)) {
      const token = newToken();
      await db.session.create({ data: { tokenHash: hashToken(token), userId: demoUserId(id), createdAt: clock, lastSeenAt: clock, expiresAt: new Date(clock.getTime() + 86_400_000), stepUpAt: clock } });
      cookies[id] = `sid=${token}`;
    }
    const app = createApp({ config, db, mailer: memoryMailer(), now: () => clock, logError: (e) => console.error(e) });
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await seedRepo.removeDemo();
    await db.$disconnect();
  });

  test("oversight reads every report and every CSV without a refusal, but not the pack", async () => {
    const i = ReportsIndex.parse((await get(T, STAFF.oversight)).json);
    expect(i.reports.map((r) => r.key)).toEqual([...REPORTS]);
    expect(i.pack).toBe(false);
    for (const r of REPORTS) {
      const t = await table(r, STAFF.oversight);
      for (const b of t.breakdowns) expect((await get(`${T}/${r}?by=${b.key}`, STAFF.oversight)).status).toBe(200);
      const csv = await get(`${T}/${r}.csv`, STAFF.oversight);
      expect({ r, status: csv.status, type: csv.type.split(";")[0] }).toEqual({ r, status: 200, type: "text/csv" });
    }
    const pack = await get(`${T}/pack.csv`, STAFF.oversight);
    expect(pack.status).toBe(403);
  });

  test("each role reads the reports of its own work, and is told why not the others", async () => {
    const reads = async (who: string) => ReportsIndex.parse((await get(T, who)).json).reports.map((r) => r.key);
    expect(await reads(STAFF.reviewer)).toEqual(["mobilisation", "qualification", "verification", "matchmaking"]);
    expect(await reads(STAFF.operations)).toEqual(["meetings", "daily"]);
    expect(await reads(STAFF.coordinator)).toEqual(["matchmaking", "meetings", "daily", "conversion"]);
    expect(await reads(STAFF.lead)).toEqual([...REPORTS]);
    const no = await get(`${T}/conversion`, STAFF.reviewer);
    expect(no.status).toBe(403);
    expect(ErrorBody.parse(no.json).error.message).toBe("Your role, Reviewer, doesn't read the conversion report.");
    expect((await get(`${T}/qualification.csv`, STAFF.operations)).status).toBe(403);
    expect((await get(`${T}/pack.csv`, STAFF.coordinator)).status).toBe(403);
  });

  test("the figures agree with the records, by the rules' own definitions", async () => {
    const s = await state();
    const dr = s.dealRoom;
    const f = funnel(dr, EV);
    const q = (await table("qualification")).total.values;
    expect({ submitted: q.submitted, qualified: q.qualified, conditional: q.conditional, ready: q.ready, inReview: q.inReview }).toEqual({ submitted: f.submitted, qualified: f.approved, conditional: f.conditional, ready: f.ready, inReview: f.inReview });
    const m = (await table("mobilisation")).total.values;
    expect({ leads: m.leads, started: m.started, submitted: m.submitted }).toEqual({ leads: f.leads, started: f.started, submitted: f.submitted });
    const v = (await table("verification")).total.values;
    expect({ verified: v.verified, nda: v.nda, kyc: v.kyc }).toEqual({ verified: f.verified, nda: f.ndaSigned, kyc: f.kycPending });
    expect((await table("matchmaking")).total.values.accepted).toBe(dr.matches.filter((x) => x.eventId === EV && bothAccepted(x)).length);
    const mt = (await table("meetings")).total.values;
    const meetings = dr.meetings.filter((x) => x.eventId === EV);
    expect({ held: mt.held, noShow: mt.noShow, cancelled: mt.cancelled }).toEqual({ held: meetings.filter((x) => x.status === "Held").length, noShow: meetings.filter((x) => x.status === "No-show").length, cancelled: meetings.filter((x) => x.status === "Cancelled").length });
    const c = (await table("conversion")).total.values;
    expect(c.open).toBe(dr.opportunities.filter((o) => o.eventId === EV && oppOpen(o)).length);
    const i = ReportsIndex.parse((await get(T, STAFF.lead)).json);
    expect(i.funnel.find((x) => x.label === "Applicants")?.value).toBe(f.submitted);
    expect(i.targets.find((x) => x.label === "Qualified counterparties")).toMatchObject({ value: f.qualified, target: 150 });
  });

  test("every breakdown of every report adds up to its total", async () => {
    for (const r of REPORTS) {
      const first = await table(r);
      for (const b of first.breakdowns) {
        const t = await table(r, STAFF.lead, b.key);
        for (const col of t.columns.filter((x) => x.kind === "count" || x.kind === "money")) {
          const sum = t.rows.reduce((n, row) => n + (row.values[col.key] ?? 0), 0);
          expect({ r, by: b.key, col: col.key, sum }).toEqual({ r, by: b.key, col: col.key, sum: t.total.values[col.key] ?? 0 });
        }
      }
    }
  });

  test("the CSV is the table: its breakdown, its columns, a row per group and the total", async () => {
    const t = await table("meetings", STAFF.lead, "room");
    const csv = splitCsv((await get(`${T}/meetings.csv?by=room`, STAFF.lead)).text.replace(/^﻿/, ""));
    expect(csv[0]).toEqual(["Room", ...t.columns.map((c) => c.label)]);
    expect(csv).toHaveLength(t.rows.length + 2);
    expect(csv.at(-1)![0]).toBe("All");
  });

  test("the post-summit pack: the lead's, one row per opportunity with its stage dates and outcome values", async () => {
    const r = await get(`${T}/pack.csv`, STAFF.lead);
    expect(r.status).toBe(200);
    const csv = splitCsv(r.text.replace(/^﻿/, ""));
    expect(csv[0].slice(0, 6)).toEqual(["Opportunity", "Seeker", "Provider", "Owner", "Stage", "Follow-up"]);
    const opps = (await state()).dealRoom.opportunities.filter((o) => o.eventId === EV);
    expect(csv).toHaveLength(opps.length + 1);
    expect(new Set(csv.slice(1).map((x) => x[0]))).toEqual(new Set(opps.map((o) => o.id)));
    expect(csv.slice(1).every((x) => x[1] && x[2])).toBe(true);
  });
});
