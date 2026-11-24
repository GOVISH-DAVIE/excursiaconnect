/** The reports' calls to the API (M4.3): the only file in the web app that knows these paths. */
import { ReportTable, ReportsIndex, type ReportKey } from "@excursia/contracts/reports";
import { http } from "../http";

const base = (eventId: string) => `/v1/reports/${eventId}`;

export const reportsApi = {
  index: (eventId: string) => http.get(base(eventId), { schema: ReportsIndex }),
  report: (eventId: string, report: ReportKey, by?: string) => http.get(`${base(eventId)}/${report}`, { query: { by }, schema: ReportTable }),
  csv: (eventId: string, report: ReportKey, by?: string) => http.file(`${base(eventId)}/${report}.csv${by ? `?by=${encodeURIComponent(by)}` : ""}`),
  pack: (eventId: string) => http.file(`${base(eventId)}/pack.csv`),
};
