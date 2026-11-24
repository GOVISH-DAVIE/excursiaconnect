"use client";

/**
 * One opportunity (M4.1): the pair, where it started, its next action and its stage with the evidence for each, the
 * outcomes in their five tiers (never merged), the owner's notes and both sides' replies. Its owner or the lead works
 * it: a new next action, a stage moved with its evidence, an outcome, a note, a request for an update, closing it
 * with a reason. The lead and coordinators may reassign it. Every refusal comes back from the rules with its reason.
 */
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { CLOSE_REASONS, INSTRUMENTS, type OppView } from "@excursia/contracts/pipeline";
import { fmtStamp } from "@excursia/domain/time";
import { Empty, KV, PageHeader, Section } from "@/components/ui";
import { useDealRoomEvent } from "@/features/dealroom/hooks/use-deal-room-event";
import { useOppActions, useOpportunity } from "@/features/pipeline/hooks/use-pipeline";
import { Failed, Loading, Signed } from "../../bits";
import { StagePill } from "../list";

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const amount = (n: number | null, cur: string | null) => (n ? `${cur ?? ""} ${n.toLocaleString("en-GB")}`.trim() : null);

function Problem({ error }: { error: Error | null }) {
  return error ? (
    <p role="alert" className="rounded-md bg-bad-50 px-3 py-2 text-[14px] text-bad">
      {error.message}
    </p>
  ) : null;
}

/** A form that opens from a quiet button, so the page reads first and acts second. */
function Opens({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <div className="mt-4 rounded-lg border border-line bg-paper p-4">{children(() => setOpen(false))}</div>
  ) : (
    <button type="button" className="btn-secondary btn-sm mt-4" onClick={() => setOpen(true)}>
      {label}
    </button>
  );
}

