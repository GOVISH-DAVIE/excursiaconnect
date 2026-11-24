"use client";

/**
 * The pipeline after the summit (M4.1): every opportunity a meeting opened, with its stage, its next action and when
 * it is due, until it closes or the event's conversion end date. The lead and coordinators see them all and review
 * the open ones each month; anyone else who owns one sees their own. Value shows at the stage it is evidenced, per
 * currency, and is never added together (PRD Conversion req. 4).
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import type { PipelineRow, PipelineView } from "@excursia/contracts/pipeline";
import { Empty, PageHeader, Section, Stat, Tone } from "@/components/ui";
import { useDealRoomEvent } from "@/features/dealroom/hooks/use-deal-room-event";
import { usePipeline, useReview } from "@/features/pipeline/hooks/use-pipeline";
import { Failed, Loading, Signed } from "../bits";

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const month = (now: string) => new Date(`${now.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const money = (n: number, cur: string) => (n ? `${cur} ${n >= 1e6 ? `${+(n / 1e6).toFixed(1)}m` : n >= 1e3 ? `${+(n / 1e3).toFixed(0)}k` : n}` : "–");

/** The stage as a pill: open stages quiet, won in green, lost greyed. */
export function StagePill({ stage }: { stage: PipelineRow["stage"] }) {
  return <Tone tone={stage === "Closed – won" ? "ok" : stage === "Closed – lost" ? "mute" : "warn"}>{stage === "Closed – won" ? "Won" : stage === "Closed – lost" ? "Lost" : stage}</Tone>;
}

type Filter = "open" | "overdue" | "Follow-up" | "Diligence" | "Negotiation" | "won" | "lost";
const FILTERS: { key: Filter; label: (v: PipelineView) => string }[] = [
  { key: "open", label: (v) => `Open · ${v.counts.open}` },
  { key: "overdue", label: (v) => `Overdue · ${v.counts.overdue}` },
  { key: "Follow-up", label: (v) => `Follow-up · ${v.counts.byStage["Follow-up"]}` },
  { key: "Diligence", label: (v) => `Diligence · ${v.counts.byStage.Diligence}` },
  { key: "Negotiation", label: (v) => `Negotiation · ${v.counts.byStage.Negotiation}` },
  { key: "won", label: (v) => `Won · ${v.counts.byStage["Closed – won"]}` },
  { key: "lost", label: (v) => `Lost · ${v.counts.byStage["Closed – lost"]}` },
];
const matches = (r: PipelineRow, f: Filter) =>
  f === "open" ? !r.stage.startsWith("Closed") : f === "overdue" ? r.overdue : f === "won" ? r.stage === "Closed – won" : f === "lost" ? r.stage === "Closed – lost" : r.stage === f;

