/**
 * The Deal Room's room doors (M2.2; Deal Room PRD, summit week 8: "the room door scan records arrival per
 * meeting"). A scanner at a room's door takes a participant's badge and opens for what they have in that room now:
 * a meeting, from 15 minutes before its start until its end, records their side's arrival at it; a session records
 * their attendance. A second scan changes nothing.
 *
 * What no PIN waives, as at the desk: a badge that is unknown, another event's, revoked, or not accredited yet, and a
 * day the Deal Room isn't open. What staff may waive with their PIN: nothing in this room for them now, or not yet.
 *
 * A pure rule over a room's day (`DoorItem`), so the server and a scanner that is offline reach the same verdict:
 * the scanner from the room's day it was sent, the server from the Deal Room's state, and the server's is kept.
 */
import { addMinutes } from "../time";
import type { AppState } from "../types";
import type { DeskBadge, DeskEvent } from "../core/desk";
import { bothAccepted, sessionHolds } from "./logic";

/** The door opens to a meeting or a session this long before it starts. */
export const DOOR_OPENS_MIN = 15;

/** One meeting or session in a room on one day, as the door needs it: who it is for, by badge code. */
export type DoorItem = {
  kind: "meeting" | "session";
  id: string;
  start: string;
  end: string;
  /** the table, for a meeting in a room with several */
  table: number | null;
  /** badge codes, lower case, of the people it is for: a meeting's two sides, a session's host and those who accepted */
  holders: string[];
  /** of those, the ones already in: a side that arrived, someone who attended */
  inside: string[];
  /** what the door says it is, by holder: the meeting's other side, or the session's title */
  label: Record<string, string>;
};

export type DoorOutcome =
  | "unknown"
  | "other_event"
  | "revoked"
  | "closed"
  | "not_accredited"
  /** opens: a meeting or a session, recorded */
  | "meeting"
  | "session"
  /** already in: nothing changes */
  | "again"
  /** their meeting or session here is later today: the door isn't open to it yet */
  | "too_early"
  /** nothing for them in this room now */
  | "nothing_here";

export type DoorVerdict = {
  verdict: "allow" | "deny";
  outcome: DoorOutcome;
  reason: string;
  /** a refusal staff may let through with their PIN */
  waivable: boolean;
  /** what it opened for, or the one it is too early for */
  item?: { kind: "meeting" | "session"; id: string };
  /** whether the scan records anything: an arrival or an attendance */
  record: boolean;
};

const opens = (i: DoorItem) => addMinutes(i.start, -DOOR_OPENS_MIN);
const span = (i: DoorItem) => `${i.start.slice(11)} to ${i.end.slice(11)}`;
const what = (i: DoorItem, code: string) =>
  i.kind === "meeting" ? `${i.table ? `Table ${i.table}: m` : "M"}eeting with ${i.label[code] ?? "their match"}, ${span(i)}` : `${i.label[code] ?? "Session"}, ${span(i)}`;

/**
 * The door's verdict on a badge scanned at `now` ("YYYY-MM-DD HH:MM", event time). `next`, from the server, says where
 * the person is expected next, for a refusal; an offline scanner doesn't know it.
 */
export function doorVerdict(badge: DeskBadge | undefined, event: DeskEvent, room: { id: string; name: string }, items: DoorItem[], now: string, next?: string | null): DoorVerdict {
  const base = { record: false, waivable: false } as const;
  if (!badge) return { ...base, verdict: "deny", outcome: "unknown", reason: "Unknown badge code: check it, or send them to the Deal Room desk" };
  if (badge.eventId !== event.id) return { ...base, verdict: "deny", outcome: "other_event", reason: "This badge is for another event" };
  if (badge.revoked) return { ...base, verdict: "deny", outcome: "revoked", reason: "This badge is revoked: send them to the Deal Room desk" };
  const day = now.slice(0, 10);
  if (day < event.startDate || day > event.endDate) return { ...base, verdict: "deny", outcome: "closed", reason: day > event.endDate ? "The event is over" : "The Deal Room isn't open yet" };
  if (!badge.accredited) return { ...base, verdict: "deny", outcome: "not_accredited", reason: "Not accredited yet: send them to the Deal Room desk first" };
  const code = badge.code.toLowerCase();
  const mine = items.filter((i) => i.start.slice(0, 10) === day && i.holders.includes(code)).sort((a, b) => a.start.localeCompare(b.start));
  const current = mine.find((i) => opens(i) <= now && now < i.end);
  if (current) {
    const item = { kind: current.kind, id: current.id };
    if (current.inside.includes(code)) return { ...base, verdict: "allow", outcome: "again", reason: what(current, code), item };
    return { verdict: "allow", outcome: current.kind, reason: what(current, code), item, record: true, waivable: false };
  }
  const later = mine.find((i) => now < opens(i));
  if (later)
    return {
      ...base,
      verdict: "deny",
      outcome: "too_early",
      reason: `${what(later, code)}. The door opens to it at ${opens(later).slice(11)}`,
      item: { kind: later.kind, id: later.id },
      waivable: true,
    };
  return { ...base, verdict: "deny", outcome: "nothing_here", reason: `Nothing in ${room.name} for them now${next ? `. Next: ${next}` : ""}`, waivable: true };
}

