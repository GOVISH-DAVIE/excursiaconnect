"use client";

/**
 * The Deal Room's reports (M4.3; Deal Room PRD, Reporting): the targets beside the actuals with their deadlines, the
 * funnel's stages kept apart (applicants, approved participants, meetings, active opportunities, commitments, funds
 * received), then one report per area this person reads, broken down the ways the PRD lists, each downloadable as CSV.
 * The lead also downloads the post-summit pack, one row per opportunity. The report and its breakdown are kept in
 * the address, so a link opens the same table.
 */
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import type { ReportKey, ReportTable, ReportsIndex } from "@excursia/contracts/reports";
import { Empty, PageHeader, Section, Stat, Tabs } from "@/components/ui";
import { useDealRoomEvent } from "@/features/dealroom/hooks/use-deal-room-event";
import { reportsApi } from "@/features/reports/api";
import { useDownload, useReport, useReportsIndex } from "@/features/reports/hooks";
import { Failed, Loading, Signed } from "../bits";

const day = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const cell = (v: number | null, kind: ReportTable["columns"][number]["kind"]) =>
  v === null ? "–" : kind === "days" ? `${v} d` : kind === "percent" ? `${v}%` : kind === "money" ? (v ? v.toLocaleString("en-GB") : "–") : v.toLocaleString("en-GB");

function Targets({ i }: { i: ReportsIndex }) {
  return (
    <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {i.targets.map((t) => {
        const share = t.target ? Math.min(1, t.value / t.target) : null;
        const late = t.target !== null && t.value < t.target && i.event.now.slice(0, 10) > t.due;
        return (
          <section key={t.label} className="surface p-5">
            <div className="text-[14px] font-medium">{t.label}</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-[32px] leading-none font-medium tabular-nums">{t.value}</span>
              {t.target !== null && <span className="text-[15px] text-slate tabular-nums">of {t.target}</span>}
            </div>
            {share !== null && (
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-paper-200" role="meter" aria-valuemin={0} aria-valuemax={t.target!} aria-valuenow={t.value} aria-label={`${t.label}: ${t.value} of ${t.target}`}>
                <div className={`h-full rounded-full ${share >= 1 ? "bg-ok" : late ? "bg-bad" : "bg-coral"}`} style={{ width: `${share * 100}%` }} />
              </div>
            )}
            <div className={`mt-2 text-[13px] ${late ? "font-medium text-bad" : "text-slate"}`}>{t.target !== null ? `${late ? "Missed: due" : "Due"} ${day(t.due)}` : `Until ${day(t.due)}`}</div>
            <p className="mt-1 text-[13px] text-slate">{t.sub}</p>
          </section>
        );
      })}
    </div>
  );
}

