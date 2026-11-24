/**
 * The room doors (M2.2): a badge opens for its holder's meeting or session in that room, from 15 minutes before the
 * start until the end; what no PIN waives and what it may; the arrival and attendance the door records, once; and a
 * desk team member's PIN letting someone into a session they aren't on the list for.
 */
import { describe, expect, test } from "vitest";
import { apply } from "@excursia/domain/core/reducer";
import { fixedCtx, type Actor } from "@excursia/domain/ctx";
import { codesByApp, doorItems, doorVerdict, nextFor } from "@excursia/domain/dealroom/door";
import { bothAccepted, sessionHolds } from "@excursia/domain/dealroom/logic";
import { seed } from "@excursia/domain/seed";
import { addMinutes } from "@excursia/domain/time";
import type { AppState } from "@excursia/domain/types";

const EV = "ev_ca3";
const dr = seed.dealRoom;
const ops: Actor = { kind: "staff", id: "st_ops1" };
const ev = seed.events.find((e) => e.id === EV)!;
const event = { id: EV, startDate: ev.startDate, endDate: ev.endDate };
const run = (state: AppState, action: unknown, at: string, actor: Actor | null = ops) => apply(state, action as never, fixedCtx(at, actor));

// every delegate accredited and valid, so each case below fails only for its own reason
const state: AppState = { ...seed, delegates: seed.delegates.map((d) => ({ ...d, accredited: true, cancelled: false })) };
const codes = codesByApp(state, EV);
const delegateOf = (appId: string) => state.delegates.find((d) => d.id === dr.apps.find((a) => a.id === appId)!.delegateId)!;
const badgeOf = (appId: string, over: Partial<{ revoked: boolean; accredited: boolean }> = {}) => {
  const d = delegateOf(appId);
  return { code: d.badgeCode, eventId: d.eventId, revoked: false, accredited: true, ...over };
};
const roomOf = (id: string) => ({ id, name: state.rooms.find((r) => r.id === id)?.name ?? id });

/** A confirmed meeting in a room, both of whose sides have badges, nobody arrived yet. */
const meeting = dr.meetings.find((m) => {
  const x = dr.matches.find((y) => y.id === m.matchId)!;
  return m.status === "Confirmed" && m.roomId && !m.link && bothAccepted(x) && codes.has(x.seekerId) && codes.has(x.providerId) && !m.arrivals.seeker && !m.arrivals.provider;
})!;
const match = dr.matches.find((x) => x.id === meeting.matchId)!;
const day = meeting.start.slice(0, 10);
const items = (s: AppState, roomId = meeting.roomId!, d = day) => doorItems(s, EV, roomId, d);

/** A session with someone on its list who has a badge, and someone with a badge who isn't on it. */
const session = dr.sessions.find((s) => !s.cancelled && Object.keys(s.responses).some((id) => sessionHolds(s, id) && codes.has(id) && !s.attended.includes(id)))!;
const guest = Object.keys(session.responses).find((id) => sessionHolds(session, id) && codes.has(id) && !session.attended.includes(id))!;
const stranger = dr.apps.find((a) => a.eventId === EV && codes.has(a.id) && !sessionHolds(session, a.id) && a.id !== session.host)!;

