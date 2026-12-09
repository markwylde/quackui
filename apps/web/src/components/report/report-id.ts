import { createContext, useContext } from "react";

/**
 * The open report's id, so its queries deep in the viewer and editor name it and File › Queries
 * can attribute them (admin-slow-queries). Undefined outside a report.
 */
export const ReportIdContext = createContext<string | undefined>(undefined);

export const useReportId = () => useContext(ReportIdContext);
