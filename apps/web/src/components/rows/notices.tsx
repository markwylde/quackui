import type { RowScope } from "@quackui/shared";
import { useQuery } from "@tanstack/react-query";
import { Alert } from "@/components/ui/alert";
import { api } from "@/lib/api";

/** What row security means for the data on screen (add-row-level-security). */
export function RowScopeNotice({ scope, className }: { scope?: RowScope; className?: string }) {
  if (scope === "limited")
    return (
      <Alert tone="info" title="Data is limited" className={className}>
        Row security is on for this model: you see only the rows your groups allow.
      </Alert>
    );
  if (scope === "none")
    return (
      <Alert tone="warning" title="No data is available to you" className={className}>
        Row security is on for this model and none of your groups has access to its rows. Ask an
        admin if you need them.
      </Alert>
    );
  return null;
}

/** The notice for a model's data, read from the (cached) model detail. */
export function ModelRowScopeNotice({
  modelId,
  className,
}: {
  modelId: string;
  className?: string;
}) {
  const q = useQuery({ queryKey: ["model", modelId], queryFn: () => api.getModel(modelId) });
  return (
    <>
      <RowScopeNotice scope={q.data?.rowScope} className={className} />
      <ColumnScopeNotice limited={!!q.data?.columnScope} className={className} />
    </>
  );
}

/** What column security means for the data on screen (add-column-level-security). */
export function ColumnScopeNotice({
  limited,
  className,
}: {
  limited: boolean;
  className?: string;
}) {
  if (!limited) return null;
  return (
    <Alert tone="info" title="Some columns are limited" className={className}>
      Column security hides or masks some fields for you. Masked values show as •••.
    </Alert>
  );
}

/** Shown instead of a run's data to people whose data access differs from the run's. */
export function RunDataWithheld({ onRunNow }: { onRunNow?: () => void }) {
  return (
    <Alert tone="info" title="This run’s data isn’t shown to you">
      It was made with different data access than yours, or row or column security changed since.
      Its results, errors and log are hidden.{" "}
      {onRunNow && (
        <button type="button" className="font-medium underline" onClick={onRunNow}>
          Run now
        </button>
      )}{" "}
      {onRunNow && "to see the report with your data."}
    </Alert>
  );
}
