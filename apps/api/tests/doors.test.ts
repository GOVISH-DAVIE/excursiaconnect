/**
 * The room doors (M2.2), through the API: a scanner standing at a room gets that room's day with the badge list; a
 * badge opens for its holder's meeting or session there, which records the arrival or attendance with the scan, once;
 * what a PIN can't waive; a desk team member's PIN letting someone through, never from the offline queue, and a
 * wrong one recording nothing; a scan queued offline decided at its own time; the same scan sent twice at once.
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { BadgeList, ScanResults } from "@excursia/contracts/scan";
import { createDb } from "@excursia/db";
import { bothAccepted, sessionHolds } from "@excursia/domain/dealroom/logic";
import type { DrMeeting, DrSession } from "@excursia/domain/dealroom/types";
import { seed } from "@excursia/domain/seed";
import { addMinutes } from "@excursia/domain/time";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { memoryMailer } from "../src/mail/mailer";
import { createSeedRepo } from "../src/modules/seed/seed.repo";
import { demoRows, demoUserId } from "../src/modules/seed/seed.service";
import { toInstant } from "../src/persistence/time";
import { hashToken, newToken } from "../src/security/secrets";

const WEB = "https://events.example.co.ke";
const EV = "ev_ca3";
const dr = seed.dealRoom;
const delegateCode = (appId: string) => seed.delegates.find((d) => d.id === dr.apps.find((a) => a.id === appId)?.delegateId)?.badgeCode;

/** A confirmed meeting in a room on a summit day, both sides with badges, nobody arrived. */
const meeting = dr.meetings.find((m) => {
  const x = dr.matches.find((y) => y.id === m.matchId)!;
  return m.status === "Confirmed" && m.roomId && !m.link && m.start >= "2027-02-16" && bothAccepted(x) && delegateCode(x.seekerId) && delegateCode(x.providerId) && !m.arrivals.seeker && !m.arrivals.provider;
}) as DrMeeting;
const match = dr.matches.find((x) => x.id === meeting.matchId)!;
const [seekerCode, providerCode] = [delegateCode(match.seekerId)!, delegateCode(match.providerId)!];
/** someone with a badge and nothing in the meeting's room that day */
const stranger = dr.apps.find((a) => {
  if (a.eventId !== EV || !delegateCode(a.id) || a.id === match.seekerId || a.id === match.providerId) return false;
  const mine = (m: DrMeeting) => dr.matches.some((x) => x.id === m.matchId && (x.seekerId === a.id || x.providerId === a.id));
  return !dr.meetings.some((m) => m.roomId === meeting.roomId && m.start.slice(0, 10) === meeting.start.slice(0, 10) && mine(m)) && !dr.sessions.some((s) => s.roomId === meeting.roomId && sessionHolds(s, a.id));
})!;
/** a session on a summit day with someone on its list who hasn't attended */
const session = dr.sessions.find((s) => !s.cancelled && s.start >= "2027-02-16" && Object.keys(s.responses).some((id) => sessionHolds(s, id) && delegateCode(id) && !s.attended.includes(id))) as DrSession;
const guest = Object.keys(session.responses).find((id) => sessionHolds(session, id) && delegateCode(id) && !session.attended.includes(id))!;

