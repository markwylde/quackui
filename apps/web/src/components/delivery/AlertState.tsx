import { ALERT_REASON_TEXT, type AlertResult, type Schedule } from "@quackui/shared";
import { plural } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";

const OUTCOME: Record<AlertResult["outcome"], { label: string; tone: BadgeTone }> = {
  true: { label: "Condition met", tone: "amber" },
  false: { label: "Not met", tone: "neutral" },
  not_evaluated: { label: "Couldn’t be checked", tone: "red" },
};

/** A schedule's alert in words, its newest outcome and why it no longer fits. */
export function ScheduleAlert({ schedule: s }: { schedule: Schedule }) {
  const last = s.lastAlert;
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-[11px] text-fg-3">
      <span className="truncate" title={s.alertText ?? undefined}>
        Alert: {s.alertText ?? "its report or model is unavailable"}
      </span>
      {last && (
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge tone={OUTCOME[last.outcome].tone}>{OUTCOME[last.outcome].label}</Badge>
          {last.reason && <span>{ALERT_REASON_TEXT[last.reason]}</span>}
        </span>
      )}
      {s.alertProblem && <span className="text-warn-fg">{s.alertProblem}</span>}
    </span>
  );
}

/** A scheduled run's alert outcome. */
export function RunAlert({ result }: { result: AlertResult }) {
  if (result.outcome === "not_evaluated")
    return (
      <Alert tone="warning" title="The alert couldn’t be checked">
        {result.condition}
        {result.reason && `: ${ALERT_REASON_TEXT[result.reason]}`}.
      </Alert>
    );
  if (result.outcome === "false")
    return (
      <Alert tone="info" title="Alert condition not met">
        {result.condition}
      </Alert>
    );
  return (
    <Alert tone="warning" title="Alert condition met">
      <p>
        {result.condition} · {plural(result.matchCount, "value meets", "values meet")} it
      </p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {result.matches.map((m, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: matches are a fixed, ordered snapshot
          <li key={i}>
            {m.labels.map((l) => `${l.label}: ${l.value}`).join(", ")}
            {m.labels.length > 0 && " · "}
            <strong>{m.value}</strong>
          </li>
        ))}
        {result.matchCount > result.matches.length && (
          <li>…and {result.matchCount - result.matches.length} more</li>
        )}
      </ul>
    </Alert>
  );
}
