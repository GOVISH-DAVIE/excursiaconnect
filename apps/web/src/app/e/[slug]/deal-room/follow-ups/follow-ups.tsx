"use client";

/**
 * A participant's follow-ups after the summit (M4.1; PRD Conversion req. 6): each counterparty they met whose deal the
 * Deal Room team is tracking, what the team asked them, and what they sent. They reply here; the reply goes to the
 * team's record and its owner is told. The deal's stage and the team's notes stay with the team.
 */
import { useState } from "react";
import type { MyFollowUp } from "@excursia/contracts/pipeline";
import { fmtStamp } from "@excursia/domain/time";
import { useMyFollowUps, useReply } from "@/features/pipeline/hooks/use-pipeline";
import { Panel, ParticipantPage, Skeleton } from "../participant";

export function MyFollowUpsPage({ slug }: { slug: string }) {
  return (
    <ParticipantPage
      slug={slug}
      page="follow-ups"
      title="Follow-ups"
      lede="After the summit the Deal Room team follows each deal that came out of your meetings. When they ask how it is going, answer here."
      signIn="Sign in to answer the Deal Room team"
    >
      <Body slug={slug} />
    </ParticipantPage>
  );
}

function Body({ slug }: { slug: string }) {
  const q = useMyFollowUps(slug, true);
  if (q.isPending) return <Skeleton rows={4} />;
  if (q.isError)
    return (
      <Panel title="Your follow-ups didn't load">
        <p className="mb-4 text-[15px] text-slate">{q.error.message}</p>
        <button className="btn-secondary" onClick={() => q.refetch()}>
          Try again
        </button>
      </Panel>
    );
  const { items, event } = q.data;
  if (!items.length)
    return (
      <Panel>
        <p className="text-[15px] text-slate">Nothing to follow up yet. When a meeting of yours ends with a next step, the Deal Room team follows it here.</p>
      </Panel>
    );
  const asked = items.filter((x) => x.open && x.requests[0] && !x.requests[0].answeredAt);
  return (
    <div className="space-y-4">
      {event.readOnly && (
        <p className="rounded-md bg-paper-200 px-4 py-3 text-[14px] text-slate" role="status">
          Follow-up has ended for {event.name}. Your updates stay on record.
        </p>
      )}
      {asked.length > 0 && !event.readOnly && (
        <p className="text-[15px]" role="status">
          The team is waiting on {asked.length === 1 ? "one update" : `${asked.length} updates`} from you.
        </p>
      )}
      {[...asked, ...items.filter((x) => !asked.includes(x))].map((x) => (
        <FollowUp key={x.id} slug={slug} x={x} locked={event.readOnly} />
      ))}
    </div>
  );
}

function FollowUp({ slug, x, locked }: { slug: string; x: MyFollowUp; locked: boolean }) {
  const reply = useReply(slug, x.id);
  const [text, setText] = useState("");
  const waiting = x.open && x.requests[0] && !x.requests[0].answeredAt;
  return (
    <Panel title={`With ${x.with}`} aside={waiting ? <span className="pill bg-coral/15 text-coral">Update asked</span> : !x.open ? <span className="pill bg-paper-200 text-slate">Closed</span> : undefined}>
      {x.met && <p className="-mt-1 mb-3 text-[14px] text-slate">You met on {fmtStamp(x.met)}.</p>}
      {waiting && <p className="mb-3 text-[15px]">The Deal Room team asked for an update on {fmtStamp(x.requests[0].at)}.</p>}
      {x.sent.length > 0 && (
        <div className="mb-4">
          <h3 className="label">What you sent</h3>
          <ul className="space-y-2 text-[15px]">
            {[...x.sent].reverse().map((u, i) => (
              <li key={i} className="rounded-md bg-paper-200 px-3 py-2">
                <div className="text-[13px] text-slate">{fmtStamp(u.at)}</div>
                <div className="whitespace-pre-line">{u.text}</div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {x.open && !locked && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            reply.mutate(text, { onSuccess: () => setText("") });
          }}
        >
          <label className="label" htmlFor={`reply-${x.id}`}>
            {waiting ? "Your update" : "Send an update"}
          </label>
          <textarea id={`reply-${x.id}`} className="input" rows={3} maxLength={2000} value={text} placeholder={`Where things stand with ${x.with}: what has happened, what comes next`} onChange={(e) => setText(e.target.value)} />
          {reply.error && (
            <p role="alert" className="mt-2 rounded-md bg-bad-50 px-3 py-2 text-[14px] text-bad">
              {reply.error.message}
            </p>
          )}
          {reply.isSuccess && !text && (
            <p className="mt-2 text-[14px] text-ok" role="status">
              Sent to the Deal Room team.
            </p>
          )}
          <button className="btn-primary mt-3 w-full sm:w-auto" disabled={reply.isPending || !text.trim()}>
            {reply.isPending ? "Sending…" : "Send the update"}
          </button>
        </form>
      )}
    </Panel>
  );
}
