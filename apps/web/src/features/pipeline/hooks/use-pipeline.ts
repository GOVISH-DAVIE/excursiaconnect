/**
 * The pipeline (M4.1): the team's list and one opportunity, kept under ["pipeline", eventId] so a change to one
 * refreshes the list; and a participant's follow-ups.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OppView, OutcomeInput } from "@excursia/contracts/pipeline";
import { pipelineApi } from "../api";

const keys = {
  list: (eventId: string, view?: string) => ["pipeline", eventId, "list", view ?? "default"] as const,
  one: (eventId: string, oppId: string) => ["pipeline", eventId, "one", oppId] as const,
  mine: (slug: string) => ["follow-ups", slug] as const,
};

export const usePipeline = (eventId: string, view?: "mine" | "all") => useQuery({ queryKey: keys.list(eventId, view), queryFn: () => pipelineApi.list(eventId, view), staleTime: 15_000 });
export const useOpportunity = (eventId: string, oppId: string) => useQuery({ queryKey: keys.one(eventId, oppId), queryFn: () => pipelineApi.get(eventId, oppId), staleTime: 10_000 });

export function useOppActions(eventId: string, oppId: string) {
  const queryClient = useQueryClient();
  const put = (v: OppView) => {
    queryClient.setQueryData(keys.one(eventId, oppId), v);
    void queryClient.invalidateQueries({ queryKey: ["pipeline", eventId, "list"] });
  };
  return {
    stage: useMutation({ mutationFn: (input: { stage: string; evidence: string }) => pipelineApi.stage(eventId, oppId, input), onSuccess: put }),
    outcome: useMutation({ mutationFn: (input: OutcomeInput) => pipelineApi.outcome(eventId, oppId, input), onSuccess: put }),
    next: useMutation({ mutationFn: (input: { nextAction: string; due: string }) => pipelineApi.next(eventId, oppId, input), onSuccess: put }),
    note: useMutation({ mutationFn: (text: string) => pipelineApi.note(eventId, oppId, text), onSuccess: put }),
    close: useMutation({ mutationFn: (input: { reason: string; note: string }) => pipelineApi.close(eventId, oppId, input), onSuccess: put }),
    request: useMutation({ mutationFn: (to: ("seeker" | "provider")[]) => pipelineApi.request(eventId, oppId, to), onSuccess: put }),
    reassign: useMutation({ mutationFn: (input: { owner: string; reason: string }) => pipelineApi.reassign(eventId, oppId, input), onSuccess: put }),
  };
}

export function useReview(eventId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { oppIds: string[]; note: string }) => pipelineApi.review(eventId, input.oppIds, input.note),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["pipeline", eventId] }),
  });
}

export const useMyFollowUps = (slug: string, enabled: boolean) => useQuery({ queryKey: keys.mine(slug), queryFn: () => pipelineApi.mine(slug), enabled, staleTime: 15_000 });

export function useReply(slug: string, oppId: string) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: (text: string) => pipelineApi.reply(slug, oppId, text), onSuccess: (all) => queryClient.setQueryData(keys.mine(slug), all) });
}
