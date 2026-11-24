/** The pipeline module, assembled (M4.1): its own reads, the Deal Room's commands → service → controller → routes. */
import type { Db } from "@excursia/db";
import { createCommands } from "../dealroom/dealroom.commands";
import { createDealRoomRepo } from "../dealroom/dealroom.repo";
import { createPipelineController } from "./pipeline.controller";
import { createPipelineRepo } from "./pipeline.repo";
import { pipelineRoutes } from "./pipeline.routes";
import { createPipelineService } from "./pipeline.service";

export function pipelineModule(deps: { db: Db; now: () => Date }) {
  const drRepo = createDealRoomRepo(deps.db);
  const service = createPipelineService({ repo: createPipelineRepo(deps.db), drRepo, commands: createCommands({ repo: drRepo, now: deps.now }), now: deps.now });
  return pipelineRoutes(createPipelineController(service));
}

export { conversionJobs, logJob } from "./pipeline.jobs";
