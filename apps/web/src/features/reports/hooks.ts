/** The reports (M4.3): the index and one report, each refreshed every minute while open; CSV downloads. */
import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReportKey } from "@excursia/contracts/reports";
import { downloadText } from "@/lib/download";
import { reportsApi } from "./api";

export const useReportsIndex = (eventId: string) => useQuery({ queryKey: ["reports", eventId], queryFn: () => reportsApi.index(eventId), staleTime: 30_000, refetchInterval: 60_000 });
export const useReport = (eventId: string, report: ReportKey | null, by?: string) =>
  useQuery({ queryKey: ["reports", eventId, report, by ?? ""], queryFn: () => reportsApi.report(eventId, report!, by), enabled: !!report, staleTime: 30_000, refetchInterval: 60_000 });

/** A CSV from the API, saved by the browser; the API's file name isn't readable across origins, so the page names it. */
export function useDownload() {
  return useMutation({
    mutationFn: async ({ get, name }: { get: () => ReturnType<typeof reportsApi.pack>; name: string }) => {
      const f = await get();
      downloadText(f.filename ?? name, f.text, "text/csv");
    },
  });
}
