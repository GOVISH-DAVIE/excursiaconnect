/**
 * Reminders before a session (M2.2, as the meetings' in M3.2): the worker sends one a day before and one half an hour
 * before, to the host and everyone who accepted, each once; a cancelled session gets none.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createDb } from "@excursia/db";
import { sessionReminderDue } from "@excursia/domain/dealroom/logic";
import { accepted } from "@excursia/domain/dealroom/sessions";
import type { DrSession } from "@excursia/domain/dealroom/types";
import { seed } from "@excursia/domain/seed";
import { addMinutes } from "@excursia/domain/time";
import { meetingJobs } from "../src/modules/meetings";
import { createSeedRepo } from "../src/modules/seed/seed.repo";
import { demoRows } from "../src/modules/seed/seed.service";
import { toInstant } from "../src/persistence/time";

const dr = seed.dealRoom;
/** a session ahead of the demo clock with people in it, not reminded yet */
const session = dr.sessions.find((s) => !s.cancelled && s.start > addMinutes(dr.clock, 25 * 60) && (s.host || accepted(s).length) && !s.reminded) as DrSession;
const people = [...new Set([...(session.host ? [session.host] : []), ...accepted(session)])];

describe("the rule: which reminder is due", () => {
  test("none before the day, the day's once, the half hour's once, none once it starts or if cancelled", () => {
    expect(sessionReminderDue(session, addMinutes(session.start, -25 * 60))).toBeUndefined();
    expect(sessionReminderDue(session, addMinutes(session.start, -23 * 60))).toBe("day");
    expect(sessionReminderDue({ ...session, reminded: { day: "x" } }, addMinutes(session.start, -23 * 60))).toBeUndefined();
    expect(sessionReminderDue({ ...session, reminded: { day: "x" } }, addMinutes(session.start, -20))).toBe("soon");
    expect(sessionReminderDue({ ...session, reminded: { day: "x", soon: "y" } }, addMinutes(session.start, -20))).toBeUndefined();
    expect(sessionReminderDue(session, session.start)).toBeUndefined();
    expect(sessionReminderDue({ ...session, cancelled: { by: "st_lead", at: "x", reason: "y" } }, addMinutes(session.start, -20))).toBeUndefined();
    expect(sessionReminderDue({ ...session, host: undefined, responses: {} }, addMinutes(session.start, -20))).toBeUndefined();
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("the worker's session reminders", () => {
  const db = createDb(process.env.TEST_DATABASE_URL, 4);
  const seedRepo = createSeedRepo(db);
  let clock = toInstant(dr.clock);
  const jobs = meetingJobs({ db, now: () => clock });
  const sent = (prefix: string) => db.outboxMessage.findMany({ where: { eventId: session.eventId, subject: { startsWith: prefix } }, select: { recipient: true } });

  beforeAll(async () => {
    await seedRepo.replaceDemo(demoRows());
  }, 60_000);

  afterAll(async () => {
    await seedRepo.removeDemo();
    await db.$disconnect();
  });

  test("a day before, then half an hour before: to the host and everyone who accepted, each once", async () => {
    expect(people.length).toBeGreaterThan(0);
    clock = toInstant(addMinutes(session.start, -23 * 60));
    await jobs();
    const day = await sent(`Reminder: ${session.title},`);
    expect(day.map((m) => m.recipient).sort()).toEqual([...people].sort());
    await jobs();
    expect(await sent(`Reminder: ${session.title},`)).toHaveLength(people.length);

    clock = toInstant(addMinutes(session.start, -20));
    await jobs();
    const soon = await sent(`${session.title} starts at ${session.start.slice(11)}`);
    expect(soon.map((m) => m.recipient).sort()).toEqual([...people].sort());
    await jobs();
    expect(await sent(`${session.title} starts at`)).toHaveLength(people.length);
    const stored = (await db.drSession.findUniqueOrThrow({ where: { id: session.id } })).record as unknown as DrSession;
    expect(stored.reminded?.day && stored.reminded?.soon).toBeTruthy();
  });
});
