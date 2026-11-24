/**
 * The scheduled jobs after the summit (M4.2): each runs once and on time, and the job log shows it. The weekly digest
 * goes on Monday at 08:00 and not a minute before; the monthly report on the 1st; an owner is told once that a next
 * action is overdue; the day after the conversion end the Deal Room is archived and read-only, and the last month's
 * report still goes; a second round, or a second worker, changes nothing. The lead reads the log.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { JobLog } from "@excursia/contracts/dealroom";
import { createDb } from "@excursia/db";
import { digestWeek, reportMonth } from "@excursia/domain/dealroom/conversion";
import { oppOpen } from "@excursia/domain/dealroom/logic";
import type { DrOpportunity } from "@excursia/domain/dealroom/types";
import { seed } from "@excursia/domain/seed";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { memoryMailer } from "../src/mail/mailer";
import { conversionJobs } from "../src/modules/pipeline";
import { createSeedRepo } from "../src/modules/seed/seed.repo";
import { demoRows, demoUserId } from "../src/modules/seed/seed.service";
import { toInstant } from "../src/persistence/time";
import { hashToken, newToken } from "../src/security/secrets";

const WEB = "https://events.example.co.ke";
const EV = "ev_ca3";
const END = seed.events.find((e) => e.id === EV)!.endDate;
const CONV = seed.dealRoom.configs[EV].rules.conversionEnd;

describe("when each job is due", () => {
  test("the digest: the latest Monday 08:00 passed, after the summit, up to the conversion end", () => {
    expect(digestWeek("2027-02-18", "2027-08-21", "2027-02-18 12:00")).toBeUndefined();
    expect(digestWeek("2027-02-18", "2027-08-21", "2027-02-22 07:59")).toBeUndefined();
    expect(digestWeek("2027-02-18", "2027-08-21", "2027-02-22 08:00")).toBe("2027-02-22");
    expect(digestWeek("2027-02-18", "2027-08-21", "2027-02-25 16:00")).toBe("2027-02-22");
    expect(digestWeek("2027-02-18", "2027-08-21", "2027-03-01 08:30")).toBe("2027-03-01");
    expect(digestWeek("2027-02-18", "2027-08-21", "2027-08-23 09:00")).toBeUndefined();
  });

  test("the monthly report: on the 1st at 08:00, for the month just ended, the last one after the conversion end", () => {
    expect(reportMonth("2027-02-18", "2027-08-21", "2027-02-28 09:00")).toBeUndefined();
    expect(reportMonth("2027-02-18", "2027-08-21", "2027-03-01 07:59")).toBeUndefined();
    expect(reportMonth("2027-02-18", "2027-08-21", "2027-03-01 08:00")).toBe("2027-02");
    expect(reportMonth("2027-02-18", "2027-08-21", "2027-03-15 10:00")).toBe("2027-02");
    expect(reportMonth("2027-02-18", "2027-08-21", "2027-09-01 08:00")).toBe("2027-08");
    expect(reportMonth("2027-02-18", "2027-08-21", "2027-10-01 08:00")).toBeUndefined();
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("the jobs, through the database", () => {
  const db = createDb(process.env.TEST_DATABASE_URL, 4);
  const seedRepo = createSeedRepo(db);
  const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: "unused", WEB_ORIGINS: WEB, AUTH_SECRET: Buffer.alloc(32, 3).toString("base64") });
  let clock = toInstant(seed.dealRoom.clock);
  const jobs = conversionJobs({ db, now: () => clock });
  let server: Server;
  let base = "";
  const at = (wall: string) => (clock = toInstant(wall));
  const runs = (job: string) => db.jobRun.findMany({ where: { job, scope: EV }, orderBy: { ranAt: "asc" } });
  const opps = async () => (await db.drOpportunity.findMany({ where: { eventId: EV } })).map((r) => r.record as unknown as DrOpportunity);

  async function call(method: string, path: string, staffId: string, body?: unknown) {
    const token = newToken();
    await db.session.create({ data: { tokenHash: hashToken(token), userId: demoUserId(staffId), createdAt: clock, lastSeenAt: clock, expiresAt: new Date(clock.getTime() + 86_400_000), stepUpAt: clock } });
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Cookie: `sid=${token}`, ...(method !== "GET" ? { Origin: WEB } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  }

  beforeAll(async () => {
    await seedRepo.replaceDemo(demoRows());
    await db.jobRun.deleteMany({ where: { scope: EV } });
    const app = createApp({ config, db, mailer: memoryMailer(), now: () => clock, logError: (e) => console.error(e) });
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await db.jobRun.deleteMany({ where: { scope: EV } });
    await seedRepo.removeDemo();
    await db.$disconnect();
  });

  test("nothing runs during the summit, nor before 08:00 on the Monday after it", async () => {
    at(`${END} 20:00`);
    expect(await jobs()).toEqual({ digests: 0, reports: 0, overdue: 0, archived: 0 });
    at("2027-02-22 07:59");
    expect((await jobs()).digests).toBe(0);
    expect(await runs("weekly_digest")).toHaveLength(0);
  });

  test("the weekly digest goes at 08:00 on Monday to each owner, once, and the log shows it once", async () => {
    at("2027-02-22 08:00");
    const owners = new Set((await opps()).filter(oppOpen).map((o) => o.owner));
    const r = await jobs();
    expect(r.digests).toBe(owners.size);
    const digests = await db.outboxMessage.findMany({ where: { eventId: EV, subject: { startsWith: "Weekly digest, 22 February" } } });
    expect(new Set(digests.map((m) => m.recipient))).toEqual(owners);
    // a second round that minute, and the next day: nothing new
    expect((await jobs()).digests).toBe(0);
    at("2027-02-23 09:00");
    expect((await jobs()).digests).toBe(0);
    expect(await db.outboxMessage.count({ where: { eventId: EV, subject: { startsWith: "Weekly digest" } } })).toBe(owners.size);
    expect(await runs("weekly_digest")).toMatchObject([{ period: "2027-02-22", count: owners.size }]);
  });

  test("the monthly report goes to the lead on the 1st, once", async () => {
    at("2027-03-01 08:00");
    expect((await jobs()).reports).toBe(1);
    expect((await jobs()).reports).toBe(0);
    expect(await db.outboxMessage.count({ where: { eventId: EV, recipient: "st_lead", subject: { startsWith: "Monthly conversion report, February 2027" } } })).toBe(1);
    expect(await runs("monthly_report")).toMatchObject([{ period: "2027-02" }]);
  });

  test("an owner is told once that a next action is overdue", async () => {
    // the day after the latest next action's date, every open one is overdue
    const latest = (await opps()).filter(oppOpen).map((o) => o.due).sort().pop()!;
    const day = new Date(new Date(`${latest}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    at(`${day} 08:05`);
    const open = (await opps()).filter(oppOpen);
    // the rounds so far already told the owners of next actions that had passed by then
    const untold = open.filter((o) => o.overdueTold !== o.due);
    const r = await jobs();
    expect(r.overdue).toBe(untold.length);
    expect((await opps()).filter(oppOpen).every((o) => o.overdueTold === o.due)).toBe(true);
    expect((await jobs()).overdue).toBe(0);
    expect(await db.outboxMessage.count({ where: { eventId: EV, subject: { startsWith: "A next action is overdue" } } })).toBe(open.length);
    expect((await runs("overdue_actions")).reduce((n, x) => n + x.count, 0)).toBe(open.length);
  });

  test("the day after the conversion end: archived once, read-only, and the last month's report still goes", async () => {
    at(`${CONV} 23:00`);
    expect((await jobs()).archived).toBe(0);
    const day = new Date(new Date(`${CONV}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    at(`${day} 00:05`);
    expect((await jobs()).archived).toBe(1);
    expect((await jobs()).archived).toBe(0);
    expect(await runs("archive")).toHaveLength(1);
    expect(await db.outboxMessage.count({ where: { eventId: EV, subject: "The Deal Room is archived: the post-summit pack is ready" } })).toBe(1);
    const open = (await opps()).find(oppOpen)!;
    const late = await call("POST", `/v1/pipeline/${EV}/${open.id}/notes`, "st_lead", { text: "After the end" });
    expect(late.status).toBe(409);
    const next1st = `${new Date(new Date(`${CONV.slice(0, 7)}-15T12:00:00Z`).setUTCMonth(new Date(`${CONV.slice(0, 7)}-15T12:00:00Z`).getUTCMonth() + 1)).toISOString().slice(0, 7)}-01`;
    at(`${next1st} 08:00`);
    expect((await jobs()).reports).toBe(1);
    expect((await runs("monthly_report")).map((r) => r.period)).toContain(CONV.slice(0, 7));
  });

  test("the lead reads the job log; a coordinator doesn't", async () => {
    const log = await call("GET", `/v1/dealroom/${EV}/jobs`, "st_lead");
    expect(log.status).toBe(200);
    const v = JobLog.parse(log.json);
    expect(v.archivedAt).toBeTruthy();
    expect(new Set(v.runs.map((r) => r.job))).toEqual(new Set(["weekly_digest", "overdue_actions", "monthly_report", "archive"]));
    expect((await call("GET", `/v1/dealroom/${EV}/jobs`, "st_coord1")).status).toBe(403);
  });
});
