/**
 * Scanning at the Deal Room desk (backend-plan.md, M2.2).
 *
 * - Devices: someone on the desk's team (the lead, operations, a coordinator), signed in with their password and
 *   authenticator, enrols the tablet in front of them. It gets a random secret in an HttpOnly cookie, kept here as
 *   a hash: only an enrolled device takes PINs. Retiring it signs out whoever is on it.
 * - PINs: each of them sets their own six digits from the workspace, hashed like a password. Five wrong PINs lock
 *   that person's PIN for 15 minutes; ten wrong PINs on one device lock the device for 15 minutes.
 * - The scanner's session (auth.service.ts, `scannerSession`) only scans, for this event on this device, and an
 *   hour without a scan ends it.
 * - Scans: each with an id the device made, so sending it again (a retry, the offline queue) records it once. The
 *   device's own time is kept when it is plausible (up to a day old, not ahead of the server); otherwise the
 *   server's. The verdict is the server's, from the desk rule (domain core/desk.ts) the device also runs offline.
 * - Room doors (M2.2): a scanner may stand at a room's door instead of the desk. There a badge opens for the
 *   holder's meeting or session in that room (domain dealroom/door.ts, the rule the device also runs offline), and
 *   the arrival or attendance is written through the Deal Room's rules with the scan, in one transaction, at the
 *   scan's own time. A refusal staff may waive goes through with a desk team member's own PIN and a reason; a wrong
 *   PIN counts towards the same lockouts as signing in.
 */
import { createHash, randomBytes } from "node:crypto";
import type { BadgeList, DevicesView, DeviceView, DoorOverride, EnrolDeviceInput, Post, ScanInput, ScannerHome, ScanResults, ScannerSignInInput } from "@excursia/contracts/scan";
import type { Action } from "@excursia/domain/core/reducer";
import { nairobiNow } from "@excursia/domain/ctx";
import { DOOR_OPENS_MIN, doorItems, doorVerdict, nextFor, type DoorVerdict } from "@excursia/domain/dealroom/door";
import { addMinutes } from "@excursia/domain/time";
import type { AppState } from "@excursia/domain/types";
import { HttpError } from "../../http/errors";
import { checkPassword, hashPassword } from "../../security/passwords";
import { sameDigest } from "../../security/secrets";
import type { AuthService, ClientMeta, Issued, Resolved } from "../auth/auth.service";
import { DuplicateScan, stateOf, type Commands } from "../dealroom/dealroom.commands";
import type { DealRoomRepo } from "../dealroom/dealroom.repo";
import type { Recorded, ScanningRepo } from "./scanning.repo";

const MIN = 60_000;
const PIN_TRIES = 5;
const DEVICE_TRIES = 10;
const LOCK_MS = 15 * MIN;
/** How old a scan from the offline queue may be, and how far ahead of the server a device's clock may run. */
const MAX_AGE_MS = 24 * 60 * MIN;
const MAX_AHEAD_MS = 2 * MIN;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const hm = (d: Date) => nairobiNow(d).slice(11, 16);

/** The device cookie's value: its id and its secret. */
export type DeviceCookie = { id: string; secret: string };
export const readDeviceCookie = (value: string | undefined): DeviceCookie | null => {
  const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(value ?? "");
  return m ? { id: m[1], secret: m[2] } : null;
};

export type ScanningDeps = { repo: ScanningRepo; auth: AuthService; now: () => Date; dealRoom: DealRoomRepo; commands: Commands };

const roomOf = (post: Post) => (post.startsWith("room:") ? post.slice(5) : null);

