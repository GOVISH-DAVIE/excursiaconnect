import { runCommand } from "./run";
import { createDealRoomRepo } from "../modules/dealroom/dealroom.repo";
import { stateOf } from "../modules/dealroom/dealroom.commands";
import { doorItems, codesByApp } from "@excursia/domain/dealroom/door";
await runCommand("walk-doors", async ({ db }) => {
  const stored = await createDealRoomRepo(db).load("ev_ca3");
  const at = "2027-02-16 10:40";
  const s = stateOf("ev_ca3", stored!, at);
  const codes = codesByApp(s, "ev_ca3");
  const acc = new Map(s.delegates.map((d) => [d.badgeCode.toLowerCase(), d.accredited]));
  for (const r of s.rooms) {
    const items = doorItems(s, "ev_ca3", r.id, "2027-02-16").filter((i) => i.end > "2027-02-16 10:25" && i.start < "2027-02-16 12:00");
    for (const i of items) console.log(r.name, "|", i.kind, i.start.slice(11), "-", i.end.slice(11), "| table", i.table, "| holders", i.holders.map((c) => `${c}${acc.get(c) ? "" : "(not accredited)"}${i.inside.includes(c) ? "(in)" : ""}`).join(", "));
  }
  const any = [...codes.values()].find((c) => !acc.get(c));
  console.log("an unaccredited badge:", any);
});
