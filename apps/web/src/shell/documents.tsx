import {
  Boxes,
  Database,
  FileBarChart2,
  History,
  type LucideIcon,
  PackagePlus,
} from "lucide-react";
import type { ComponentType } from "react";
import { ModelDocument } from "@/documents/ModelDocument";
import { ModelDraftDocument } from "@/documents/ModelDraftDocument";
import { ReportDocument } from "@/documents/ReportDocument";
import { RunDocument } from "@/documents/RunDocument";
import { SourceDocument } from "@/documents/SourceDocument";
import type { DocKind } from "./workspace";

/** What each kind of document is: its component, its icon, and what to call it untitled. */
export const DOCS: Record<DocKind, { component: ComponentType; icon: LucideIcon; noun: string }> = {
  report: { component: ReportDocument, icon: FileBarChart2, noun: "Report" },
  model: { component: ModelDocument, icon: Boxes, noun: "Model" },
  modelDraft: { component: ModelDraftDocument, icon: PackagePlus, noun: "New model" },
  run: { component: RunDocument, icon: History, noun: "Run" },
  source: { component: SourceDocument, icon: Database, noun: "Source" },
};