function Table({ eventId, t, onBy }: { eventId: string; t: ReportTable; onBy: (by: string) => void }) {
  const download = useDownload();
  return (
    <Section
      title={t.title}
      flush
      action={
        <div className="flex flex-wrap items-center gap-2">
          {t.breakdowns.length > 1 && (
            <label className="flex items-center gap-2 text-[14px]">
              <span className="text-slate">By</span>
              <select className="input h-9 w-auto py-0 text-[14px]" value={t.by} onChange={(e) => onBy(e.target.value)} aria-label="Break the report down by">
                {t.breakdowns.map((b) => (
                  <option key={b.key} value={b.key}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="btn-secondary btn-sm" disabled={download.isPending} onClick={() => download.mutate({ get: () => reportsApi.csv(eventId, t.report, t.by), name: `deal-room-${t.report}-by-${t.by}.csv` })}>
            {download.isPending ? "Preparing…" : "Download CSV"}
          </button>
        </div>
      }
    >
      <p className="-mt-1 px-5 pb-3 text-[14px] text-slate">{t.lede}</p>
      {download.error && (
        <p role="alert" className="mx-5 mb-3 rounded-md bg-bad-50 px-3 py-2 text-[14px] text-bad">
          {download.error.message}
        </p>
      )}
      {t.rows.length ? (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr>
                <th className="th sticky left-0 bg-white">{t.breakdowns.find((b) => b.key === t.by)?.label}</th>
                {t.columns.map((c) => (
                  <th key={c.key} className="th-r">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {t.rows.map((r) => (
                <tr key={r.label}>
                  <td className="td sticky left-0 bg-white font-medium">{r.label}</td>
                  {t.columns.map((c) => (
                    <td key={c.key} className="td-r tabular-nums">
                      {cell(r.values[c.key] ?? null, c.kind)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t-2 border-line-strong">
                <td className="td sticky left-0 bg-white font-medium">{t.total.label}</td>
                {t.columns.map((c) => (
                  <td key={c.key} className="td-r font-medium tabular-nums">
                    {cell(t.total.values[c.key] ?? null, c.kind)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div className="px-5 pb-5">
          <Empty>Nothing to report yet.</Empty>
        </div>
      )}
    </Section>
  );
}

function Reports({ eventId }: { eventId: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const index = useReportsIndex(eventId);
  const download = useDownload();
  const asked = params.get("report") as ReportKey | null;
  const list = index.data?.reports ?? [];
  const current = list.find((r) => r.key === asked)?.key ?? list[0]?.key ?? null;
  const by = params.get("by") ?? undefined;
  const report = useReport(eventId, current, by);
  const go = (report: ReportKey, by?: string) => {
    const q = new URLSearchParams({ report, ...(by ? { by } : {}) });
    router.replace(`${path}?${q}`, { scroll: false });
  };
  if (index.isPending) return <Loading />;
  if (index.isError) return <Failed error={index.error} />;
  const i = index.data;
  return (
    <>
      <PageHeader
        title="Reports"
        kicker={`${i.event.name}: the targets beside the actuals, then a report for each area you work on, broken down and downloadable as CSV.`}
        actions={
          i.pack && (
            <button className="btn-secondary btn-sm" disabled={download.isPending} onClick={() => download.mutate({ get: () => reportsApi.pack(eventId), name: "deal-room-post-summit-pack.csv" })}>
              {download.isPending ? "Preparing…" : "Download the post-summit pack"}
            </button>
          )
        }
      />
      {download.error && (
        <p role="alert" className="mb-4 rounded-md bg-bad-50 px-3 py-2 text-[14px] text-bad">
          {download.error.message}
        </p>
      )}
      <Targets i={i} />
      <Section title="From applicant to funds received" className="mb-6">
        <p className="-mt-2 mb-4 text-[13px] text-slate">Each stage counted on its own, never merged with the next.</p>
        <div className="grid grid-cols-2 gap-y-6 sm:grid-cols-3 lg:grid-cols-6">
          {i.funnel.map((f) => (
            <Stat key={f.label} label={f.label} value={f.value} />
          ))}
        </div>
      </Section>
      {current ? (
        <>
          <Tabs tabs={list.map((r) => r.title)} value={list.find((r) => r.key === current)!.title} onChange={(t) => go(list.find((r) => r.title === t)!.key)} />
          {report.isPending ? <Loading /> : report.isError ? <Failed error={report.error} /> : <Table eventId={eventId} t={report.data} onBy={(b) => go(current, b)} />}
        </>
      ) : (
        <Empty>Your role reads the targets above; the reports by area are for the team that works them.</Empty>
      )}
    </>
  );
}

function Gate() {
  const eventId = useDealRoomEvent();
  if (!eventId) return <PageHeader title="Reports" kicker="You aren't on a Deal Room team." />;
  return <Reports eventId={eventId} />;
}

// the report and its breakdown are read from the address inside the Suspense boundary, so the shell prerenders at once
export function ReportsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Signed>
        <Gate />
      </Signed>
    </Suspense>
  );
}
