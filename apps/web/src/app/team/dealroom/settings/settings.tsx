"use client";

/**
 * The Deal Room's settings, as its lead sets them up: the missions applicants apply under, the tracks within them,
 * when applications open and close, and how long an applicant has to answer a request. Applications open once
 * these are set and the event is live. The rubric is the platform's standard one for now (shown, not edited). And
 * how long the applicants' documents are kept, which only the lead extends, with a reason. After the summit, the
 * scheduled jobs and their log (M4.2).
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { JobLog } from "@excursia/contracts/dealroom";
import type { DealRoomSettings, DealRoomSettingsInput } from "@excursia/contracts/onboarding";
import { fmtStamp } from "@excursia/domain/time";
import { dealRoomApi } from "@/features/dealroom/api";
import { PageHeader, Section } from "@/components/ui";
import { useDealRoomSettings, useExtendRetention, useSaveSettings } from "@/features/onboarding/hooks/use-onboarding";
import { Failed, Gaps, History, Loading } from "../../bits";

type Mission = DealRoomSettings["missions"][number];
type Track = DealRoomSettings["tracks"][number];

export function Settings({ eventId }: { eventId: string }) {
  const q = useDealRoomSettings(eventId);
  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} />;
  // the form starts again from what was saved after each save; the retention section has its own state, so an
  // extension never throws away edits in progress above it
  return (
    <>
      <Form key={q.data.log.filter((l) => !l.what.startsWith("Document retention")).length} eventId={eventId} s={q.data} />
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_340px]">
        <Retention eventId={eventId} r={q.data.retention} />
      </div>
      <Jobs eventId={eventId} />
    </>
  );
}

function Form({ eventId, s }: { eventId: string; s: DealRoomSettings }) {
  const save = useSaveSettings(eventId);
  const [missions, setMissions] = useState<Mission[]>(s.missions);
  const [tracks, setTracks] = useState<Track[]>(s.tracks);
  const [dates, setDates] = useState({ appOpen: s.appOpen, appClose: s.appClose, rfiDays: String(s.rfiDays) });
  const edit = s.canEdit;
  const nextId = (prefix: "m" | "t", list: { id: string }[]) => `${prefix}${Math.max(0, ...list.map((x) => Number(x.id.slice(1)) || 0)) + 1}`;
  const input: DealRoomSettingsInput = { missions, tracks, appOpen: dates.appOpen, appClose: dates.appClose, rfiDays: Number(dates.rfiDays) };
  const live = s.event.state === "Live";

  return (
    <>
      <PageHeader title="Deal Room settings" kicker={`${s.event.name} · starts ${s.event.startDate}`} />
      <div className="mb-4">
        {s.gaps.length ? (
          <Gaps title="Applications open once you have:" gaps={s.gaps} />
        ) : (
          <p className="rounded-lg bg-ok-50 px-4 py-3 text-[14px] text-ok">
            {live ? `Taking applications at /e/${s.event.slug}/deal-room/apply` : "Ready. Applications open once the organiser publishes the event."}
          </p>
        )}
      </div>
      <form
        className="grid gap-4 lg:grid-cols-[1fr_340px]"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(input);
        }}
      >
        <div className="space-y-4">
          <Section title="Missions" action={edit && <button type="button" className="btn-secondary btn-sm" onClick={() => setMissions((m) => [...m, { id: nextId("m", m), code: `M${m.length + 1}`, name: "", description: "" }])}>Add a mission</button>}>
            <div className="space-y-4">
              {missions.map((m, i) => (
                <div key={m.id} className="grid gap-2 sm:grid-cols-[80px_1fr_auto]">
                  <input className="input" aria-label="Code" value={m.code} disabled={!edit} onChange={(e) => setMissions((l) => l.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)))} />
                  <input className="input" aria-label="Mission" placeholder="What the mission is about" value={m.name} disabled={!edit} onChange={(e) => setMissions((l) => l.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                  {edit && (
                    <button type="button" className="text-[13px] text-bad hover:underline" onClick={() => { setMissions((l) => l.filter((_, j) => j !== i)); setTracks((t) => t.filter((x) => x.missionId !== m.id)); }}>
                      Remove
                    </button>
                  )}
                  <textarea className="input sm:col-span-3" rows={2} aria-label="Description" placeholder="One or two sentences for applicants" value={m.description} disabled={!edit} onChange={(e) => setMissions((l) => l.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                </div>
              ))}
              {!missions.length && <p className="text-[14px] text-slate">No missions yet. Applicants choose one when they apply.</p>}
            </div>
          </Section>

          <Section title="Tracks" action={edit && missions.length > 0 && <button type="button" className="btn-secondary btn-sm" onClick={() => setTracks((t) => [...t, { id: nextId("t", t), code: `T${t.length + 1}`, name: "", missionId: missions[0].id, description: "" }])}>Add a track</button>}>
            <div className="space-y-3">
              {tracks.map((t, i) => (
                <div key={t.id} className="grid gap-2 sm:grid-cols-[80px_1fr_180px_auto]">
                  <input className="input" aria-label="Code" value={t.code} disabled={!edit} onChange={(e) => setTracks((l) => l.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)))} />
                  <input className="input" aria-label="Track" placeholder="Track name" value={t.name} disabled={!edit} onChange={(e) => setTracks((l) => l.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                  <select className="input" aria-label="Mission" value={t.missionId} disabled={!edit} onChange={(e) => setTracks((l) => l.map((x, j) => (j === i ? { ...x, missionId: e.target.value } : x)))}>
                    {missions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.code} {m.name}
                      </option>
                    ))}
                  </select>
                  {edit && (
                    <button type="button" className="text-[13px] text-bad hover:underline" onClick={() => setTracks((l) => l.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
              {!tracks.length && <p className="text-[14px] text-slate">Optional: themes within a mission.</p>}
            </div>
          </Section>

          <Section title="Scoring rubric">
            <p className="mb-3 text-[13px] text-slate">The platform&apos;s standard rubric. Weights add up to 100.</p>
            <ul className="space-y-1 text-[14px]">
              {s.rubric.assessment.map((c) => (
                <li key={c.id} className="flex justify-between gap-3">
                  <span>{c.text}</span>
                  <span className="font-mono text-slate">{c.weight}%</span>
                </li>
              ))}
            </ul>
          </Section>
        </div>

        <div className="space-y-4">
          <Section title="Dates">
            <div className="space-y-3">
              {(["appOpen", "appClose"] as const).map((k) => (
                <div key={k}>
                  <label className="label" htmlFor={`d-${k}`}>
                    {k === "appOpen" ? "Applications open" : "Applications close"}
                  </label>
                  <input id={`d-${k}`} type="date" className="input" value={dates[k]} disabled={!edit} onChange={(e) => setDates((d) => ({ ...d, [k]: e.target.value }))} />
                </div>
              ))}
              <div>
                <label className="label" htmlFor="d-rfi">
                  Days to answer a request
                </label>
                <input id="d-rfi" type="number" min={1} max={30} className="input" value={dates.rfiDays} disabled={!edit} onChange={(e) => setDates((d) => ({ ...d, rfiDays: e.target.value }))} />
              </div>
            </div>
          </Section>
          {edit && (
            <div className="space-y-2">
              <Failed error={save.error} />
              <button className="btn-primary w-full" disabled={save.isPending}>
                {save.isPending ? "Saving…" : "Save settings"}
              </button>
            </div>
          )}
          <Section title="Changes">
            <History items={[...s.log].reverse().map((l) => ({ at: l.at, what: l.what }))} />
          </Section>
        </div>
      </form>
    </>
  );
}

/** A date with its year: retention runs years ahead. */
const longDate = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** How long the documents are kept (PRD, Document retention), and the lead's extension. */
function Retention({ eventId, r }: { eventId: string; r: DealRoomSettings["retention"] }) {
  const extend = useExtendRetention(eventId);
  const [months, setMonths] = useState("6");
  const [reason, setReason] = useState("");
  return (
    <Section title="Document retention">
      <p className="text-[14px]">
        Applicants&apos; documents are deleted on <strong className="font-medium">{longDate(r.deleteOn)}</strong>: {r.months} months after the follow-up period ends ({longDate(r.conversionEnd)}). The
        privacy notice tells applicants so.
      </p>
      {r.canExtend ? (
        <form
          className="mt-3 grid gap-2 sm:grid-cols-[140px_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) extend.mutate({ months: Number(months), reason }, { onSuccess: () => setReason("") });
          }}
        >
          <select className="input h-9" aria-label="Extend by" value={months} onChange={(e) => setMonths(e.target.value)}>
            {[3, 6, 12, 24].map((m) => (
              <option key={m} value={m}>
                {m} more months
              </option>
            ))}
          </select>
          <input className="input h-9" aria-label="Why they are kept longer" placeholder="Why, for example a deal still in diligence" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn-secondary btn-sm" disabled={extend.isPending || !reason.trim()}>
            {extend.isPending ? "Extending…" : "Extend"}
          </button>
          <p className="text-[12px] text-slate sm:col-span-3">Every document still kept moves to the new date; the reason goes in the changes. Documents already deleted stay deleted.</p>
          <div className="sm:col-span-3">
            <Failed error={extend.error} />
          </div>
        </form>
      ) : (
        <p className="mt-2 text-[13px] text-slate">Only the lead can keep them longer.</p>
      )}
    </Section>
  );
}

