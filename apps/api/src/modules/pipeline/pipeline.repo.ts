/**
 * The pipeline's reads (M4.1): the opportunities from their own table's columns (owner, stage, closed, the next
 * action's due date), and only the matches, applications and staff they name, never the whole Deal Room. Changes go
 * through the Deal Room's commands (dealroom.commands.ts), which keep these columns in step with the records.
 */
import type { Db } from "@excursia/db";

export function createPipelineRepo(db: Db) {
  return {
    /** The event's opportunities, or one owner's; open ones first, the most urgent due date first. */
    opportunities: (eventId: string, ownerId: string | null) =>
      db.drOpportunity.findMany({
        where: { eventId, ...(ownerId ? { ownerId } : {}) },
        select: { id: true, ownerId: true, stage: true, closed: true, due: true, matchId: true, record: true },
        orderBy: [{ closed: "asc" }, { due: { sort: "asc", nulls: "last" } }, { id: "asc" }],
      }),
    matches: (ids: string[]) => db.drMatch.findMany({ where: { id: { in: ids } }, select: { id: true, seekerId: true, providerId: true } }),
    applications: (ids: string[]) => db.drApplication.findMany({ where: { id: { in: ids } }, select: { id: true, record: true } }),
    staff: (eventId: string) => db.drStaff.findMany({ where: { eventId }, select: { id: true, record: true } }),
    config: (eventId: string) =>
      db.drConfig.findUnique({ where: { eventId }, select: { record: true, event: { select: { id: true, name: true, slug: true } } } }),
    eventBySlug: (slug: string) => db.event.findUnique({ where: { slug }, select: { id: true, name: true, slug: true } }),
    /** The applications this email owns in the event: a participant answers for these only. */
    appIdsOf: async (eventId: string, email: string) => (await db.drApplication.findMany({ where: { eventId, contactEmail: email }, select: { id: true } })).map((a) => a.id),
  };
}
export type PipelineRepo = ReturnType<typeof createPipelineRepo>;
