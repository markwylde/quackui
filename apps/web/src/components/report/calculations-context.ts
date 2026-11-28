import type { Calculation } from "@quackui/shared";
import { createContext, useContext } from "react";

/**
 * The open report's own calculations, so value lists, field drops and labels deep in the
 * editor and viewer can carry them without threading them through every component.
 */
export const ReportCalculations = createContext<readonly Calculation[]>([]);

export const useReportCalculations = () => useContext(ReportCalculations);
