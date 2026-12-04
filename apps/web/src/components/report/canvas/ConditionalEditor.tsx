/** Highlight rules and a colour scale for the selected table column or crosstab measure. */
import {
  type CellStyle,
  CONDITION_LABEL,
  CONDITIONS_FOR,
  describeCondition,
  nextId,
  numberThreshold,
  reversedRange,
  ruleSuits,
  shiftDecimal,
  thresholdText,
} from "@quackui/report";
import {
  type ColorScale,
  ColorScaleSchema,
  type ColumnFormat,
  type Conditional,
  type ConditionOp,
  type ConditionValue,
  conditionArity,
  DIVERGING_SCHEMES,
  type HighlightRule,
  isDiverging,
  MAX_CONDITION_TEXT,
  MAX_RULE_NOTE,
  MAX_RULES,
  RULE_CUE_MESSAGE,
  RULE_ICONS,
  type RuleIcon,
  SCALE_STEPS,
  type ScaleScheme,
  SEQUENTIAL_SCHEMES,
  TONES,
  type Tone,
  type ValueKind,
} from "@quackui/shared";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { CellContent, cellColors, cellProps, RULE_ICON } from "../ConditionalCell";

const TONE_LABEL: Record<Tone, string> = {
  positive: "Positive",
  negative: "Negative",
  warning: "Warning",
  information: "Information",
  neutral: "Neutral",
  accent: "Accent",
};
const SCHEME_LABEL: Record<ScaleScheme, string> = {
  blue: "Blue",
  green: "Green",
  amber: "Amber",
  "red-green": "Red to green",
  "red-blue": "Red to blue",
  "orange-blue": "Orange to blue",
};

const VALUE_HINT: Record<ValueKind, string> = {
  number: "Enter a number",
  date: "Choose a date",
  text: "Enter some text",
  boolean: "Choose yes or no",
};

/** What a typed threshold stores, or null while it isn't valid. */
function parseThreshold(
  kind: ValueKind,
  text: string,
  format: ColumnFormat | undefined,
): ConditionValue | null {
  if (kind === "number") {
    const typed = text.trim();
    if (numberThreshold(typed) === null) return null;
    return numberThreshold(format?.kind === "percent" ? shiftDecimal(typed, -2) : typed);
  }
  if (kind === "boolean") return text === "true" ? true : text === "false" ? false : null;
  return text === "" ? null : text;
}

const asText = (v: ConditionValue | undefined, format: ColumnFormat | undefined) =>
  v === undefined ? "" : typeof v === "boolean" ? String(v) : thresholdText(v, format);

/** An input that applies its text on Enter or when it loses focus. */
function DraftInput({
  label,
  value,
  onCommit,
  onEdit,
  ...props
}: {
  label: string;
  value: string;
  onCommit: (text: string) => void;
  onEdit?: () => void;
  type?: "text" | "date";
  placeholder?: string;
  maxLength?: number;
  inputMode?: "decimal";
  "aria-invalid"?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== value) onCommit(draft);
  };
  return (
    <Input
      {...props}
      aria-label={label}
      value={draft ?? value}
      onChange={(e) => {
        onEdit?.();
        setDraft(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(null);
      }}
      className="h-7 min-w-0 flex-1 px-1.5 text-xs"
    />
  );
}