describe("a room's door", () => {
  test("opens for each side of the meeting, from 15 minutes before until the end, and records the arrival once", () => {
    const at = addMinutes(meeting.start, -10);
    const v = doorVerdict(badgeOf(match.seekerId), event, roomOf(meeting.roomId!), items(state), at);
    expect(v).toMatchObject({ verdict: "allow", outcome: "meeting", record: true, item: { kind: "meeting", id: meeting.id } });
    expect(v.reason).toContain(dr.apps.find((a) => a.id === match.providerId)!.org.name);
    const r = run(state, { type: "dr/doorArrive", meetingId: meeting.id, delegateId: delegateOf(match.seekerId).id }, at, ops);
    expect(r.refusal).toBeUndefined();
    const m = r.state.dealRoom.meetings.find((x) => x.id === meeting.id)!;
    expect(m.arrivals.seeker).toBe(at);
    expect(m.history.at(-1)?.what).toMatch(/scanned in at the room door/);
    // a second scan changes nothing, and the rule refuses to record it twice
    expect(doorVerdict(badgeOf(match.seekerId), event, roomOf(meeting.roomId!), items(r.state), at)).toMatchObject({ verdict: "allow", outcome: "again", record: false });
    expect(run(r.state, { type: "dr/doorArrive", meetingId: meeting.id, delegateId: delegateOf(match.seekerId).id }, at).refusal).toBe("Already scanned in");
  });

  test("too early, and nothing here: refused, and a PIN may let them through; the server says where they are next", () => {
    const early = addMinutes(meeting.start, -40);
    const v = doorVerdict(badgeOf(match.providerId), event, roomOf(meeting.roomId!), items(state), early);
    expect(v).toMatchObject({ verdict: "deny", outcome: "too_early", waivable: true });
    expect(v.reason).toContain(`The door opens to it at ${addMinutes(meeting.start, -15).slice(11)}`);
    expect(run(state, { type: "dr/doorArrive", meetingId: meeting.id, delegateId: delegateOf(match.providerId).id }, early).refusal).toBe("The door opens to it from 15 minutes before the start until the end");
    const other = dr.apps.find((a) => a.eventId === EV && codes.has(a.id) && a.id !== match.seekerId && a.id !== match.providerId && !items(state).some((i) => i.holders.includes(codes.get(a.id)!)))!;
    const at = addMinutes(meeting.start, -5);
    const next = nextFor(state, EV, other.id, `${day} 07:00`);
    const n = doorVerdict(badgeOf(other.id), event, roomOf(meeting.roomId!), items(state), at, next);
    expect(n).toMatchObject({ verdict: "deny", outcome: "nothing_here", waivable: true });
    expect(n.reason).toMatch(new RegExp(`^Nothing in ${roomOf(meeting.roomId!).name} for them now`));
    if (next) expect(n.reason).toContain(`Next: ${next}`);
  });

  test("what no PIN waives: unknown, revoked, not accredited, and a day the Deal Room isn't open", () => {
    const at = addMinutes(meeting.start, -5);
    const door = (b: Parameters<typeof doorVerdict>[0], when = at) => doorVerdict(b, event, roomOf(meeting.roomId!), items(state), when);
    expect(door(undefined)).toMatchObject({ verdict: "deny", outcome: "unknown", waivable: false });
    expect(door({ ...badgeOf(match.seekerId), eventId: "ev_other" })).toMatchObject({ outcome: "other_event", waivable: false });
    expect(door(badgeOf(match.seekerId, { revoked: true }))).toMatchObject({ outcome: "revoked", waivable: false });
    expect(door(badgeOf(match.seekerId, { accredited: false }))).toMatchObject({ outcome: "not_accredited", waivable: false });
    expect(door(badgeOf(match.seekerId), `${event.endDate.slice(0, 8)}${String(Number(event.endDate.slice(8)) + 1).padStart(2, "0")} 10:00`)).toMatchObject({ outcome: "closed", waivable: false });
  });

  test("a session's door counts its attendance; a PIN from the desk team lets in someone not on the list, with the reason", () => {
    const at = addMinutes(session.start, -5);
    const sItems = items(state, session.roomId, session.start.slice(0, 10));
    const v = doorVerdict(badgeOf(guest), event, roomOf(session.roomId), sItems, at);
    expect(v).toMatchObject({ verdict: "allow", outcome: "session", record: true, item: { kind: "session", id: session.id } });
    const r = run(state, { type: "dr/sessionArrive", sessionId: session.id, delegateId: delegateOf(guest).id }, at, ops);
    expect(r.refusal).toBeUndefined();
    expect(r.state.dealRoom.sessions.find((s) => s.id === session.id)!.attended).toContain(guest);

    const no = doorVerdict(badgeOf(stranger.id), event, roomOf(session.roomId), sItems, at);
    expect(no).toMatchObject({ verdict: "deny", waivable: true });
    const arrive = (by: string, reason = "Invited by the host on the day") => ({ type: "dr/sessionArrive", sessionId: session.id, delegateId: delegateOf(stranger.id).id, override: { by, reason } });
    expect(run(state, { type: "dr/sessionArrive", sessionId: session.id, delegateId: delegateOf(stranger.id).id }, at).refusal).toBe(`${stranger.org.name} isn't in this session`);
    expect(run(state, arrive("st_rev1"), at).refusal).toBe("Only the desk team lets people in at a door");
    expect(run(state, arrive("st_ops1", " "), at).refusal).toBe("Say why they are let in");
    expect(run(state, arrive("st_ops1"), session.end).refusal).toBe("This session has ended");
    const let_ = run(state, arrive("st_ops1"), at);
    expect(let_.refusal).toBeUndefined();
    const s = let_.state.dealRoom.sessions.find((x) => x.id === session.id)!;
    expect(s.attended).toContain(stranger.id);
    expect(s.history.at(-1)).toMatchObject({ by: "st_ops1", what: expect.stringMatching(/let in at the door by .+: Invited by the host on the day$/) });
  });

  test("a meeting's door: only its two sides, and only a meeting under way or confirmed", () => {
    const at = addMinutes(meeting.start, -5);
    const other = dr.apps.find((a) => a.eventId === EV && a.delegateId && a.id !== match.seekerId && a.id !== match.providerId)!;
    expect(run(state, { type: "dr/doorArrive", meetingId: meeting.id, delegateId: other.delegateId }, at).refusal).toBe(`${other.org.name} isn't in this meeting`);
    const cancelled: AppState = { ...state, dealRoom: { ...dr, meetings: dr.meetings.map((m) => (m.id === meeting.id ? { ...m, status: "Cancelled" as const } : m)) } };
    expect(run(cancelled, { type: "dr/doorArrive", meetingId: meeting.id, delegateId: delegateOf(match.seekerId).id }, at).refusal).toBe("This meeting is cancelled");
    expect(items(cancelled).some((i) => i.id === meeting.id)).toBe(false);
  });
});