export function createScanningService({ repo, auth, now, dealRoom, commands }: ScanningDeps) {
  async function event(eventId: string) {
    const e = await repo.event(eventId);
    if (!e) throw new HttpError("not_found", "This event has no Deal Room.");
    return e;
  }

  /** Someone on this event's desk team, signed in to the workspace. */
  async function deskTeam(session: Resolved, eventId: string) {
    const s = await repo.deskStaff(session.user.id, eventId);
    if (!s) throw new HttpError("forbidden", "Only the lead, operations and coordinators work the Deal Room desk.");
    return s;
  }

  /** The device behind the cookie, if it is enrolled, current, and the secret is right. */
  async function deviceOf(cookie: DeviceCookie | null) {
    if (!cookie) return null;
    const d = await repo.device(cookie.id);
    if (!d || d.retiredAt || !sameDigest(d.secretHash, sha256(cookie.secret))) return null;
    return d;
  }

  /**
   * A desk team member's PIN at a door, to let a refused badge through: their own, with the same lockouts as signing
   * in. Why it was refused, if it was; null when it is right.
   */
  async function pinRefusal(eventId: string, deviceId: string, o: DoorOverride): Promise<{ problem: string } | { name: string }> {
    const at = now();
    const d = await repo.device(deviceId);
    if (d?.lockedUntil && d.lockedUntil > at) return { problem: `Too many wrong PINs on this scanner. Try again after ${hm(d.lockedUntil)}.` };
    const op = (await repo.operators(eventId)).find((x) => x.id === o.staffId);
    const pin = op ? await repo.pinOf(op.userId) : null;
    if (!op || !pin) return { problem: "Only the desk team, with a PIN set, lets people in at a door." };
    if (pin.lockedUntil && pin.lockedUntil > at) return { problem: `That PIN is locked after too many wrong tries. Try again after ${hm(pin.lockedUntil)}.` };
    if (!(await checkPassword(pin.pinHash, o.pin))) {
      await repo.pinFailure(op.userId, PIN_TRIES, new Date(at.getTime() + LOCK_MS));
      await repo.deviceFailure(deviceId, DEVICE_TRIES, new Date(at.getTime() + LOCK_MS));
      return { problem: "That PIN isn't right." };
    }
    await repo.pinSuccess(op.userId);
    return { name: op.name };
  }

  /**
   * One scan at a room's door: decided on the Deal Room's state under its lock, at the scan's own time, and written
   * with what it records, once. A PIN that isn't right records nothing: the device asks again.
   */
  async function doorScan(
    unit: { eventId: string; deviceId: string; userId: string; staffId: string; event: { id: string; startDate: string; endDate: string } },
    s: ScanInput & { when: Date },
  ): Promise<Recorded> {
    const { eventId } = unit;
    const prior = await repo.storedScan(s.id, eventId);
    if (prior) return prior;
    const roomId = roomOf(s.post)!;
    let override: { by: string; reason: string; name: string } | null = null;
    if (s.override) {
      const checked = await pinRefusal(eventId, unit.deviceId, s.override);
      if ("problem" in checked) return { id: s.id, verdict: "deny", outcome: "pin", reason: checked.problem, name: null, organisation: null, duplicate: false, waivable: true };
      override = { by: s.override.staffId, reason: s.override.reason, name: checked.name };
    }
    let result: Recorded | null = null;
    let delegateId: string | null = null;
    const decide = (state: AppState, at: string): Action[] => {
      const room = state.rooms.find((r) => r.id === roomId);
      if (!room) throw new HttpError("not_found", "No such room in this Deal Room.");
      const d = state.delegates.find((x) => x.eventId === eventId && x.badgeCode.toLowerCase() === s.code.trim().toLowerCase());
      const app = d ? state.dealRoom.apps.find((a) => a.eventId === eventId && a.delegateId === d.id) : undefined;
      delegateId = d?.id ?? null;
      const items = doorItems(state, eventId, roomId, at.slice(0, 10));
      const v: DoorVerdict = doorVerdict(d ? { code: d.badgeCode, eventId: d.eventId, revoked: !!d.cancelled, accredited: d.accredited } : undefined, unit.event, room, items, at, app ? nextFor(state, eventId, app.id, at) : null);
      const who = { name: d?.name ?? null, organisation: d?.organisation ?? null };
      const answer = (x: Pick<Recorded, "verdict" | "outcome" | "reason" | "waivable">): Recorded => ({ id: s.id, ...x, ...who, duplicate: false });
      if (v.verdict === "allow") {
        result = answer(v);
        if (!v.record || !d || !v.item) return [];
        return [v.item.kind === "meeting" ? { type: "dr/doorArrive", meetingId: v.item.id, delegateId: d.id } : { type: "dr/sessionArrive", sessionId: v.item.id, delegateId: d.id }];
      }
      if (!override) {
        result = answer(v);
        return [];
      }
      if (!v.waivable) {
        result = answer({ ...v, reason: `${v.reason}. A PIN doesn't let this through` });
        return [];
      }
      result = answer({ verdict: "allow", outcome: "override", reason: `Let in by ${override.name}: ${override.reason.trim()}`, waivable: false });
      // a session here, theirs and not open yet or one running now, counts them as attending; a meeting room records nothing more
      const code = d!.badgeCode.toLowerCase();
      const session = items.find((i) => i.kind === "session" && (i.id === v.item?.id || (addMinutes(i.start, -DOOR_OPENS_MIN) <= at && at < i.end)));
      if (!session || !app || session.inside.includes(code)) return [];
      return [{ type: "dr/sessionArrive", sessionId: session.id, delegateId: d!.id, override: { by: override.by, reason: override.reason } }];
    };
    const row = () => ({ id: s.id, deviceId: unit.deviceId, userId: unit.userId, post: s.post, code: s.code, delegateId, verdict: result!.verdict, reason: result!.reason, at: s.when, offline: s.offline });
    const run = (build: (state: AppState, at: string) => Action[]) =>
      commands.run({ eventId, actor: { kind: "staff", id: unit.staffId }, userId: unit.userId, ip: null, at: s.when, actions: (state, ctx) => build(state, ctx.now), scan: row });
    try {
      await run(decide);
    } catch (e) {
      if (e instanceof DuplicateScan) return (await repo.storedScan(s.id, eventId))!;
      // the rules refused what the door decided (the state moved under it): recorded as a refusal, with the rule's reason
      if (!(e instanceof HttpError) || e.code !== "conflict" || !result) throw e;
      const refused: Recorded = { ...(result as Recorded), verdict: "deny", outcome: "refused", reason: e.message, waivable: false };
      result = refused;
      try {
        await run(() => []);
      } catch (again) {
        if (again instanceof DuplicateScan) return (await repo.storedScan(s.id, eventId))!;
        throw again;
      }
    }
    return result!;
  }

  const deviceView = (d: Awaited<ReturnType<ScanningRepo["devices"]>>[number], here: string | null): DeviceView => ({
    id: d.id,
    name: d.name,
    createdAt: d.createdAt.toISOString(),
    lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
    retired: !!d.retiredAt,
    locked: !!d.lockedUntil && d.lockedUntil > now(),
    here: d.id === here,
  });

  async function home(cookie: DeviceCookie | null, session: Resolved | null): Promise<ScannerHome> {
    const d = await deviceOf(cookie);
    if (!d) throw new HttpError("not_found", "This device isn't an enrolled scanner. Someone on the desk team enrols it from the workspace.");
    const e = await event(d.eventId);
    const ops = await repo.operators(e.id);
    const me = session?.scanner?.deviceId === d.id ? ops.find((o) => o.userId === session.user.id) : undefined;
    return {
      device: { id: d.id, name: d.name },
      event: { id: e.id, name: e.name, startDate: e.startDate, endDate: e.endDate },
      operators: ops.map((o) => ({ id: o.id, name: o.name, role: o.role, pinSet: o.pinSet })),
      signedIn: me ? { name: me.name } : null,
    };
  }

  return {
    readDeviceCookie,

    /* ----- the workspace ----- */

    async devices(session: Resolved, eventId: string, cookie: DeviceCookie | null): Promise<DevicesView> {
      const e = await event(eventId);
      await deskTeam(session, eventId);
      const [devices, pin, here] = await Promise.all([repo.devices(eventId), repo.pinOf(session.user.id), deviceOf(cookie)]);
      return { event: { id: e.id, name: e.name }, devices: devices.map((d) => deviceView(d, here?.id ?? null)), pinSet: !!pin };
    },

    /** Enrols the device in front of the caller: the answer carries the cookie's value, for the controller only. */
    async enrol(session: Resolved, eventId: string, input: EnrolDeviceInput): Promise<{ view: DeviceView; cookie: string }> {
      await event(eventId);
      await deskTeam(session, eventId);
      const secret = randomBytes(32).toString("base64url");
      const d = await repo.enrol({ eventId, name: input.name, secretHash: sha256(secret), createdBy: session.user.id });
      return { view: deviceView(d, d.id), cookie: `${d.id}.${secret}` };
    },

    async retire(session: Resolved, eventId: string, deviceId: string) {
      await deskTeam(session, eventId);
      const d = await repo.device(deviceId);
      if (!d || d.eventId !== eventId) throw new HttpError("not_found", "No such scanner on this event.");
      await repo.retire(deviceId, now());
    },

    /** The caller's own PIN, for every scanner they may use. */
    async setPin(session: Resolved, pin: string) {
      if (session.user.kind !== "staff" && session.user.kind !== "admin") throw new HttpError("forbidden", "Scanner PINs are for staff.");
      await repo.setPin(session.user.id, await hashPassword(pin), now());
    },

    /* ----- the scanner ----- */

    home,

    async signIn(cookie: DeviceCookie | null, input: ScannerSignInInput, meta: ClientMeta): Promise<{ issued: Issued; home: ScannerHome }> {
      const d = await deviceOf(cookie);
      if (!d) throw new HttpError("not_found", "This device isn't an enrolled scanner.");
      const at = now();
      if (d.lockedUntil && d.lockedUntil > at) throw new HttpError("rate_limited", `Too many wrong PINs on this scanner. Try again after ${hm(d.lockedUntil)}.`);
      const op = (await repo.operators(d.eventId)).find((o) => o.id === input.staffId);
      const pin = op ? await repo.pinOf(op.userId) : null;
      if (!op || !pin) throw new HttpError("forbidden", "Set your scanner PIN in the workspace first.");
      if (pin.lockedUntil && pin.lockedUntil > at) throw new HttpError("rate_limited", `Your PIN is locked after too many wrong tries. Try again after ${hm(pin.lockedUntil)}.`);
      if (!(await checkPassword(pin.pinHash, input.pin))) {
        await repo.pinFailure(op.userId, PIN_TRIES, new Date(at.getTime() + LOCK_MS));
        await repo.deviceFailure(d.id, DEVICE_TRIES, new Date(at.getTime() + LOCK_MS));
        throw new HttpError("unauthenticated", "That PIN isn't right.");
      }
      const user = await repo.userById(op.userId);
      if (!user || user.disabledAt) throw new HttpError("forbidden", "This account is disabled.");
      await Promise.all([repo.pinSuccess(op.userId), repo.deviceSuccess(d.id), repo.seen(d.id, at)]);
      const issued = await auth.scannerSession(user, { eventId: d.eventId, deviceId: d.id }, meta);
      return { issued, home: { ...(await home(cookie, null)), signedIn: { name: op.name } } };
    },

    /** The scanner's session, still for a current device and a member of the desk team. */
    async scanner(session: Resolved, eventId: string) {
      if (!session.scanner || session.scanner.eventId !== eventId) throw new HttpError("forbidden", "This scanner is signed in for another event.");
      const d = await repo.device(session.scanner.deviceId);
      if (!d || d.retiredAt) throw new HttpError("unauthenticated", "This scanner was retired. Enrol it again from the workspace.");
      const staff = await deskTeam(session, eventId);
      return { event: await event(eventId), deviceId: d.id, staffId: staff.id };
    },

    /** The badge list, the rooms this scanner may stand at, and at a room's door that room's day. */
    async badges(session: Resolved, eventId: string, post: Post = "desk"): Promise<BadgeList> {
      await this.scanner(session, eventId);
      const local = nairobiNow(now());
      const day = local.slice(0, 10);
      const [badges, stored] = await Promise.all([repo.badges(eventId, day), dealRoom.load(eventId)]);
      if (!stored) throw new HttpError("not_found", "This event has no Deal Room.");
      const state = stateOf(eventId, stored, local);
      const roomId = roomOf(post);
      const room = roomId ? state.rooms.find((r) => r.id === roomId) : null;
      if (roomId && !room) throw new HttpError("not_found", "No such room in this Deal Room.");
      return {
        day,
        now: local,
        badges: badges.map((b) => ({ ...b, arrivedAt: b.arrivedAt ? hm(b.arrivedAt) : null })),
        rooms: state.rooms.map((r) => ({ id: r.id, name: r.name })),
        door: room ? { room: { id: room.id, name: room.name }, items: doorItems(state, eventId, room.id, day) } : null,
      };
    },

    /** A batch of scans, in the order they were made: each recorded once, with the server's verdict. */
    async scan(session: Resolved, eventId: string, scans: ScanInput[]): Promise<ScanResults> {
      const { event: e, deviceId, staffId } = await this.scanner(session, eventId);
      const received = now();
      const ordered = [...scans].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const results: Recorded[] = [];
      for (const s of ordered) {
        const told = new Date(s.at);
        const at = received.getTime() - told.getTime() > MAX_AGE_MS || told.getTime() - received.getTime() > MAX_AHEAD_MS ? received : told;
        // an override's PIN is checked now, so it is only taken from a scan sent as it happens, never from the queue
        if (roomOf(s.post)) results.push(await doorScan({ eventId, deviceId, userId: session.user.id, staffId, event: e }, { ...s, override: s.offline ? undefined : s.override, when: at }));
        else results.push(await repo.record({ id: s.id, eventId, deviceId, userId: session.user.id, code: s.code, at, local: nairobiNow(at), offline: s.offline }, e, hm));
      }
      await repo.seen(deviceId, received);
      // answered in the order sent, whatever order they were recorded in
      const byId = new Map(results.map((r) => [r.id, r]));
      return { results: scans.map((s) => byId.get(s.id)!), summary: await repo.summary(eventId, nairobiNow(received).slice(0, 10)) };
    },
  };
}
export type ScanningService = ReturnType<typeof createScanningService>;
