import { Suspense } from "react";
import { OpportunityPage } from "./opportunity";

// the id is read inside the Suspense boundary, so the shell around it prerenders at once
async function Resolved({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <OpportunityPage oppId={id} />;
}

export default function Page({ params }: PageProps<"/team/pipeline/[id]">) {
  return (
    <Suspense fallback={<p className="text-[14px] text-slate">Loading…</p>}>
      <Resolved params={params} />
    </Suspense>
  );
}
