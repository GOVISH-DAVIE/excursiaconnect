/**
 * The rows a write loads are kept and used again while the database holds the same rows (dealroom.repo.ts): the
 * next write under the lock reuses them, and any insert, update or delete made since, by anyone, loads them again.
 * The kept rows are read-only, so nothing can change them in place.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createDb } from "@excursia/db";
import { createSeedRepo } from "../src/modules/seed/seed.repo";
import { demoRows } from "../src/modules/seed/seed.service";
import { createDealRoomRepo, type EventStored } from "../src/modules/dealroom/dealroom.repo";

const EV = "ev_ca3";

describe.skipIf(!process.env.TEST_DATABASE_URL)("kept rows", () => {
  const db = createDb(process.env.TEST_DATABASE_URL, 4);
  const seedRepo = createSeedRepo(db);
  const repo = createDealRoomRepo(db);
  const load = () => repo.inEventLock(EV, async ({ stored }) => stored!);
  /** the application rows, with the summary columns the test changes */
  const apps = (s: EventStored) => s.dealRoom.apps as unknown as { id: string; ref: string }[];
  const appOf = (s: EventStored, id: string) => apps(s).find((a) => a.id === id)!;

  beforeAll(async () => {
    await seedRepo.replaceDemo(demoRows());
  }, 60_000);

  afterAll(async () => {
    await seedRepo.removeDemo();
    await db.$disconnect();
  });

  test("used again while nothing changed, and read-only", async () => {
    const first = await load();
    expect(await load()).toBe(first);
    expect(Object.isFrozen(first.dealRoom.apps)).toBe(true);
    expect(() => (first.dealRoom.apps as unknown[]).push({})).toThrow(TypeError);
  });

  test("loaded again after an update made outside any command", async () => {
    const before = await load();
    const app = apps(before)[0];
    await db.drApplication.update({ where: { id: app.id }, data: { ref: `${app.ref}-x` } });
    const after = await load();
    expect(after).not.toBe(before);
    expect(appOf(after, app.id).ref).toBe(`${app.ref}-x`);
    await db.drApplication.update({ where: { id: app.id }, data: { ref: app.ref } });
  });

  test("loaded again after a raw update that leaves every timestamp as it was", async () => {
    const before = await load();
    const app = apps(before)[1];
    await db.$executeRaw`UPDATE dr_application SET ref = ref || '-y' WHERE id = ${app.id}`;
    const after = await load();
    expect(after).not.toBe(before);
    expect(appOf(after, app.id).ref).toBe(`${app.ref}-y`);
    await db.$executeRaw`UPDATE dr_application SET ref = ${app.ref} WHERE id = ${app.id}`;
  });

  test("loaded again after an insert and after a delete", async () => {
    const before = await load();
    await db.outboxMessage.create({ data: { id: "msg_kept_rows_test", eventId: EV, recipient: "st_lead", channel: "email", subject: "Kept rows", link: "/dealroom/live", status: "queued" } });
    const added = await load();
    expect(added).not.toBe(before);
    expect(added.dealRoom.outbox.some((m) => m.id === "msg_kept_rows_test")).toBe(true);
    await db.outboxMessage.delete({ where: { id: "msg_kept_rows_test" } });
    const removed = await load();
    expect(removed).not.toBe(added);
    expect(removed.dealRoom.outbox.some((m) => m.id === "msg_kept_rows_test")).toBe(false);
  });

  test("loaded again after a change to the event or the settings", async () => {
    const before = await load();
    await db.$executeRaw`UPDATE event SET name = name WHERE id = ${EV}`;
    const touched = await load();
    expect(touched).not.toBe(before);
    await db.$executeRaw`UPDATE dr_config SET record = record WHERE event_id = ${EV}`;
    expect(await load()).not.toBe(touched);
  });
});