function Opportunity({ eventId, oppId }: { eventId: string; oppId: string }) {
  const q = useOpportunity(eventId, oppId);
  const act = useOppActions(eventId, oppId);
  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} />;
  const o = q.data;
  const open = !o.closed && o.stage !== "Closed – won";
  const work = o.can.work && open;

  return (
    <>
      <PageHeader
        crumbs={[{ href: "/team/pipeline", label: "Pipeline" }, { label: `${o.seeker.org} · ${o.provider.org}` }]}
        title={`${o.seeker.org} · ${o.provider.org}`}
        badge={<StagePill stage={o.stage} />}
        kicker={`Owned by ${o.owner.name}.${o.meeting ? ` Opened from their meeting on ${fmtStamp(o.meeting.start)}, ${o.meeting.where}${o.meeting.outcome ? `: ${o.meeting.outcome}` : ""}.` : ""}`}
      />
      {o.event.readOnly ? (
        <p className="mb-4 rounded-md bg-paper-200 px-4 py-3 text-[14px] text-slate" role="status">
          Tracking ended on {day(o.event.conversionEnd)}. This record is read-only.
        </p>
      ) : !o.can.work && open ? (
        <p className="mb-4 rounded-md bg-paper-200 px-4 py-3 text-[14px] text-slate" role="status">
          Only {o.owner.name}, its owner, or the lead works this record.{o.can.reassign ? " You can reassign it." : ""}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <NextAction o={o} work={work} act={act} />
          <Stages o={o} work={work} act={act} />
          <Outcomes o={o} work={o.can.work && !o.closed} act={act} />
          <Updates o={o} work={o.can.work && open} act={act} />
        </div>
        <div className="min-w-0 space-y-4">
          <Section title="The pair">
            <KV
              rows={[
                ["Seeker", `${o.seeker.org}${o.seeker.country ? `, ${o.seeker.country}` : ""}`],
                ["Its ask", o.seeker.ask ? `${o.seeker.ask.currency} ${o.seeker.ask.amount.toLocaleString("en-GB")}, ${o.seeker.ask.instrument.toLowerCase()}` : "Not given"],
                [o.provider.label || "Counterparty", `${o.provider.org}${o.provider.country ? `, ${o.provider.country}` : ""}`],
              ]}
            />
          </Section>
          {o.can.reassign && <Reassign o={o} act={act} />}
          <Section title="Monthly reviews">
            {o.reviews.length ? (
              <ul className="space-y-2 text-[14px]">
                {[...o.reviews].reverse().map((r) => (
                  <li key={r.month}>
                    {new Date(`${r.month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })} · {r.by}
                    {r.note && <div className="text-[13px] text-slate">{r.note}</div>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[14px] text-slate">Not reviewed yet.</p>
            )}
          </Section>
          <Section title="History">
            <ol className="space-y-2 text-[13px]">
              {[...o.history].reverse().map((h, i) => (
                <li key={i}>
                  <span className="text-slate">{fmtStamp(h.at)} · {h.who}</span>
                  <div>{h.what}</div>
                </li>
              ))}
            </ol>
          </Section>
        </div>
      </div>
    </>
  );
}

type Act = ReturnType<typeof useOppActions>;

function NextAction({ o, work, act }: { o: OppView; work: boolean; act: Act }) {
  const [text, setText] = useState(o.nextAction);
  const [due, setDue] = useState(o.due && o.due >= o.event.now.slice(0, 10) ? o.due : "");
  return (
    <Section title="Next action">
      {o.stage.startsWith("Closed") ? (
        <p className="text-[15px] text-slate">{o.closed ? `Closed, lost: ${o.closed.reason}. ${o.closed.note}` : "Won: a signed commitment is on the record."}</p>
      ) : (
        <>
          <p className="text-[16px]">{o.nextAction || <span className="text-slate">None set.</span>}</p>
          {o.due && <p className={`mt-1 text-[14px] ${o.overdue ? "font-medium text-bad" : "text-slate"}`}>{o.overdue ? `Overdue: it was due ${day(o.due)}` : `Due ${day(o.due)}`}</p>}
          {work && (
            <Opens label="Set the next action">
              {(close) => (
                <form
                  className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]"
                  onSubmit={(e) => {
                    e.preventDefault();
                    act.next.mutate({ nextAction: text, due }, { onSuccess: close });
                  }}
                >
                  <label className="block">
                    <span className="label">What happens next</span>
                    <input className="input" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} />
                  </label>
                  <label className="block">
                    <span className="label">By</span>
                    <input className="input" type="date" min={o.event.now.slice(0, 10)} value={due} onChange={(e) => setDue(e.target.value)} />
                  </label>
                  <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                    <button className="btn-primary btn-sm" disabled={act.next.isPending || !text.trim() || !due}>
                      {act.next.isPending ? "Saving…" : "Save the next action"}
                    </button>
                    <button type="button" className="btn-quiet btn-sm" onClick={close}>
                      Cancel
                    </button>
                  </div>
                  <div className="sm:col-span-2">
                    <Problem error={act.next.error} />
                  </div>
                </form>
              )}
            </Opens>
          )}
        </>
      )}
    </Section>
  );
}

function Stages({ o, work, act }: { o: OppView; work: boolean; act: Act }) {
  const open = ["Follow-up", "Diligence", "Negotiation", "Closed – won"].filter((s) => s !== o.stage);
  const [stage, setStage] = useState(open[0]);
  const [evidence, setEvidence] = useState("");
  const [reason, setReason] = useState<string>(CLOSE_REASONS[0]);
  const [note, setNote] = useState("");
  const needs = o.stages.find((s) => s.stage === stage)?.needs;
  return (
    <Section title="Stage">
      <ol className="grid gap-3 sm:grid-cols-5">
        {o.stages.map((s) => {
          const here = s.stage === o.stage;
          return (
            <li key={s.stage} className={`rounded-md border px-3 py-2 text-[13px] ${here ? "border-ink bg-white" : s.at ? "border-line bg-white" : "border-dashed border-line text-slate"}`} aria-current={here ? "step" : undefined}>
              <div className={here ? "font-medium" : ""}>{s.stage}</div>
              <div className="text-slate">{s.at ? fmtStamp(s.at) : "Not reached"}</div>
              {s.evidence && <div className="mt-1 line-clamp-3">{s.evidence}</div>}
            </li>
          );
        })}
      </ol>
      {work && (
        <div className="flex flex-wrap gap-x-2">
          <Opens label="Move it on">
            {(close) => (
              <form
                className="grid gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  act.stage.mutate({ stage, evidence }, { onSuccess: close });
                }}
              >
                <label className="block">
                  <span className="label">To</span>
                  <select className="input" value={stage} onChange={(e) => setStage(e.target.value)}>
                    {open.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="label">Evidence</span>
                  <input className="input" value={evidence} maxLength={500} placeholder={needs} onChange={(e) => setEvidence(e.target.value)} />
                  {needs && <span className="mt-1 block text-[13px] text-slate">Needs: {needs.toLowerCase()}.</span>}
                </label>
                <Problem error={act.stage.error} />
                <div className="flex gap-2">
                  <button className="btn-primary btn-sm" disabled={act.stage.isPending}>
                    {act.stage.isPending ? "Saving…" : `Move to ${stage}`}
                  </button>
                  <button type="button" className="btn-quiet btn-sm" onClick={close}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </Opens>
          <Opens label="Close it, lost">
            {(close) => (
              <form
                className="grid gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  act.close.mutate({ reason, note }, { onSuccess: close });
                }}
              >
                <label className="block">
                  <span className="label">Why it ended</span>
                  <select className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
                    {CLOSE_REASONS.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="label">Note</span>
                  <input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
                </label>
                <Problem error={act.close.error} />
                <div className="flex gap-2">
                  <button className="btn-primary btn-sm" disabled={act.close.isPending || !note.trim()}>
                    {act.close.isPending ? "Closing…" : "Close it"}
                  </button>
                  <button type="button" className="btn-quiet btn-sm" onClick={close}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </Opens>
        </div>
      )}
    </Section>
  );
}

function Outcomes({ o, work, act }: { o: OppView; work: boolean; act: Act }) {
  const [kind, setKind] = useState(o.tiers[0].kind);
  const [date, setDate] = useState(o.event.now.slice(0, 10));
  const [evidence, setEvidence] = useState("");
  const [value, setValue] = useState("");
  const [currency, setCurrency] = useState<"USD" | "KES">((o.seeker.ask?.currency as "USD" | "KES") ?? "USD");
  const [instrument, setInstrument] = useState<string>(o.seeker.ask?.instrument ?? INSTRUMENTS[0]);
  const tier = o.tiers.find((t) => t.kind === kind)!;
  const withAmount = tier.signed || kind === "Indicative commitment";
  return (
    <Section title="Outcomes">
      <p className="-mt-2 mb-3 text-[13px] text-slate">Each is recorded on its own, in its tier, and never merged with another.</p>
      {o.outcomes.length ? (
        <ul className="divide-y divide-line text-[14px]">
          {[...o.outcomes].reverse().map((x) => (
            <li key={x.id} className="py-3 first:pt-0">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{x.kind}</span>
                <span className="tabular-nums">{amount(x.amount, x.currency)}</span>
              </div>
              <div className="text-slate">
                {day(x.date)}
                {x.instrument ? ` · ${x.instrument}` : ""} · {x.evidence}
              </div>
              <div className="text-[13px] text-slate">Recorded by {x.by}</div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No outcome yet.</Empty>
      )}
      {work && (
        <Opens label="Record an outcome">
          {(close) => (
            <form
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                const n = Number(value.replace(/[,\s]/g, ""));
                act.outcome.mutate(
                  { kind, date, evidence, amount: withAmount && n > 0 ? n : undefined, currency: withAmount && n > 0 ? currency : undefined, instrument: kind === "Signed commitment" ? (instrument as (typeof INSTRUMENTS)[number]) : undefined },
                  { onSuccess: close },
                );
              }}
            >
              <label className="block sm:col-span-2">
                <span className="label">Tier</span>
                <select className="input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                  {o.tiers.map((t) => (
                    <option key={t.kind}>{t.kind}</option>
                  ))}
                </select>
                <span className="mt-1 block text-[13px] text-slate">Needs: {tier.needs.toLowerCase()}.</span>
              </label>
              <label className="block">
                <span className="label">Dated</span>
                <input className="input" type="date" max={o.event.now.slice(0, 10)} value={date} onChange={(e) => setDate(e.target.value)} />
              </label>
              <label className="block">
                <span className="label">Evidence</span>
                <input className="input" value={evidence} maxLength={500} placeholder="The email, letter or signed document" onChange={(e) => setEvidence(e.target.value)} />
              </label>
              {withAmount && (
                <>
                  <label className="block">
                    <span className="label">Amount{tier.signed ? "" : " (if one was named)"}</span>
                    <input className="input tabular-nums" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
                  </label>
                  <label className="block">
                    <span className="label">Currency</span>
                    <select className="input" value={currency} onChange={(e) => setCurrency(e.target.value as "USD" | "KES")}>
                      <option>USD</option>
                      <option>KES</option>
                    </select>
                  </label>
                </>
              )}
              {kind === "Signed commitment" && (
                <label className="block sm:col-span-2">
                  <span className="label">Pathway</span>
                  <select className="input" value={instrument} onChange={(e) => setInstrument(e.target.value)}>
                    {INSTRUMENTS.map((i) => (
                      <option key={i}>{i}</option>
                    ))}
                  </select>
                </label>
              )}
              <div className="sm:col-span-2">
                <Problem error={act.outcome.error} />
              </div>
              <div className="flex gap-2 sm:col-span-2">
                <button className="btn-primary btn-sm" disabled={act.outcome.isPending || !evidence.trim()}>
                  {act.outcome.isPending ? "Saving…" : "Record it"}
                </button>
                <button type="button" className="btn-quiet btn-sm" onClick={close}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </Opens>
      )}
    </Section>
  );
}

function Updates({ o, work, act }: { o: OppView; work: boolean; act: Act }) {
  const [text, setText] = useState("");
  const [to, setTo] = useState<("seeker" | "provider")[]>(["seeker", "provider"]);
  const waiting = o.requests.filter((r) => !r.answeredAt);
  const from = (f: OppView["updates"][number]["from"]) => (f === "owner" ? "Note" : f === "seeker" ? `Update from ${o.seeker.org}` : `Update from ${o.provider.org}`);
  return (
    <Section title="Notes and updates">
      {waiting.length > 0 && (
        <p className="mb-3 text-[14px] text-slate">
          Waiting on {[...new Set(waiting.map((r) => (r.to === "seeker" ? o.seeker.org : o.provider.org)))].join(" and ")}: asked {fmtStamp(waiting.at(-1)!.at)}.
        </p>
      )}
      {o.updates.length ? (
        <ul className="space-y-3 text-[14px]">
          {[...o.updates].reverse().map((u) => (
            <li key={u.id} className={`rounded-md px-3 py-2.5 ${u.from === "owner" ? "bg-paper-200" : "border border-line bg-white"}`}>
              <div className="text-[13px] text-slate">
                {from(u.from)} · {u.who} · {fmtStamp(u.at)}
              </div>
              <div className="mt-0.5 whitespace-pre-line">{u.text}</div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No notes or updates yet.</Empty>
      )}
      {work && (
        <div className="flex flex-wrap gap-x-2">
          <Opens label="Add a note">
            {(close) => (
              <form
                className="grid gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  act.note.mutate(text, { onSuccess: () => (setText(""), close()) });
                }}
              >
                <label className="block">
                  <span className="label">Note, for the team</span>
                  <textarea className="input" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
                </label>
                <Problem error={act.note.error} />
                <div className="flex gap-2">
                  <button className="btn-primary btn-sm" disabled={act.note.isPending || !text.trim()}>
                    {act.note.isPending ? "Saving…" : "Add the note"}
                  </button>
                  <button type="button" className="btn-quiet btn-sm" onClick={close}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </Opens>
          <Opens label="Ask for an update">
            {(close) => (
              <form
                className="grid gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  act.request.mutate(to, { onSuccess: close });
                }}
              >
                <fieldset>
                  <legend className="label">Ask by email</legend>
                  {(["seeker", "provider"] as const).map((side) => (
                    <label key={side} className="flex items-center gap-2 py-1 text-[14px]">
                      <input type="checkbox" className="size-4 accent-[var(--action)]" checked={to.includes(side)} onChange={() => setTo((t) => (t.includes(side) ? t.filter((x) => x !== side) : [...t, side]))} />
                      {side === "seeker" ? o.seeker.org : o.provider.org}
                    </label>
                  ))}
                  <p className="mt-1 text-[13px] text-slate">They reply from their Deal Room page. Their reply is attached here; the stage stays yours to move.</p>
                </fieldset>
                <Problem error={act.request.error} />
                <div className="flex gap-2">
                  <button className="btn-primary btn-sm" disabled={act.request.isPending || !to.length}>
                    {act.request.isPending ? "Sending…" : "Send the request"}
                  </button>
                  <button type="button" className="btn-quiet btn-sm" onClick={close}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </Opens>
        </div>
      )}
    </Section>
  );
}

function Reassign({ o, act }: { o: OppView; act: Act }) {
  const others = o.owners.filter((x) => x.id !== o.owner.id);
  const [owner, setOwner] = useState(others[0]?.id ?? "");
  const [reason, setReason] = useState("");
  return (
    <Section title="Owner">
      <p className="text-[15px]">{o.owner.name}</p>
      <Opens label="Reassign it">
        {(close) => (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              act.reassign.mutate({ owner, reason }, { onSuccess: close });
            }}
          >
            <label className="block">
              <span className="label">To</span>
              <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)}>
                {others.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}, {x.role}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="label">Why</span>
              <input className="input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            </label>
            <Problem error={act.reassign.error} />
            <div className="flex gap-2">
              <button className="btn-primary btn-sm" disabled={act.reassign.isPending || !owner || !reason.trim()}>
                {act.reassign.isPending ? "Saving…" : "Reassign"}
              </button>
              <button type="button" className="btn-quiet btn-sm" onClick={close}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </Opens>
    </Section>
  );
}

function Gate({ oppId }: { oppId: string }) {
  const eventId = useDealRoomEvent();
  if (!eventId)
    return (
      <p className="text-[14px] text-slate">
        You aren&apos;t on a Deal Room team. <Link href="/team" className="underline underline-offset-4">Your workspace</Link>
      </p>
    );
  return <Opportunity eventId={eventId} oppId={oppId} />;
}

export function OpportunityPage({ oppId }: { oppId: string }) {
  return (
    <Signed>
      <Gate oppId={oppId} />
    </Signed>
  );
}

