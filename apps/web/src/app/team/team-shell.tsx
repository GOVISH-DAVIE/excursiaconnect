"use client";

/**
 * The staff workspace on the real API (backend-plan.md, M0.5), in the same rail as the rest of the app: the dark
 * ground, the wordmark, the event, and the person. Here the person is whoever is signed in, not a persona picker,
 * and everything under /team reads and writes PostgreSQL. Screens join the rail as their module moves off the
 * prototype store.
 */
import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Rail } from "@/components/ui";
import { ApiError } from "@/features/http";
import { forgetAllLists } from "@/features/scan/hooks/use-desk";
import { useSession } from "@/features/auth/hooks/use-session";
import { useSignOut } from "@/features/auth/hooks/use-sign-in";
import { useDealRoomEvent } from "@/features/dealroom/hooks/use-deal-room-event";
import { useTeam } from "@/features/dealroom/hooks/use-team";
import { menuOf, rolesOf } from "@/features/auth/roles";

const dueDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short" });

export function TeamShell({ children }: { children: ReactNode }) {
  const session = useSession();
  const signOut = useSignOut();
  const router = useRouter();
  const s = session.data;
  const allowed = !!s && s.mfa !== "pending" && s.user.kind !== "participant";
  const eventId = useDealRoomEvent();
  const team = useTeam(allowed && eventId ? eventId : "");

  // not signed in (or an applicant, or half signed in): to the sign-in page, and back here afterwards
  // (the path is read in the browser, here, so the shell doesn't hold up prerendering on dynamic pages)
  // signing out on purpose goes to a plain sign-in: the next person shouldn't be sent back to this one's page
  const signingOut = useRef(false);
  useEffect(() => {
    if (session.isSuccess && !allowed && !signingOut.current) router.replace(`/signin?next=${encodeURIComponent(window.location.pathname)}`);
  }, [session.isSuccess, allowed, router]);

  const me = team.data?.me;
  const roles = rolesOf(allowed ? s : null);
  const persona = roles.admin ? "Algotech" : roles.dealRoom ? `Deal Room${team.data ? ` · ${team.data.event.name}` : ""}` : roles.owner ? "Organiser" : "Workspace";
  const context = allowed ? (
    <div className="space-y-3 text-[13px]">
      {s.mfa === "skipped" && (
        <Link href="/signin" className="block rounded-md bg-coral/15 px-3 py-2 text-coral hover:bg-coral/25">
          Set up your authenticator{s.mfaDueBy ? ` by ${dueDay(s.mfaDueBy)}` : ""}
        </Link>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded bg-white/10 px-2.5 py-1 hover:bg-white/20" onClick={() => {
            signingOut.current = true;
            signOut.mutate(undefined, { onSuccess: () => router.replace("/signin"), onError: () => (signingOut.current = false) });
          }}>
          {signOut.isPending ? "Signing out…" : "Sign out"}
        </button>
        {roles.dealRoom && process.env.NODE_ENV !== "production" && (
          <Link href="/dealroom" className="rounded bg-white/10 px-2.5 py-1 hover:bg-white/20">
            Deal Room prototype
          </Link>
        )}
      </div>
    </div>
  ) : undefined;

  // the session couldn't be read: say why, rather than wait for ever. A browser signed in as a desk scanner (M2.2)
  // holds a session that only scans, so the workspace is closed to it until someone signs out of the scanner.
  if (session.isError) {
    const scanner = session.error instanceof ApiError && session.error.status === 403;
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper px-4">
        <section className="surface w-full max-w-md p-6">
          <h1 className="h2">{scanner ? "This browser is a scanner now" : "The workspace can't load"}</h1>
          <p className="mt-2 text-[15px] text-slate">
            {scanner ? "It is signed in to scan badges, which opens nothing else. Go back to the scanner, or sign out of it to use the workspace here." : session.error.message}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            {scanner ? (
              <>
                <Link href="/desk" className="btn btn-primary">
                  Open the scanner
                </Link>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    signingOut.current = true;
                    forgetAllLists();
                    signOut.mutate(undefined, { onSettled: () => router.replace("/signin") });
                  }}
                >
                  {signOut.isPending ? "Signing out…" : "Sign out of the scanner"}
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-secondary" onClick={() => void session.refetch()}>
                Try again
              </button>
            )}
          </div>
        </section>
      </div>
    );
  }

  return (
    <Rail
      persona={persona}
      who={!allowed ? "Checking your sign-in…" : me ? `${me.name}, ${me.role}` : s.user.name}
      nav={menuOf(roles)}
      context={context}
      footer={<span className="text-ok">Live data</span>}
      drawer
    >
      {/* always rendered, so the server can prerender each screen's shell; each screen waits for the session itself */}
      {children}
    </Rail>
  );
}
