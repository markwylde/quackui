import type { CsvDialectSummary, CsvSettings } from "@quackui/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import {
  type CsvForm,
  charLabel,
  DELIMITERS,
  fromForm,
  QUOTES,
  toForm,
  yesNo,
} from "@/lib/csv-settings";
import { SOURCES_KEY } from "@/lib/keys";
import { DocPanel } from "@/shell/DocFrame";

const OTHER = "__other";

/** A one-character setting: Detect, a few common choices, or one typed in. */
function CharField({
  label,
  value,
  detected,
  choices,
  onChange,
}: {
  label: string;
  value: string;
  detected: string | undefined;
  choices: readonly string[];
  onChange: (v: string) => void;
}) {
  const id = useId();
  // "Other…" with nothing typed yet; a typed character outside the choices shows Other by itself.
  const [picking, setPicking] = useState(false);
  const custom = value !== "" && !choices.includes(value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new value ends picking
  useEffect(() => {
    if (!custom) setPicking(false);
  }, [value]);
  const other = picking || custom;
  const selected = other ? OTHER : value;
  return (
    <Field label={label} id={id}>
      <div className="flex gap-1.5">
        <Select
          id={id}
          value={selected}
          onChange={(e) => {
            const v = e.target.value;
            setPicking(v === OTHER);
            if (v !== OTHER) onChange(v);
          }}
        >
          <option value="">
            Detect{detected !== undefined ? ` (found ${charLabel(detected)})` : ""}
          </option>
          {choices.map((c) => (
            <option key={c} value={c}>
              {charLabel(c)}
            </option>
          ))}
          <option value={OTHER}>Other…</option>
        </Select>
        {other && (
          <Input
            aria-label={`${label} character`}
            className="w-14 font-mono"
            maxLength={1}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </div>
    </Field>
  );
}

function ReadOnly({
  settings,
  dialect,
}: {
  settings: CsvSettings;
  dialect: CsvDialectSummary | null;
}) {
  const show = (set: unknown, found: string) =>
    set === undefined ? `Detect (found ${found})` : String(set);
  const rows: [string, string][] = [
    [
      "Delimiter",
      settings.delimiter !== undefined
        ? charLabel(settings.delimiter)
        : `Detect (found ${charLabel(dialect?.delimiter)})`,
    ],
    [
      "Quote",
      settings.quote !== undefined
        ? charLabel(settings.quote)
        : `Detect (found ${charLabel(dialect?.quote)})`,
    ],
    [
      "Escape",
      settings.escape !== undefined
        ? charLabel(settings.escape)
        : `Detect (found ${charLabel(dialect?.escape)})`,
    ],
    [
      "Header row",
      settings.header !== undefined
        ? yesNo(settings.header)
        : `Detect (found ${dialect ? yesNo(dialect.header) : "—"})`,
    ],
    ["Rows to skip", show(settings.skipRows, String(dialect?.skipRows ?? "—"))],
    ["Null text", settings.nullString !== undefined ? `“${settings.nullString}”` : "Empty"],
    ["Decimal separator", settings.decimalSeparator ?? "Default (.)"],
    ["Date format", show(settings.dateFormat, dialect?.dateFormat ?? "none")],
    ["Timestamp format", show(settings.timestampFormat, dialect?.timestampFormat ?? "none")],
    ["Encoding", settings.encoding ?? "Default (utf-8)"],
    ["Every column as text", yesNo(settings.allText ?? false)],
  ];
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 px-3.5 py-3 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-fg-3">{k}</dt>
          <dd className="font-mono text-[13px]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** How a CSV source is read: what was detected, and (for admins) the settings that override it. */
export function CsvSettingsPanel({
  sourceId,
  settings,
  dialect,
  canEdit,
}: {
  sourceId: string;
  settings: CsvSettings;
  dialect: CsvDialectSummary | null;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<CsvForm>(() => toForm(settings));
  const saved = JSON.stringify(settings);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the saved settings change
  useEffect(() => setForm(toForm(settings)), [saved]);
  const save = useMutation({
    mutationFn: () => api.saveCsvSettings(sourceId, fromForm(form)),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["source", sourceId] });
      await qc.invalidateQueries({ queryKey: SOURCES_KEY });
    },
  });
  const set = <K extends keyof CsvForm>(k: K, v: CsvForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const dirty = JSON.stringify(fromForm(form)) !== JSON.stringify(fromForm(toForm(settings)));
  const ids = {
    skip: useId(),
    nul: useId(),
    dec: useId(),
    date: useId(),
    ts: useId(),
    enc: useId(),
    header: useId(),
    text: useId(),
  };

  return (
    <DocPanel
      title="CSV settings"
      action={
        <span className="text-xs text-fg-3">
          {canEdit
            ? "Leave a setting on Detect to let QuackUI work it out"
            : "Only admins change these"}
        </span>
      }
    >
      {!canEdit ? (
        <ReadOnly settings={settings} dialect={dialect} />
      ) : (
        <form
          className="flex flex-col gap-3 px-3.5 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <CharField
              label="Delimiter"
              value={form.delimiter}
              detected={dialect?.delimiter}
              choices={DELIMITERS}
              onChange={(v) => set("delimiter", v)}
            />
            <CharField
              label="Quote"
              value={form.quote}
              detected={dialect?.quote}
              choices={QUOTES}
              onChange={(v) => set("quote", v)}
            />
            <CharField
              label="Escape"
              value={form.escape}
              detected={dialect?.escape}
              choices={QUOTES}
              onChange={(v) => set("escape", v)}
            />
            <Field label="Header row" id={ids.header}>
              <Select
                id={ids.header}
                value={form.header}
                onChange={(e) => set("header", e.target.value as CsvForm["header"])}
              >
                <option value="">Detect{dialect ? ` (found ${yesNo(dialect.header)})` : ""}</option>
                <option value="yes">yes</option>
                <option value="no">no</option>
              </Select>
            </Field>
            <Field label="Rows to skip" id={ids.skip}>
              <Input
                id={ids.skip}
                type="number"
                min={0}
                max={1000}
                placeholder={`Detect${dialect ? ` (found ${dialect.skipRows})` : ""}`}
                value={form.skipRows}
                onChange={(e) => set("skipRows", e.target.value)}
              />
            </Field>
            <Field
              label="Null text"
              id={ids.nul}
              hint="Read as empty (null); blank means empty fields"
            >
              <Input
                id={ids.nul}
                maxLength={32}
                placeholder="e.g. NA"
                value={form.nullString}
                onChange={(e) => set("nullString", e.target.value)}
              />
            </Field>
            <Field label="Decimal separator" id={ids.dec}>
              <Select
                id={ids.dec}
                value={form.decimalSeparator}
                onChange={(e) =>
                  set("decimalSeparator", e.target.value as CsvForm["decimalSeparator"])
                }
              >
                <option value="">Default (.)</option>
                <option value=".">.</option>
                <option value=",">,</option>
              </Select>
            </Field>
            <Field label="Date format" id={ids.date} hint="DuckDB format, e.g. %d/%m/%Y">
              <Input
                id={ids.date}
                maxLength={64}
                className="font-mono"
                placeholder={`Detect${dialect?.dateFormat ? ` (found ${dialect.dateFormat})` : ""}`}
                value={form.dateFormat}
                onChange={(e) => set("dateFormat", e.target.value)}
              />
            </Field>
            <Field label="Timestamp format" id={ids.ts}>
              <Input
                id={ids.ts}
                maxLength={64}
                className="font-mono"
                placeholder={`Detect${dialect?.timestampFormat ? ` (found ${dialect.timestampFormat})` : ""}`}
                value={form.timestampFormat}
                onChange={(e) => set("timestampFormat", e.target.value)}
              />
            </Field>
            <Field label="Encoding" id={ids.enc}>
              <Select
                id={ids.enc}
                value={form.encoding}
                onChange={(e) => set("encoding", e.target.value as CsvForm["encoding"])}
              >
                <option value="">Default (utf-8)</option>
                <option value="utf-8">utf-8</option>
                <option value="utf-16">utf-16</option>
                <option value="latin-1">latin-1</option>
              </Select>
            </Field>
          </div>
          <label htmlFor={ids.text} className="flex items-center gap-2 text-sm">
            <input
              id={ids.text}
              type="checkbox"
              checked={form.allText}
              onChange={(e) => set("allText", e.target.checked)}
            />
            Read every column as text
          </label>
          {save.error && (
            <Alert>{save.error instanceof ApiError ? save.error.message : "Saving failed"}</Alert>
          )}
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
              {save.isPending ? "Saving…" : "Save and re-read"}
            </Button>
            {dirty && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setForm(toForm(settings))}
              >
                Undo changes
              </Button>
            )}
            {save.isSuccess && !dirty && (
              <span className="text-xs text-fg-3">Saved. The file is being read again.</span>
            )}
          </div>
        </form>
      )}
    </DocPanel>
  );
}
