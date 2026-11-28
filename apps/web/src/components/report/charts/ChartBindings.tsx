import {
  chartRoleSlots,
  dropChartRole,
  type FieldInfo,
  moveChartSlot,
  removeChartSlot,
  resolveField,
} from "@quackui/report";
import {
  CHART_TEMPLATES,
  type ChartBlock,
  type ChartRoleId,
  defaultChartConfig,
  type ModelDefinition,
  validateInlineChartAsset,
} from "@quackui/shared";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { aggregationChoices, applyAggregation } from "../aggregation";
import { useReportCalculations } from "../calculations-context";
import { FieldPicker } from "../DropZone";

export function ChartBindings({
  block,
  model,
  fields,
  label,
  set,
  notify,
  onlyRole,
  replaceSlot,
}: {
  block: ChartBlock;
  model: ModelDefinition;
  fields: Map<string, FieldInfo>;
  label: (field: string) => string;
  set: (block: ChartBlock) => void;
  notify: (message: string, tone?: "info" | "error") => void;
  onlyRole?: ChartRoleId;
  replaceSlot?: string;
}) {
  const calcs = useReportCalculations();
  const template = CHART_TEMPLATES[block.chart];
  return (
    <div className="space-y-3 text-xs">
      {template.roles
        .filter((role) => !onlyRole || onlyRole === role.id)
        .map((role) => {
          const slots = chartRoleSlots(block, role.id);
          return (
            <div key={role.id} className="space-y-1">
              <p className="font-medium">{role.label}</p>
              <ul aria-label={`${role.label} fields`}>
                {slots.map((slot, index) => (
                  <li key={slot.id} className="flex items-center gap-0.5">
                    <span className="min-w-0 flex-1 truncate" title={label(slot.field)}>
                      {label(slot.field)}
                    </span>
                    {(() => {
                      const choices = aggregationChoices(block, slot.field, fields, model, {
                        role: role.id,
                        id: slot.id,
                      });
                      if (choices.length < 2) return null;
                      return (
                        <Select
                          aria-label={`Aggregation of ${label(slot.field)}`}
                          className="h-7 w-20 shrink-0 text-xs"
                          value={choices.find((entry) => entry.checked)?.key}
                          onChange={(event) => {
                            const choice = choices.find(
                              (entry) => entry.key === event.target.value,
                            );
                            const updated = choice && applyAggregation(block, slot.field, choice);
                            if (updated?.type === "chart") set(updated);
                          }}
                        >
                          {choices.map((choice) => (
                            <option
                              key={choice.key}
                              value={choice.key}
                              disabled={!!choice.disabled}
                            >
                              {choice.name}
                            </option>
                          ))}
                        </Select>
                      );
                    })()}
                    {slots.length > 1 && (
                      <>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Move ${label(slot.field)} up`}
                          disabled={index === 0}
                          onClick={() => set(moveChartSlot(block, role.id, slot.id, -1))}
                        >
                          <ArrowUp />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Move ${label(slot.field)} down`}
                          disabled={index === slots.length - 1}
                          onClick={() => set(moveChartSlot(block, role.id, slot.id, 1))}
                        >
                          <ArrowDown />
                        </Button>
                      </>
                    )}
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove ${label(slot.field)}`}
                      onClick={() => {
                        set(
                          removeChartSlot(
                            block,
                            role.id,
                            slot.id,
                            fields.get(slot.field)?.role === "measure",
                          ),
                        );
                      }}
                    >
                      <X />
                    </Button>
                  </li>
                ))}
              </ul>
              <FieldPicker
                model={model}
                accept="any"
                label={
                  replaceSlot ? `Replace a field in ${role.label}` : `Add a field to ${role.label}`
                }
                available={(candidate) => {
                  const field = resolveField(candidate, model, calcs);
                  return !!field && dropChartRole(block, role.id, field, fields, replaceSlot).ok;
                }}
                onPick={(candidate) => {
                  const field = resolveField(candidate, model, calcs);
                  if (!field) return;
                  const result = dropChartRole(block, role.id, field, fields, replaceSlot);
                  if (result.ok) set(result.block);
                  else notify(result.message, "error");
                }}
              />
            </div>
          );
        })}
      {!onlyRole && template.requiresAsset && <MapAssetControls block={block} set={set} />}
    </div>
  );
}

function MapAssetControls({ block, set }: { block: ChartBlock; set: (block: ChartBlock) => void }) {
  const id = useId();
  const config = block.chartConfig ?? defaultChartConfig();
  const asset = config.asset;
  const [inline, setInline] = useState(asset?.kind === "inline");
  const [key, setKey] = useState(asset?.kind === "inline" ? asset.featureKey : "name");
  const [text, setText] = useState(
    asset?.kind === "inline" ? JSON.stringify(asset.geometry, null, 2) : "",
  );
  const [issue, setIssue] = useState("");
  return (
    <fieldset className="space-y-2 border-t border-line-soft pt-2">
      <legend className="font-medium">Map asset</legend>
      <p>
        {asset?.kind === "inline"
          ? "Inline GeoJSON"
          : asset
            ? "Natural Earth world"
            : "No map selected"}
      </p>
      <div className="flex flex-wrap gap-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setInline(false);
            set({
              ...block,
              chartConfig: { ...config, asset: { kind: "builtin", id: "world", revision: 1 } },
            });
          }}
        >
          Use world map
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={inline}
          onClick={() => setInline((show) => !show)}
        >
          Inline GeoJSON
        </Button>
      </div>
      {inline && (
        <form
          className="space-y-1"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              const geometry = JSON.parse(text);
              const featureKey = key.trim();
              if (!featureKey) {
                setIssue("Enter a feature property for matching regions.");
                return;
              }
              const [problem] = validateInlineChartAsset(geometry, featureKey);
              if (problem) {
                setIssue(`${problem.path} — ${problem.message}`);
                return;
              }
              set({
                ...block,
                chartConfig: {
                  ...config,
                  asset: { kind: "inline", revision: 1, featureKey, geometry },
                },
              });
              setIssue("");
            } catch {
              setIssue("Enter valid GeoJSON.");
            }
          }}
        >
          <label htmlFor={`${id}-key`}>Feature key</label>
          <Input
            id={`${id}-key`}
            value={key}
            maxLength={200}
            onChange={(event) => setKey(event.target.value)}
          />
          <label htmlFor={`${id}-geo`}>GeoJSON</label>
          <textarea
            id={`${id}-geo`}
            rows={6}
            className="w-full border border-field bg-surface px-2 py-1 font-mono"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          {issue && (
            <p role="alert" className="text-red-700">
              {issue}
            </p>
          )}
          <Button type="submit" size="sm">
            Apply map
          </Button>
        </form>
      )}
    </fieldset>
  );
}