const JOB_NAMES: Record<JobLog["runs"][number]["job"], string> = {
  weekly_digest: "Weekly digest",
  monthly_report: "Monthly report and review",
  overdue_actions: "Overdue next actions",
  archive: "Archive at the conversion end",
  document_deletion: "Document deletion at retention",
};
const stamp = (s: string | null) => (s ? fmtStamp(s) : "–");
/** What a run covered, in words: a week, a month, a day. */
function periodOf(r: JobLog["runs"][number]) {
  const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  if (r.period === "once") return "–";
  if (r.job === "weekly_digest") return `Week of ${day(r.period)}`;
  if (r.job === "monthly_report") return new Date(`${r.period}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  return day(r.period);
}

/**
 * The scheduled jobs after the summit (M4.2): when each runs next, and every run so far with what it did. A job runs
 * once for its week, month or day: the log shows each run exactly once.
 */
function Jobs({ eventId }: { eventId: string }) {
  const q = useQuery({ queryKey: ["dealroom", eventId, "jobs"], queryFn: () => dealRoomApi.jobs(eventId), refetchInterval: 60_000 });
  return (
    <Section title="Scheduled jobs" className="mt-4">
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <Failed error={q.error} />
      ) : (
        <>
          {q.data.archivedAt ? (
            <p className="mb-4 text-[14px] text-slate">Archived {fmtStamp(q.data.archivedAt)}: the Deal Room is read-only, and the jobs after the summit have ended.</p>
          ) : (
            <dl className="mb-5 grid gap-x-6 gap-y-3 text-[14px] sm:grid-cols-3">
              <div>
                <dt className="text-slate">Next weekly digest</dt>
                <dd>{q.data.next.weeklyDigest ? stamp(q.data.next.weeklyDigest) : "None: tracking ends first"}</dd>
              </div>
              <div>
                <dt className="text-slate">Next monthly report</dt>
                <dd>{q.data.next.monthlyReport ? stamp(q.data.next.monthlyReport) : "None: tracking ends first"}</dd>
              </div>
              <div>
                <dt className="text-slate">Archive</dt>
                <dd>{stamp(q.data.next.archive)}</dd>
              </div>
            </dl>
          )}
          {q.data.runs.length ? (
            <table className="w-full text-[14px]">
              <thead>
                <tr>
                  <th className="th">Job</th>
                  <th className="th">For</th>
                  <th className="th">Ran</th>
                  <th className="th">What it did</th>
                </tr>
              </thead>
              <tbody>
                {q.data.runs.map((r, i) => (
                  <tr key={i}>
                    <td className="td font-medium">{JOB_NAMES[r.job]}</td>
                    <td className="td whitespace-nowrap">{periodOf(r)}</td>
                    <td className="td whitespace-nowrap">{fmtStamp(r.ranAt)}</td>
                    <td className="td">{r.summary}{r.count > 1 && r.job !== "weekly_digest" && r.job !== "monthly_report" ? ` (${r.count})` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-[14px] text-slate">No job has run yet. They start the Monday after the summit.</p>
          )}
        </>
      )}
    </Section>
  );
}