describe.skipIf(!process.env.TEST_DATABASE_URL)("the room doors", () => {
  const db = createDb(process.env.TEST_DATABASE_URL, 6);
  const seedRepo = createSeedRepo(db);
  const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: "unused", WEB_ORIGINS: WEB, AUTH_SECRET: Buffer.alloc(32, 5).toString("base64") });
  let clock = toInstant(addMinutes(meeting.start, -10));
  let server: Server;
  let base = "";
  const jar: Record<string, { sid?: string; scanner?: string }> = {};
  const ROOM = `room:${meeting.roomId}`;

  async function call(method: string, path: string, who: string, body?: unknown) {
    const c = jar[who] ?? {};
    const cookie = [c.sid && `sid=${c.sid}`, c.scanner && `scanner=${c.scanner}`].filter(Boolean).join("; ");
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method !== "GET" ? { Origin: WEB } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const set of res.headers.getSetCookie()) {
      const m = /^(sid|scanner)=([^;]*)/.exec(set);
      if (m) jar[who] = { ...jar[who], [m[1]]: m[2] || undefined };
    }
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  }
  type Extra = { id?: string; at?: string; offline?: boolean; post?: string; override?: { staffId: string; pin: string; reason: string } };
  const scanAll = async (scans: (Extra & { code: string })[]) => {
    const r = await call("POST", `/v1/scan/${EV}/scans`, "ops", { scans: scans.map((s) => ({ id: s.id ?? randomUUID(), code: s.code, at: s.at ?? clock.toISOString(), offline: s.offline ?? false, post: s.post ?? ROOM, override: s.override })) });
    expect(r.status).toBe(200);
    return ScanResults.parse(r.json).results;
  };
  const scan = async (code: string, extra: Extra = {}) => (await scanAll([{ code, ...extra }]))[0];
  const meetingNow = async () => (await db.drMeeting.findUniqueOrThrow({ where: { id: meeting.id } })).record as unknown as DrMeeting;
  const sessionNow = async () => (await db.drSession.findUniqueOrThrow({ where: { id: session.id } })).record as unknown as DrSession;

  beforeAll(async () => {
    await seedRepo.replaceDemo(demoRows());
    const token = newToken();
    await db.session.create({ data: { tokenHash: hashToken(token), userId: demoUserId("st_ops1"), createdAt: clock, lastSeenAt: clock, expiresAt: new Date(clock.getTime() + 7 * 86_400_000), stepUpAt: clock } });
    jar.ops = { sid: token };
    const app = createApp({ config, db, mailer: memoryMailer(), now: () => clock, logError: (e) => console.error(e) });
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await call("PUT", "/v1/scan/pin", "ops", { pin: "480913" })).status).toBe(204);
    expect((await call("POST", `/v1/scan/${EV}/devices`, "ops", { name: "Door tablet" })).status).toBe(201);
    expect((await call("POST", "/v1/scan/device/signin", "ops", { staffId: "st_ops1", pin: "480913" })).status).toBe(200);
    // the provider not through the desk yet; the seeker and the stranger through it first
    const provider = await db.delegate.findFirstOrThrow({ where: { badge: { code: providerCode } } });
    await db.delegate.update({ where: { id: provider.id }, data: { accredited: false, record: { ...(provider.record as object), accredited: false, status: "Confirmed", checkIns: [] } } });
    await db.arrival.deleteMany({ where: { delegateId: provider.id } });
    for (const code of [seekerCode, stranger && delegateCode(stranger.id)!]) expect((await scan(code, { post: "desk" })).verdict).toBe("allow");
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await db.scannerPin.deleteMany({ where: { userId: demoUserId("st_ops1") } });
    await seedRepo.removeDemo();
    await db.$disconnect();
  }, 60_000);

  test("at a room's door the scanner gets that room's day; an unknown room is refused", async () => {
    const r = await call("GET", `/v1/scan/${EV}/badges?post=${ROOM}`, "ops");
    expect(r.status).toBe(200);
    const list = BadgeList.parse(r.json);
    expect(list.rooms.some((x) => x.id === meeting.roomId)).toBe(true);
    expect(list.door?.room.id).toBe(meeting.roomId);
    expect(list.door?.items.find((i) => i.id === meeting.id)).toMatchObject({ kind: "meeting", holders: expect.arrayContaining([seekerCode.toLowerCase(), providerCode.toLowerCase()]), inside: [] });
    expect(BadgeList.parse((await call("GET", `/v1/scan/${EV}/badges`, "ops")).json).door).toBeNull();
    expect((await call("GET", `/v1/scan/${EV}/badges?post=room:r_nowhere`, "ops")).status).toBe(404);
  });

  test("the seeker's badge opens for their meeting and records their arrival with the scan, once", async () => {
    const id = randomUUID();
    const first = await scan(seekerCode, { id });
    expect(first).toMatchObject({ verdict: "allow", outcome: "meeting", duplicate: false });
    expect((await meetingNow()).arrivals.seeker).toBeTruthy();
    expect(await db.scan.findUnique({ where: { id } })).toMatchObject({ post: ROOM, verdict: "allow" });
    expect(await scan(seekerCode, { id })).toMatchObject({ verdict: "allow", duplicate: true });
    expect(await scan(seekerCode)).toMatchObject({ verdict: "allow", outcome: "again" });
    const after = await meetingNow();
    expect(after.history.filter((h) => /scanned in at the room door/.test(h.what))).toHaveLength(1);
  });

  test("what a PIN doesn't let through: a badge not through the desk", async () => {
    const r = await scan(providerCode, { override: { staffId: "st_ops1", pin: "480913", reason: "Their match is waiting" } });
    expect(r).toMatchObject({ verdict: "deny", waivable: false });
    expect(r.reason).toMatch(/^Not accredited yet.*A PIN doesn't let this through$/);
  });

  test("someone with nothing here: refused, with where they are expected; a wrong PIN records nothing; the right one lets them in", async () => {
    const code = delegateCode(stranger.id)!;
    const no = await scan(code);
    expect(no).toMatchObject({ verdict: "deny", outcome: "nothing_here", waivable: true });
    const wrongId = randomUUID();
    const wrong = await scan(code, { id: wrongId, override: { staffId: "st_ops1", pin: "111112", reason: "Guest of the provider" } });
    expect(wrong).toMatchObject({ verdict: "deny", outcome: "pin", reason: "That PIN isn't right." });
    expect(await db.scan.findUnique({ where: { id: wrongId } })).toBeNull();
    const okId = randomUUID();
    const ok = await scan(code, { id: okId, override: { staffId: "st_ops1", pin: "480913", reason: "Guest of the provider" } });
    expect(ok).toMatchObject({ verdict: "allow", outcome: "override" });
    expect(ok.reason).toMatch(/^Let in by .+: Guest of the provider$/);
    expect((await db.scan.findUniqueOrThrow({ where: { id: okId } })).reason).toBe(ok.reason);
    // an override from the offline queue isn't taken: the PIN is checked as it happens
    expect(await scan(code, { offline: true, override: { staffId: "st_ops1", pin: "480913", reason: "Guest" } })).toMatchObject({ verdict: "deny", outcome: "nothing_here" });
  });

  test("a scan from the offline queue is decided at its own time; sent twice at once, it is recorded once", async () => {
    expect((await scan(providerCode, { post: "desk" })).verdict).toBe("allow");
    clock = toInstant(addMinutes(meeting.end, 30));
    // after the meeting, the door is shut to it; the queued scan was made inside its window
    expect(await scan(providerCode)).toMatchObject({ verdict: "deny" });
    const at = toInstant(addMinutes(meeting.start, 3)).toISOString();
    const id = randomUUID();
    const both = await Promise.all([scanAll([{ code: providerCode, id, at, offline: true }]), scanAll([{ code: providerCode, id, at, offline: true }])]);
    expect(both.map((r) => r[0].verdict)).toEqual(["allow", "allow"]);
    expect(both.filter((r) => r[0].duplicate)).toHaveLength(1);
    expect((await meetingNow()).arrivals.provider).toBe(addMinutes(meeting.start, 3));
    expect(await db.scan.count({ where: { id } })).toBe(1);
  });

  test("a session's door counts the attendance of someone on its list", async () => {
    clock = toInstant(addMinutes(session.start, -5));
    const code = delegateCode(guest)!;
    expect((await scan(code, { post: "desk" })).verdict).toBe("allow");
    const r = await scan(code, { post: `room:${session.roomId}` });
    expect(r).toMatchObject({ verdict: "allow", outcome: "session" });
    expect((await sessionNow()).attended).toContain(guest);
    expect(await scan(code, { post: `room:${session.roomId}` })).toMatchObject({ verdict: "allow", outcome: "again" });
  });
});
