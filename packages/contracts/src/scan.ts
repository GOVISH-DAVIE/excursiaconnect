/**
 * Scanning at the Deal Room desk (backend-plan.md, M2.2). A tablet or phone is enrolled as one event's scanner by
 * someone on the desk's team (the lead, operations, a coordinator); each of them signs in on it with their own
 * PIN. The scanner keeps the event's badge list for when the connection drops, queues what it scans offline, and
 * sends every scan with an id it made itself, so a scan sent twice is recorded once. The server's verdict is kept.
 */
import { z } from "zod";

export const ScanEventParams = z.object({ eventId: z.string().regex(/^ev_[a-z0-9_]{2,60}$/) });
export const DeviceParams = ScanEventParams.extend({ deviceId: z.string().uuid() });

/* ----- devices and PINs, from the team workspace ----- */

export const EnrolDeviceInput = z.object({ name: z.string().trim().min(1, "name the device, for example Desk tablet 1").max(60) });
export type EnrolDeviceInput = z.infer<typeof EnrolDeviceInput>;

export const DeviceView = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  retired: z.boolean(),
  locked: z.boolean(),
  /** this browser is the device */
  here: z.boolean(),
});
export type DeviceView = z.infer<typeof DeviceView>;

export const DevicesView = z.object({ event: z.object({ id: z.string(), name: z.string() }), devices: z.array(DeviceView), pinSet: z.boolean() });
export type DevicesView = z.infer<typeof DevicesView>;

/** Six digits, not one repeated nor a straight run: 000000, 123456 and 654321 are the first a stranger tries. */
export const SetPinInput = z.object({
  pin: z
    .string()
    .regex(/^\d{6}$/, "six digits")
    .refine((p) => !/^(\d)\1{5}$/.test(p) && !"0123456789".includes(p) && !"9876543210".includes(p), "choose six digits that aren't all the same or in a row"),
});
export type SetPinInput = z.infer<typeof SetPinInput>;

/* ----- the scanner itself ----- */

export const ScannerSignInInput = z.object({ staffId: z.string().max(80), pin: z.string().regex(/^\d{6}$/, "six digits") });
export type ScannerSignInInput = z.infer<typeof ScannerSignInInput>;

/** What the enrolled device shows before and after a PIN: whose device it is, and who may sign in on it. */
export const ScannerHome = z.object({
  device: z.object({ id: z.string(), name: z.string() }),
  event: z.object({ id: z.string(), name: z.string(), startDate: z.string(), endDate: z.string() }),
  operators: z.array(z.object({ id: z.string(), name: z.string(), role: z.string(), pinSet: z.boolean() })),
  signedIn: z.object({ name: z.string() }).nullable(),
});
export type ScannerHome = z.infer<typeof ScannerHome>;

/** One badge as the desk sees it; `arrivedAt` is today's arrival ("HH:MM"), if any. */
export const DeskBadgeRow = z.object({
  code: z.string(),
  name: z.string(),
  organisation: z.string(),
  revoked: z.boolean(),
  accredited: z.boolean(),
  arrivedAt: z.string().nullable(),
});
export type DeskBadgeRow = z.infer<typeof DeskBadgeRow>;

/**
 * Where the scanner stands: the Deal Room desk, or a room's door (M2.2). The desk accredits and checks people in for
 * the day; a room's door opens for each person's meeting or session in that room.
 */
export const Post = z.string().regex(/^(desk|room:[a-z0-9_]{1,60})$/, "the desk or a room");
export type Post = z.infer<typeof Post>;
export const BadgesQuery = z.object({ post: Post.default("desk") });

/** A room's meeting or session on the day, as its door needs it (domain dealroom/door.ts, DoorItem). */
export const DoorItemRow = z.object({
  kind: z.enum(["meeting", "session"]),
  id: z.string(),
  start: z.string(),
  end: z.string(),
  table: z.number().int().nullable(),
  holders: z.array(z.string()),
  inside: z.array(z.string()),
  label: z.record(z.string(), z.string()),
});

/**
 * The event's badges for the day, for the scanner to decide on while offline; the rooms it may stand at; and, at a
 * room's door, that room's meetings and sessions for the day.
 */
export const BadgeList = z.object({
  day: z.string(),
  now: z.string(),
  badges: z.array(DeskBadgeRow),
  rooms: z.array(z.object({ id: z.string(), name: z.string() })),
  door: z.object({ room: z.object({ id: z.string(), name: z.string() }), items: z.array(DoorItemRow) }).nullable(),
});
export type BadgeList = z.infer<typeof BadgeList>;

/** Someone on the desk team letting a refused badge through at a door with their own PIN, and why. */
export const DoorOverride = z.object({ staffId: z.string().max(80), pin: z.string().regex(/^\d{6}$/, "six digits"), reason: z.string().trim().min(3, "say why").max(200) });
export type DoorOverride = z.infer<typeof DoorOverride>;

/** One scan as the device sends it: its own id, the code, and when it was scanned (ISO), queued offline or not. */
export const ScanInput = z.object({
  id: z.string().uuid(),
  code: z.string().trim().min(1).max(60),
  at: z.string().datetime({ offset: true }),
  offline: z.boolean().default(false),
  post: Post.default("desk"),
  /** a door's refusal let through: only online, as the PIN is checked on the server */
  override: DoorOverride.optional(),
});
export type ScanInput = z.infer<typeof ScanInput>;
export const ScanBatch = z.object({ scans: z.array(ScanInput).min(1).max(200) });
export type ScanBatch = z.infer<typeof ScanBatch>;

export const ScanResult = z.object({
  id: z.string(),
  verdict: z.enum(["allow", "deny"]),
  outcome: z.string(),
  reason: z.string(),
  name: z.string().nullable(),
  organisation: z.string().nullable(),
  /** this id was recorded before: the stored verdict, nothing changed */
  duplicate: z.boolean(),
  /** a door's refusal that someone on the desk team may let through with their PIN */
  waivable: z.boolean().default(false),
});
export type ScanResult = z.infer<typeof ScanResult>;

/** The day so far: participants accredited, and arrived today. */
export const DeskSummary = z.object({ day: z.string(), badges: z.number().int(), accredited: z.number().int(), arrivedToday: z.number().int() });
export const ScanResults = z.object({ results: z.array(ScanResult), summary: DeskSummary });
export type ScanResults = z.infer<typeof ScanResults>;