/** Each badge code of the event's Deal Room participants, lower case, by application id. */
export function codesByApp(state: AppState, eventId: string): Map<string, string> {
  const byDelegate = new Map(state.delegates.filter((d) => d.eventId === eventId).map((d) => [d.id, d.badgeCode.toLowerCase()]));
  const out = new Map<string, string>();
  for (const a of state.dealRoom.apps) if (a.eventId === eventId && a.delegateId && byDelegate.has(a.delegateId)) out.set(a.id, byDelegate.get(a.delegateId)!);
  return out;
}

/** A room's meetings and sessions on one day, for its door: the meetings both sides confirmed, the sessions not cancelled. */
export function doorItems(state: AppState, eventId: string, roomId: string, day: string): DoorItem[] {
  const dr = state.dealRoom;
  const codes = codesByApp(state, eventId);
  const org = (appId: string) => dr.apps.find((a) => a.id === appId)?.org.name ?? "their match";
  const multi = (dr.configs[eventId]?.rooms[roomId]?.tables ?? 1) > 1;
  const meetings: DoorItem[] = dr.meetings
    .filter((m) => m.eventId === eventId && m.roomId === roomId && !m.link && m.start.slice(0, 10) === day && (m.status === "Confirmed" || m.status === "In progress"))
    .flatMap((m) => {
      const match = dr.matches.find((x) => x.id === m.matchId);
      if (!match || !bothAccepted(match)) return [];
      const seeker = codes.get(match.seekerId);
      const provider = codes.get(match.providerId);
      const holders = [seeker, provider].filter((c): c is string => !!c);
      const label: Record<string, string> = {};
      if (seeker) label[seeker] = org(match.providerId);
      if (provider) label[provider] = org(match.seekerId);
      return [{ kind: "meeting" as const, id: m.id, start: m.start, end: m.end, table: multi ? (m.table ?? null) : null, holders, inside: [m.arrivals.seeker && seeker, m.arrivals.provider && provider].filter((c): c is string => !!c), label }];
    });
  const sessions: DoorItem[] = dr.sessions
    .filter((s) => s.eventId === eventId && s.roomId === roomId && !s.cancelled && s.start.slice(0, 10) === day)
    .map((s) => {
      const ids = [...new Set([...(s.host ? [s.host] : []), ...Object.keys(s.responses)])].filter((id) => sessionHolds(s, id));
      const holders = ids.map((id) => codes.get(id)).filter((c): c is string => !!c);
      return {
        kind: "session" as const,
        id: s.id,
        start: s.start,
        end: s.end,
        table: null,
        holders,
        inside: s.attended.map((id) => codes.get(id)).filter((c): c is string => !!c),
        label: Object.fromEntries(holders.map((c) => [c, s.title])),
      };
    });
  return [...meetings, ...sessions].sort((a, b) => a.start.localeCompare(b.start));
}

/** Where a participant is expected next today, from `now`: "Deal floor B at 11:30", for a door's refusal. */
export function nextFor(state: AppState, eventId: string, appId: string, now: string): string | null {
  const dr = state.dealRoom;
  const day = now.slice(0, 10);
  const roomName = (id?: string) => state.rooms.find((r) => r.id === id)?.name ?? "a Deal Room room";
  const upcoming = [
    ...dr.meetings
      .filter((m) => m.eventId === eventId && m.start.slice(0, 10) === day && m.end > now && (m.status === "Confirmed" || m.status === "In progress"))
      .filter((m) => {
        const x = dr.matches.find((y) => y.id === m.matchId);
        return x && (x.seekerId === appId || x.providerId === appId);
      })
      .map((m) => ({ start: m.start, where: m.link ? "online" : `${roomName(m.roomId)}${m.table && (dr.configs[eventId]?.rooms[m.roomId!]?.tables ?? 1) > 1 ? `, table ${m.table}` : ""}` })),
    ...dr.sessions.filter((s) => s.eventId === eventId && s.start.slice(0, 10) === day && s.end > now && sessionHolds(s, appId)).map((s) => ({ start: s.start, where: roomName(s.roomId) })),
  ].sort((a, b) => a.start.localeCompare(b.start));
  const n = upcoming[0];
  return n ? `${n.where} at ${n.start.slice(11)}` : null;
}
