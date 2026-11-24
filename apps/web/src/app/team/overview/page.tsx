"use client";

/**
 * The Deal Room at a glance (M3.6), for everyone on the team: how far applications, matching, meetings, sessions
 * and follow-ups have come, as counts only. No names, no records and no money, so every role can read it,
 * oversight included, and each number links to the screen behind it only for a role that can open that screen.
 *
 * Each area opens into its breakdown (by pathway, mission, status, sector, country, day, format or stage), still in
 * counts; a sector or country with fewer than 3 is folded into "Other" by the server, so no row points to one
 * organisation. Which areas are open is kept in the address, so a link shares the same view.
 */
import { Suspense, useId } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { Breakdown, DealRoomOverview } from "@excursia/contracts/dealroom";
import { PageHeader, Section, Stat } from "@/components/ui";
import { useSession } from "@/features/auth/hooks/use-session";
import { rolesOf } from "@/features/auth/roles";
import { useDealRoomEvent } from "@/features/dealroom/hooks/use-deal-room-event";
import { useOverview } from "@/features/dealroom/hooks/use-overview";
import { Failed, Loading, Signed } from "../bits";

function Row({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-y-6 sm:grid-cols-4">{children}</div>;
}

type Area = keyof DealRoomOverview["breakdowns"];

/** One way of breaking a number down: a bar per group, the longest the largest, every number in ink. */
function Bars({ b }: { b: Breakdown }) {
  const max = Math.max(1, ...b.rows.map((r) => r.count));
  const total = b.rows.reduce((n, r) => n + r.count, 0);
  return (
    <figure className="min-w-0">
      <figcaption className="flex items-baseline justify-between gap-3 text-[14px] font-medium">
        <span>{b.by}</span>
        <span className="text-[13px] font-normal text-slate tabular-nums">{total} in all</span>
      </figcaption>
      {b.rows.length ? (
        <ul className="mt-3 space-y-2.5">
          {b.rows.map((r) => (
            <li key={r.label} className="text-[14px]">
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate" title={r.label}>
                  {r.label}
                </span>
                <span className="tabular-nums">{r.count}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-paper-200" aria-hidden="true">
                <div className="h-full rounded-full bg-coral" style={{ width: `${(r.count / max) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[14px] text-slate">Nothing yet.</p>
      )}
    </figure>
  );
}

/** An area's breakdown, opened and closed from the section's heading; the open areas are kept in the address. */
function Drill({ area, also, o, children, title }: { area: Area; also?: Area; o: DealRoomOverview; children: React.ReactNode; title: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const id = useId();
  const open = (params.get("open") ?? "").split(",").filter(Boolean);
  const on = open.includes(area);
  const toggle = () => {
    const next = on ? open.filter((a) => a !== area) : [...open, area];
    const q = new URLSearchParams(params);
    if (next.length) q.set("open", next.join(","));
    else q.delete("open");
    router.replace(`${path}${q.size ? `?${q}` : ""}`, { scroll: false });
  };
  return (
    <Section
      title={title}
      action={
        <button type="button" className="link text-[14px]" aria-expanded={on} aria-controls={id} onClick={toggle}>
          {on ? "Hide the breakdown" : "Break it down"}
        </button>
      }
    >
      {children}
      {on && (
        <div id={id} className="mt-6 grid gap-x-8 gap-y-6 border-t border-line pt-5 sm:grid-cols-2 lg:grid-cols-3">
          {[...o.breakdowns[area], ...(also ? o.breakdowns[also] : [])].map((b) => (
            <Bars key={b.by} b={b} />
          ))}
        </div>
      )}
    </Section>
  );
}

function Overview({ eventId }: { eventId: string }) {
  const q = useOverview(eventId);
  const r = rolesOf(useSession().data);
  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} />;
  const o = q.data;
  const link = (allowed: boolean, href: string) => (allowed ? href : undefined);
  return (
    <>
      <PageHeader title="Overview" kicker={`${o.event.name}: where the Deal Room stands, in numbers. It refreshes every minute.`} />
      <div className="grid gap-4">
        <Drill area="applications" o={o} title="Applications">
          <Row>
            <Stat label="Started" value={o.applications.started} />
            <Stat label="Submitted" value={o.applications.submitted} href={link(r.reviews, "/team/applications")} />
            <Stat label="In review" value={o.applications.inReview} tone={o.applications.inReview ? "coral" : undefined} sub={o.applications.infoRequested ? `${o.applications.infoRequested} waiting on the applicant` : undefined} />
            <Stat label="Decided" value={o.applications.decided} />
          </Row>
        </Drill>
        <Drill area="participants" o={o} title="Participants">
          <Row>
            <Stat label="Approved seekers" value={o.participants.approved} sub={`of ${o.participants.seekers} who applied`} />
            <Stat label="Ready to meet" value={o.participants.ready} />
            <Stat label="Verified providers" value={o.participants.verified} sub={`${o.participants.verifiedCapital} capital, ${o.participants.verifiedPartners} partners`} />
            <Stat label="Challenges" value={o.participants.challenges} />
          </Row>
        </Drill>
        <Drill area="matching" o={o} title="Matching">
          <Row>
            <Stat label="Matches approved" value={o.matching.approved} href={link(r.matching, "/team/matching")} />
            <Stat label="Introduced" value={o.matching.introduced} />
            <Stat label="Both said yes" value={o.matching.accepted} tone={o.matching.accepted ? "ok" : undefined} />
          </Row>
        </Drill>
        <Drill area="meetings" o={o} title="Meetings">
          <Row>
            <Stat label="Waiting for an answer" value={o.meetings.proposed} href={link(r.meetings, "/team/meetings")} />
            <Stat label="Confirmed" value={o.meetings.confirmed} />
            <Stat label="Held" value={o.meetings.held} tone={o.meetings.held ? "ok" : undefined} />
            <Stat label="No-shows" value={o.meetings.noShow} tone={o.meetings.noShow ? "warn" : undefined} />
          </Row>
        </Drill>
        <Drill area="sessions" also="followUps" o={o} title="Sessions and follow-ups">
          <Row>
            <Stat label="Sessions ahead" value={o.sessions.planned} href={link(r.sessions, "/team/sessions")} />
            <Stat label="Sessions held" value={o.sessions.held} sub={`${o.sessions.attended} attendances`} />
            <Stat label="Follow-ups open" value={o.followUps.open} />
            <Stat label="Overdue" value={o.followUps.overdue} tone={o.followUps.overdue ? "bad" : undefined} />
          </Row>
        </Drill>
      </div>
    </>
  );
}

function Gate() {
  const eventId = useDealRoomEvent();
  if (!eventId) return <PageHeader title="Overview" kicker="You aren't on a Deal Room team." />;
  return <Overview eventId={eventId} />;
}

// the open breakdowns are read from the address inside the Suspense boundary, so the shell prerenders at once
export default function OverviewPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Signed>
        <Gate />
      </Signed>
    </Suspense>
  );
}