function RuleEditor({
  rule,
  index,
  count,
  kind,
  format,
  onChange,
  onMove,
  onRemove,
}: {
  rule: HighlightRule;
  index: number;
  count: number;
  kind: ValueKind;
  format?: ColumnFormat;
  onChange: (rule: HighlightRule) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  // A condition still missing a value is kept here until it can be stored.
  const [pending, setPending] = useState<{ op: ConditionOp; texts: string[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Undo, or any other change of the stored condition, wins over an unfinished one.
  const stored = JSON.stringify([rule.op, rule.values]);
  const [seen, setSeen] = useState(stored);
  if (seen !== stored) {
    setSeen(stored);
    setPending(null);
    setProblem(null);
  }
  const op = pending?.op ?? rule.op;
  const texts = pending?.texts ?? rule.values.map((v) => asText(v, format));
  const name = `Rule ${index + 1}`;
  const arity = conditionArity(op);
  const ops = CONDITIONS_FOR[kind].includes(op)
    ? CONDITIONS_FOR[kind]
    : [...CONDITIONS_FOR[kind], op];

  const condition = (nextOp: ConditionOp, nextTexts: string[]) => {
    const values = nextTexts
      .slice(0, conditionArity(nextOp))
      .map((t) => parseThreshold(kind, t, format));
    const complete = values.length === conditionArity(nextOp) && !values.includes(null);
    const next = { ...rule, op: nextOp, values: values as ConditionValue[] };
    if (!complete || !ruleSuits(kind, next)) {
      setPending({ op: nextOp, texts: nextTexts });
      setProblem(
        complete && reversedRange(kind, next)
          ? "Put the lower end first"
          : complete
            ? `At most ${MAX_CONDITION_TEXT} characters`
            : `${VALUE_HINT[kind]} to apply this condition`,
      );
      return;
    }
    setPending(null);
    setProblem(null);
    onChange(next);
  };
  const setOp = (nextOp: ConditionOp) => {
    const n = conditionArity(nextOp);
    const blank = kind === "boolean" ? "true" : "";
    condition(
      nextOp,
      Array.from({ length: n }, (_, i) => texts[i] ?? blank),
    );
  };
  const setCue = (patch: { bold?: boolean; icon?: RuleIcon | undefined }) => {
    const { icon: _icon, ...rest } = rule;
    const icon = "icon" in patch ? patch.icon : rule.icon;
    const next = { ...rest, bold: patch.bold ?? rule.bold, ...(icon ? { icon } : {}) };
    if (!next.bold && !next.icon) {
      setProblem(`${RULE_CUE_MESSAGE}.`);
      return;
    }
    setProblem(null);
    onChange(next);
  };

  const style: CellStyle = {
    kind: "rule",
    ruleId: rule.id,
    tone: rule.tone,
    apply: rule.apply,
    bold: rule.bold,
    ...(rule.icon ? { icon: rule.icon } : {}),
    cue: rule.note || describeCondition(rule, format),
  };
  return (
    <li
      data-rule-editor={rule.id}
      aria-label={`${name}: ${describeCondition(rule, format)}`}
      className="space-y-1.5 border border-line-soft p-2"
    >
      <div className="flex items-center gap-0.5">
        <span
          data-testid="rule-preview"
          {...cellProps(style)}
          style={cellColors(style)}
          className="min-w-0 flex-1 truncate px-1.5 py-0.5 text-xs"
        >
          <CellContent style={style} text={describeCondition(rule, format)} />
        </span>
        <Button
          size="icon"
          variant="ghost"
          data-move="up"
          aria-label={`Move ${name} up`}
          disabled={index === 0}
          onClick={() => onMove(-1)}
        >
          <ArrowUp />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          data-move="down"
          aria-label={`Move ${name} down`}
          disabled={index === count - 1}
          onClick={() => onMove(1)}
        >
          <ArrowDown />
        </Button>
        <Button size="icon" variant="ghost" aria-label={`Remove ${name}`} onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Select
          aria-label={`${name} condition`}
          value={op}
          onChange={(e) => setOp(e.target.value as ConditionOp)}
          className={cn("h-7 shrink-0 text-xs", arity === 1 ? "w-36" : "w-full")}
        >
          {ops.map((o) => (
            <option key={o} value={o}>
              {CONDITION_LABEL[o]}
            </option>
          ))}
        </Select>
        {Array.from({ length: arity }, (_, i) => {
          const label = `${name} ${arity === 2 ? (i === 0 ? "from" : "to") : "value"}${
            format?.kind === "percent" ? " (%)" : ""
          }`;
          const setText = (t: string) =>
            condition(
              op,
              Array.from({ length: arity }, (_, j) => (j === i ? t : (texts[j] ?? ""))),
            );
          return kind === "boolean" ? (
            <Select
              // biome-ignore lint/suspicious/noArrayIndexKey: a condition's values are positional
              key={i}
              aria-label={label}
              value={texts[i] ?? "true"}
              onChange={(e) => setText(e.target.value)}
              className="h-7 min-w-0 flex-1 text-xs"
            >
              <option value="true">Yes</option>
              <option value="false">No</option>
            </Select>
          ) : (
            <DraftInput
              // biome-ignore lint/suspicious/noArrayIndexKey: a condition's values are positional
              key={i}
              label={label}
              type={kind === "date" ? "date" : "text"}
              {...(kind === "number" ? { inputMode: "decimal" as const } : {})}
              aria-invalid={!!pending}
              maxLength={MAX_CONDITION_TEXT}
              value={texts[i] ?? ""}
              placeholder={format?.kind === "percent" ? "%" : undefined}
              onCommit={setText}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Select
          aria-label={`${name} tone`}
          value={rule.tone}
          onChange={(e) => onChange({ ...rule, tone: e.target.value as Tone })}
          className="h-7 w-28 text-xs"
        >
          {TONES.map((t) => (
            <option key={t} value={t}>
              {TONE_LABEL[t]}
            </option>
          ))}
        </Select>
        <Select
          aria-label={`${name} applies to`}
          value={rule.apply}
          onChange={(e) => onChange({ ...rule, apply: e.target.value as "fill" | "text" })}
          className="h-7 min-w-0 flex-1 text-xs"
        >
          <option value="fill">Fill</option>
          <option value="text">Text colour</option>
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={`${name} icon`}
          value={rule.icon ?? "none"}
          onChange={(e) =>
            setCue({ icon: e.target.value === "none" ? undefined : (e.target.value as RuleIcon) })
          }
          className="h-7 w-28 text-xs"
        >
          <option value="none">No icon</option>
          {RULE_ICONS.map((i) => (
            <option key={i} value={i}>
              {RULE_ICON[i].label}
            </option>
          ))}
        </Select>
        <label className="flex h-7 items-center gap-1.5 text-[13px]">
          <input
            type="checkbox"
            aria-label={`${name} bold`}
            checked={rule.bold}
            onChange={(e) => setCue({ bold: e.target.checked })}
          />
          Bold
        </label>
      </div>
      <div className="flex">
        <DraftInput
          label={`${name} note`}
          value={rule.note ?? ""}
          placeholder="Note (optional)"
          maxLength={MAX_RULE_NOTE}
          onCommit={(t) => {
            const { note: _old, ...rest } = rule;
            const note = t.trim().slice(0, MAX_RULE_NOTE);
            onChange(note ? { ...rest, note } : rest);
          }}
        />
      </div>
      {problem && (
        <p role="alert" className="text-xs text-bad">
          {problem}
        </p>
      )}
    </li>
  );
}

function ScaleEditor({
  scale,
  format,
  onChange,
}: {
  scale: ColorScale | undefined;
  format?: ColumnFormat;
  onChange: (scale: ColorScale | undefined) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const apply = (next: ColorScale | undefined) => {
    const parsed = next && ColorScaleSchema.safeParse(next);
    if (parsed && !parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "This scale isn't valid");
      return;
    }
    setProblem(null);
    onChange(next);
  };
  const end = (key: "min" | "mid" | "max", label: string, placeholder: string) => {
    if (!scale) return null;
    return (
      <DraftInput
        key={key}
        label={`${label}${format?.kind === "percent" ? " (%)" : ""}`}
        inputMode="decimal"
        value={asText(scale[key], format)}
        placeholder={placeholder}
        onEdit={() => setProblem(null)}
        onCommit={(text) => {
          const { [key]: _old, ...rest } = scale;
          if (!text.trim()) return apply(rest);
          const v = parseThreshold("number", text, format);
          const n = v === null ? Number.NaN : Number(v);
          if (!Number.isFinite(n)) return setProblem("Enter a number, or leave it empty");
          apply({ ...rest, [key]: n });
        }}
      />
    );
  };
  return (
    <div className="space-y-1.5">
      <Select
        aria-label="Colour scale"
        value={scale?.scheme ?? "none"}
        onChange={(e) => {
          if (e.target.value === "none") return apply(undefined);
          const scheme = e.target.value as ScaleScheme;
          const { mid, ...rest } = scale ?? {};
          apply({ ...rest, scheme, ...(isDiverging(scheme) && mid !== undefined ? { mid } : {}) });
        }}
        className="h-7 text-xs"
      >
        <option value="none">No colour scale</option>
        <optgroup label="Low to high">
          {SEQUENTIAL_SCHEMES.map((s) => (
            <option key={s} value={s}>
              {SCHEME_LABEL[s]}
            </option>
          ))}
        </optgroup>
        <optgroup label="Either side of a midpoint">
          {DIVERGING_SCHEMES.map((s) => (
            <option key={s} value={s}>
              {SCHEME_LABEL[s]}
            </option>
          ))}
        </optgroup>
      </Select>
      {scale && (
        <>
          <div aria-hidden data-testid="scale-preview" className="flex h-4">
            {Array.from({ length: SCALE_STEPS }, (_, step) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: steps are positional
                key={step}
                className="flex-1"
                style={cellColors({ kind: "scale", scheme: scale.scheme, step })}
              />
            ))}
          </div>
          <div className="flex gap-1">
            {end("min", "Low end", "Lowest")}
            {isDiverging(scale.scheme) && end("mid", "Midpoint", "0")}
            {end("max", "High end", "Highest")}
          </div>
        </>
      )}
      {problem && (
        <p role="alert" className="text-xs text-bad">
          {problem}
        </p>
      )}
    </div>
  );
}

/** A new rule that applies at once, for a kind of value. */
function newRule(kind: ValueKind, id: string): HighlightRule {
  return kind === "number"
    ? { id, op: "lt", values: [0], tone: "negative", apply: "fill", bold: false, icon: "down" }
    : {
        id,
        op: "is_empty",
        values: [],
        tone: "warning",
        apply: "fill",
        bold: false,
        icon: "warning",
      };
}

export function ConditionalEditor({
  conditional,
  kind,
  format,
  totals,
  scale = true,
  onChange,
}: {
  conditional: Conditional | undefined;
  kind: ValueKind;
  format?: ColumnFormat;
  /** Crosstab measures: whether the author may include totals. */
  totals: boolean;
  /** Whether a colour scale is offered; a KPI's one value has no range. */
  scale?: boolean;
  /** Each call is one undo step. */
  onChange: (next: Conditional) => void;
}) {
  const id = useId();
  const list = useRef<HTMLOListElement>(null);
  // Focus follows a rule through a move, so it can be moved again from the keyboard.
  const [moved, setMoved] = useState<{ id: string; dir: "up" | "down" } | null>(null);
  useEffect(() => {
    if (!moved) return;
    const item = list.current?.querySelector(`[data-rule-editor="${CSS.escape(moved.id)}"]`);
    const button =
      item?.querySelector<HTMLButtonElement>(`[data-move="${moved.dir}"]:not(:disabled)`) ??
      item?.querySelector<HTMLButtonElement>("[data-move]:not(:disabled)");
    button?.focus();
    setMoved(null);
  }, [moved]);
  const current: Conditional = conditional ?? { rules: [] };
  const { rules } = current;
  const setRules = (next: HighlightRule[]) => onChange({ ...current, rules: next });
  return (
    <div className="space-y-2">
      <p className="text-xs text-stone-500">The first rule that matches a cell styles it.</p>
      <ol ref={list} aria-label="Highlight rules" className="space-y-2">
        {rules.map((rule, i) => (
          <RuleEditor
            key={rule.id}
            rule={rule}
            index={i}
            count={rules.length}
            kind={kind}
            format={format}
            onChange={(next) => setRules(rules.map((r) => (r.id === rule.id ? next : r)))}
            onMove={(delta) => {
              const next = [...rules];
              next.splice(i, 1);
              next.splice(i + delta, 0, rule);
              setRules(next);
              setMoved({ id: rule.id, dir: delta < 0 ? "up" : "down" });
            }}
            onRemove={() => setRules(rules.filter((r) => r.id !== rule.id))}
          />
        ))}
      </ol>
      <Button
        size="sm"
        variant="outline"
        disabled={rules.length >= MAX_RULES}
        title={rules.length >= MAX_RULES ? `At most ${MAX_RULES} rules` : undefined}
        onClick={() =>
          setRules([
            ...rules,
            newRule(
              kind,
              nextId(
                "r",
                rules.map((r) => r.id),
              ),
            ),
          ])
        }
      >
        <Plus /> Add rule
      </Button>
      {totals && rules.length > 0 && (
        <label htmlFor={`${id}-totals`} className="flex items-center gap-1.5 text-[13px]">
          <input
            id={`${id}-totals`}
            type="checkbox"
            checked={!!current.includeTotals}
            onChange={(e) => {
              const { includeTotals: _old, ...rest } = current;
              onChange(e.target.checked ? { ...rest, includeTotals: true } : rest);
            }}
          />
          Apply rules to totals
        </label>
      )}
      {scale && (kind === "number" || current.scale) && (
        <ScaleEditor
          scale={current.scale}
          format={format}
          onChange={(scale) => {
            const { scale: _old, ...rest } = current;
            onChange(scale ? { ...rest, scale } : rest);
          }}
        />
      )}
    </div>
  );
}