function Pipeline({ eventId }: { eventId: string }) {
  const [view, setView] = useState<"all" | "mine" | undefined>(undefined);
  const q = usePipeline(eventId, view);
  const review = useReview(eventId);
  const [filter, setFilter] = useState<Filter>("open");
  const [find, setFind] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const rows = useMemo(() => {
    const t = find.trim().toLowerCase();
    return (q.data?.rows ?? []).filter((r) => matches(r, filter) && (!t || `${r.seeker.org} ${r.provider.org} ${r.owner.name}`.toLowerCase().includes(t)));
  }, [q.data, filter, find]);
  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} />;
  const v = q.data;
  const reviewable = (r: PipelineRow) => v.can.review && v.scope === "all" && !r.stage.startsWith("Closed") && !r.reviewedThisMonth;
  const toggle = (id: string) => setPicked((p) => (p.has(id) ? new Set([...p].filter((x) => x !== id)) : new Set([...p, id])));
  const currencies = Object.entries(v.values);

  return (
    <>
      <PageHeader
        title="Pipeline"
        kicker={`${v.event.name}: every opportunity a meeting opened, with one owner and a next action, tracked until it closes or ${day(v.event.conversionEnd)} ${v.event.conversionEnd.slice(0, 4)}.`}
        actions={
          v.can.all && (
            <div className="flex gap-1" role="tablist" aria-label="Whose opportunities">
              {(["all", "mine"] as const).map((x) => (
                <button key={x} role="tab" aria-selected={v.scope === x} className={v.scope === x ? "btn-primary btn-sm" : "btn-secondary btn-sm"} onClick={() => setView(x)}>
                  {x === "all" ? "Everyone's" : "Mine"}
                </button>
              ))}
            </div>
          )
        }
      />
      {v.event.readOnly && (
        <p className="mb-4 rounded-md bg-paper-200 px-4 py-3 text-[14px] text-slate" role="status">
          Tracking ended on {day(v.event.conversionEnd)} {v.event.conversionEnd.slice(0, 4)}. These records are read-only now.
        </p>
      )}

      <div className="mb-6 grid grid-cols-2 gap-y-6 sm:grid-cols-4">
        <Stat label="Open" value={v.counts.open} />
        <Stat label="Overdue next actions" value={v.counts.overdue} tone={v.counts.overdue ? "bad" : undefined} />
        <Stat label="Stalled for 30 days" value={v.counts.stalled} tone={v.counts.stalled ? "warn" : undefined} sub={v.counts.stalled ? "Reassign or close" : undefined} />
        {v.scope === "all" && v.can.review ? (
          <Stat label={`To review for ${month(v.event.now)}`} value={v.counts.unreviewed} tone={v.counts.unreviewed ? "coral" : "ok"} />
        ) : (
          <Stat label="Won" value={v.counts.byStage["Closed – won"]} tone={v.counts.byStage["Closed – won"] ? "ok" : undefined} />
        )}
      </div>

      {currencies.length > 0 && (
        <Section title="Value, at the stage it is evidenced" className="mb-4">
          <p className="-mt-2 mb-4 text-[13px] text-slate">Each figure counts only what its evidence shows, per currency. They are never added together.</p>
          <div className="space-y-5">
            {currencies.map(([cur, x]) => (
              <div key={cur} className="grid grid-cols-2 gap-y-5 sm:grid-cols-4">
                <Stat label={`Sought, ${cur}`} value={money(x.sought, cur)} sub="Asks of open opportunities" />
                <Stat label={`Promised, ${cur}`} value={money(x.promised, cur)} sub="Indicative, not binding" />
                <Stat label={`Committed, ${cur}`} value={money(x.committed, cur)} sub="Signed, or approved" />
                <Stat label={`Received, ${cur}`} value={money(x.received, cur)} sub="Disbursed or implemented" tone={x.received ? "ok" : undefined} />
              </div>
            ))}
          </div>
        </Section>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Which opportunities">
          {FILTERS.map((f) => (
            <button key={f.key} role="tab" aria-selected={filter === f.key} className={filter === f.key ? "btn-primary btn-sm" : "btn-secondary btn-sm"} onClick={() => setFilter(f.key)}>
              {f.label(v)}
            </button>
          ))}
        </div>
        <input className="input h-9 max-w-xs text-[14px]" type="search" placeholder="Find an organisation or owner" aria-label="Find an organisation or owner" value={find} onChange={(e) => setFind(e.target.value)} />
      </div>

      {picked.size > 0 && (
        <div className="sticky top-2 z-10 mb-3 flex flex-wrap items-center gap-3 rounded-lg bg-ink px-4 py-3 text-[14px] text-white">
          <span>
            {picked.size} chosen for the {month(v.event.now)} review
          </span>
          <button
            className="btn-primary btn-sm"
            disabled={review.isPending}
            onClick={() => review.mutate({ oppIds: [...picked], note: "" }, { onSuccess: () => setPicked(new Set()) })}
          >
            {review.isPending ? "Marking…" : "Mark them reviewed"}
          </button>
          <button className="btn-quiet btn-sm text-white" onClick={() => setPicked(new Set())}>
            Clear
          </button>
          {review.error && <span className="text-coral">{review.error.message}</span>}
        </div>
      )}
      {review.isSuccess && picked.size === 0 && (
        <p className="mb-3 text-[14px] text-ok" role="status">
          {review.data.reviewed} marked reviewed for {month(v.event.now)}, each logged on its record.
        </p>
      )}

      <Section title={`${rows.length} ${rows.length === 1 ? "opportunity" : "opportunities"}`} flush>
        {rows.length === 0 ? (
          <div className="px-5 pb-5">
            <Empty>{v.rows.length ? "None here. Try another filter." : v.scope === "mine" ? "You own no opportunities yet. A meeting outcome with a next action opens one, with its owner." : "No opportunity yet. A meeting outcome with a next action opens one."}</Empty>
          </div>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {rows.map((r) => (
              <li key={r.id} className="grid gap-x-4 gap-y-2 px-5 py-4 md:grid-cols-[auto_minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)] md:items-start">
                {reviewable(r) ? (
                  <label className="flex items-center gap-2 text-[13px] text-slate md:pt-0.5">
                    <input type="checkbox" className="size-4 accent-[var(--action)]" aria-label={`Choose ${r.seeker.org} and ${r.provider.org} for the monthly review`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
                    <span className="md:hidden">Choose for the review</span>
                  </label>
                ) : (
                  <span className="hidden size-4 md:block" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <Link href={`/team/pipeline/${r.id}`} className="font-medium text-ink underline-offset-4 hover:underline">
                    {r.seeker.org} · {r.provider.org}
                  </Link>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px] text-slate">
                    <StagePill stage={r.stage} />
                    {r.tier && <span>{r.tier}</span>}
                    {r.stalled && <Tone tone="warn">Stalled</Tone>}
                    {r.waitingOn.map((s) => (
                      <Tone key={s} tone="mute">
                        Waiting on the {s}
                      </Tone>
                    ))}
                    {v.can.review && !r.stage.startsWith("Closed") && r.reviewedThisMonth && <span className="text-ok">Reviewed this month</span>}
                  </div>
                </div>
                <div className="min-w-0 text-[14px]">
                  {r.stage.startsWith("Closed") ? (
                    <span className="text-slate">Closed</span>
                  ) : (
                    <>
                      <div className="line-clamp-2">{r.nextAction || <span className="text-slate">No next action set</span>}</div>
                      {r.due && <div className={`mt-0.5 text-[13px] ${r.overdue ? "font-medium text-bad" : "text-slate"}`}>{r.overdue ? `Overdue since ${day(r.due)}` : `Due ${day(r.due)}`}</div>}
                    </>
                  )}
                </div>
                <div className="text-[14px] text-slate md:text-right">{r.owner.name}</div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function Gate() {
  const eventId = useDealRoomEvent();
  if (!eventId) return <PageHeader title="Pipeline" kicker="You aren't on a Deal Room team." />;
  return <Pipeline eventId={eventId} />;
}

export function PipelinePage() {
  return (
    <Signed>
      <Gate />
    </Signed>
  );
}
