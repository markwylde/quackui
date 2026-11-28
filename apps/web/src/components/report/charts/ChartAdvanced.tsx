import { chartModelSeriesId } from "@quackui/report";
import type { ChartOptionIndexEntry } from "@quackui/report/chart-option-index";
import {
  CHART_TEMPLATES,
  type ChartBlock,
  type ChartJson,
  type ChartOptionIssue,
  type ChartOptionObject,
  defaultChartConfig,
  isChartOptionObject,
  isLegacyChartType,
  validateAuthoredChartOptions,
} from "@quackui/shared";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

function readObject(text: string): ChartOptionObject {
  const parsed: unknown = JSON.parse(text);
  if (!isChartOptionObject(parsed)) throw new Error("Enter a JSON option object.");
  return parsed;
}

function segments(path: string) {
  const input = path.trim().replace(/^\$\.?/, "");
  if (!/^(?:[\w$]+|\[\d+\])(?:\.[\w$]+|\[\d+\])*$/.test(input)) return [];
  const parts = input.match(/[\w$]+|\[\d+\]/g) ?? [];
  if (parts.some((key) => ["__proto__", "constructor", "prototype"].includes(key))) return [];
  return parts.map((part) => (part.startsWith("[") ? Number(part.slice(1, -1)) : part));
}

function withValue(object: ChartOptionObject, path: string, value: ChartJson): ChartOptionObject {
  const pathParts = segments(path);
  if (
    typeof pathParts[0] !== "string" ||
    pathParts.length > 32 ||
    pathParts.some((part) => typeof part === "number" && part > 63)
  )
    throw new Error("Enter a bounded path such as xAxis[0].axisLabel.fontSize.");

  function merge(pointer: ChartJson | undefined, remaining: (string | number)[]): ChartJson {
    const [key, ...tail] = remaining;
    if (key === undefined) return value;
    if (typeof key === "number") {
      const copy = Array.isArray(pointer) ? [...pointer] : [];
      while (copy.length <= key) copy.push(null);
      copy[key] = merge(copy[key], tail);
      return copy;
    }
    const copy = isChartOptionObject(pointer) ? { ...pointer } : {};
    copy[key] = merge(copy[key], tail);
    return copy;
  }
  return merge(object, pathParts) as ChartOptionObject;
}

const componentPattern =
  /^(?:(?:baseOption|options\[\d+\]|media\[\d+\]\.option)\.)?(series|xAxis|yAxis|angleAxis|radiusAxis|singleAxis|parallelAxis|legend|grid|tooltip|visualMap|geo|polar|calendar|matrix|parallel|radar|dataZoom|dataset|graphic|title|toolbox)(?:\[(\d+)\])?(?=\.)/;

function componentAt(path: string) {
  return path
    .trim()
    .replace(/^\$\.?/, "")
    .match(componentPattern);
}

function valueAt(object: ChartOptionObject, path: string): ChartJson | undefined {
  return segments(path).reduce<ChartJson | undefined>((pointer, key) => {
    if (typeof key === "number") return Array.isArray(pointer) ? pointer[key] : undefined;
    return isChartOptionObject(pointer) ? pointer[key] : undefined;
  }, object);
}

function componentTarget(object: ChartOptionObject, path: string, id: string, create: boolean) {
  const concrete = path.trim().replace(/^\$\.?/, "");
  const match = componentAt(path);
  if (!match) return { object, path: concrete, component: undefined };
  const indexed = match[2] !== undefined;
  const root = indexed ? match[0].replace(/\[\d+\]$/, "") : match[0];
  const value = valueAt(object, root);
  const requestedIndex = indexed ? Number(match[2]) : 0;
  const array = Array.isArray(value);
  const scalar = isChartOptionObject(value) ? value : undefined;
  const entries = array ? value : scalar ? [scalar] : [];
  const matchingId = id
    ? entries.findIndex((entry) => isChartOptionObject(entry) && entry.id === id)
    : -1;
  const index = matchingId >= 0 ? matchingId : requestedIndex;
  const requested = entries[index];
  const differentId =
    id && isChartOptionObject(requested) && requested.id !== undefined && requested.id !== id;
  if (differentId && !create) return { object, path: undefined, component: undefined };
  const targetIndex = differentId ? entries.length : index;
  const normalizedIndex = create ? Math.min(targetIndex, entries.length) : targetIndex;
  if (indexed || array || differentId) {
    const component = `${root}[${normalizedIndex}]`;
    const selected = !create && scalar && normalizedIndex === 0 ? root : component;
    return {
      object: create && scalar ? withValue(object, root, entries) : object,
      path: selected + concrete.slice(match[0].length),
      component: selected,
    };
  }
  return { object, path: concrete, component: root };
}

function removeValue(object: ChartOptionObject, path: string): ChartOptionObject {
  const parts = segments(path);
  if (typeof parts[0] !== "string") throw new Error("Enter an option path.");
  function prune(pointer: ChartJson, remaining: (string | number)[]): boolean {
    const [key, ...tail] = remaining;
    if (key === undefined) return false;
    if (typeof key === "number") {
      const current = Array.isArray(pointer) ? pointer[key] : undefined;
      if (current !== undefined && (!tail.length || prune(current, tail)) && Array.isArray(pointer))
        pointer.splice(key, 1);
      return Array.isArray(pointer) && pointer.length === 0;
    }
    if (!isChartOptionObject(pointer) || !Object.hasOwn(pointer, key)) return false;
    const current = pointer[key];
    if (!tail.length || (current !== undefined && prune(current, tail))) delete pointer[key];
    return Object.keys(pointer).every((key) => key === "id");
  }
  prune(object, parts);
  return object;
}

export default function ChartAdvanced({
  block,
  set,
}: {
  block: ChartBlock;
  set: (block: ChartBlock) => void;
}) {
  const id = useId();
  const config = block.chartConfig ?? defaultChartConfig("legacy");
  const saved = JSON.stringify(config.overrides ?? {}, null, 2);
  const [draft, setDraft] = useState<string>();
  const [view, setView] = useState<"tree" | "json">("tree");
  const [index, setIndex] = useState<readonly ChartOptionIndexEntry[]>();
  const [search, setSearch] = useState("");
  const [path, setPath] = useState("");
  const [value, setValue] = useState("");
  const [componentId, setComponentId] = useState("");
  const [help, setHelp] = useState("");
  const [policy, setPolicy] =
    useState<ReturnType<typeof import("@quackui/report/chart-option-index").chartOptionPolicy>>();
  const [errors, setErrors] = useState<ChartOptionIssue[]>([]);
  const [applying, setApplying] = useState(false);
  const helpRequest = useRef(0);
  const latestBlock = useRef(block);
  useEffect(() => {
    latestBlock.current = block;
  }, [block]);
  useEffect(
    () => () => {
      helpRequest.current++;
    },
    [],
  );
  const source = draft ?? saved;

  useEffect(() => {
    let current = true;
    import("@quackui/report/chart-option-index").then(
      (module) => current && setIndex(module.chartOptionIndex()),
      () => current && setErrors([{ path: "$", message: "Option search could not be loaded." }]),
    );
    return () => {
      current = false;
    };
  }, []);

  const series = CHART_TEMPLATES[block.chart].series;
  const allowed = series === "barLine" ? ["bar", "line"] : [series];
  const searchText = search.toLowerCase().trim();
  const candidates = (index ?? []).filter(
    ({ path }) =>
      path.toLowerCase().includes(searchText) &&
      (!path.startsWith("series[]<") ||
        allowed.some((type) => path.startsWith(`series[]<${type}>`))),
  );
  const groups = new Map<string, ChartOptionIndexEntry[]>();
  for (const candidate of candidates.slice(0, 100)) {
    const root = candidate.path.split(/[.[]/, 1)[0] ?? candidate.path;
    const list = groups.get(root) ?? [];
    list.push(candidate);
    groups.set(root, list);
  }

  const componentRoot = componentAt(path);
  const defaultId = (concrete: string) => {
    const component = componentAt(concrete)?.[1];
    const horizontal =
      block.chart === "bar" || block.chart === "stackedBar" || block.chart === "rangeBar";
    const point = ["scatter", "effectScatter", "bubble"].includes(block.chart);
    if (component === "xAxis")
      return point ? "x-value-axis" : horizontal ? "value-axis" : "category-axis";
    if (component === "yAxis") {
      if (point) return "y-value-axis";
      if (block.chart === "heatmap") return "category-y-axis";
      if (block.chart === "mixed" && componentAt(concrete)?.[2] === "1")
        return "value-axis-secondary";
      return horizontal ? "category-axis" : "value-axis";
    }
    if (component === "series") {
      const identity = isLegacyChartType(block.chart)
        ? block.measures[0]
        : block.bindings?.values?.[0]?.id;
      return chartModelSeriesId(identity ?? "main");
    }
    if (component === "grid") return "plot";
    if (component === "visualMap") return "intensity";
    return component ?? "";
  };

  const pick = async (option: ChartOptionIndexEntry) => {
    const request = ++helpRequest.current;
    setHelp("");
    setPolicy(undefined);
    const concrete = option.path.replace(/<[^>]+>/g, "").replaceAll("[]", "[0]");
    setPath(concrete);
    setComponentId(defaultId(concrete));
    document.getElementById(`${id}-value`)?.focus();
    try {
      const parsed = readObject(source);
      const target = componentTarget(parsed, concrete, "", false);
      const entry = target.component ? valueAt(parsed, target.component) : undefined;
      if (isChartOptionObject(entry) && typeof entry.id === "string") setComponentId(entry.id);
      const current = target.path ? valueAt(parsed, target.path) : undefined;
      setValue(current === undefined ? "" : JSON.stringify(current));
    } catch {
      setValue("");
    }
    try {
      const api = await import("@quackui/report/chart-option-index");
      if (request === helpRequest.current) setPolicy(api.chartOptionPolicy(option.path));
      const description = await api.chartOptionHelp(option.path);
      if (description)
        setHelp(
          description
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        );
    } catch {
      if (request === helpRequest.current) setHelp("");
    }
  };

  const apply = async () => {
    setApplying(true);
    try {
      const parsed = readObject(source);
      const next = {
        ...block,
        chartConfig: { ...config, overrides: Object.keys(parsed).length ? parsed : undefined },
      };
      const issues = validateAuthoredChartOptions(parsed);
      if (!issues.length) {
        const api = await import("@quackui/report/chart-option-write");
        issues.push(...api.validateChartOptionsForWrite(next, (field) => field));
      }
      if (issues.length) {
        setErrors(issues);
        return;
      }
      if (latestBlock.current !== block) {
        setErrors([
          {
            path: "$",
            message: "The chart changed while validating. Review the draft and apply again.",
          },
        ]);
        return;
      }
      set(next);
      setDraft(undefined);
      setErrors([]);
    } catch (error) {
      setErrors([
        { path: "$", message: error instanceof Error ? error.message : "Enter valid JSON." },
      ]);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-2 text-xs">
      <nav className="flex gap-1" aria-label="Chart options view">
        <Button
          type="button"
          size="sm"
          variant={view === "tree" ? "primary" : "outline"}
          aria-pressed={view === "tree"}
          onClick={() => setView("tree")}
        >
          Tree
        </Button>
        <Button
          type="button"
          size="sm"
          variant={view === "json" ? "primary" : "outline"}
          aria-pressed={view === "json"}
          onClick={() => setView("json")}
        >
          JSON
        </Button>
      </nav>
      {view === "json" ? (
        <>
          <label htmlFor={`${id}-json`} className="block">
            Option overrides
          </label>
          <textarea
            id={`${id}-json`}
            rows={12}
            spellCheck={false}
            className="w-full border border-field bg-surface p-2 font-mono"
            value={source}
            onChange={(event) => setDraft(event.target.value)}
          />
        </>
      ) : (
        <>
          <Input
            aria-label="Search chart options"
            placeholder="Search options"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="max-h-44 overflow-auto border border-line">
            {!index && <p className="p-2">Loading options…</p>}
            {index && !candidates.length && <p className="p-2">No matching options</p>}
            {[...groups].map(([name, options]) => (
              <details key={name} open={!!searchText} className="border-b border-line-soft">
                <summary className="cursor-pointer px-2 py-1">{name}</summary>
                <ul>
                  {options.map((option) => (
                    <li key={option.path}>
                      <button
                        type="button"
                        className="w-full break-words px-2 py-1 text-left hover:bg-hover focus:bg-hover"
                        onClick={() => void pick(option)}
                      >
                        {option.path}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </div>
          {candidates.length > 100 && (
            <p className="text-fg-3">Refine the search to see more matches.</p>
          )}
          <label htmlFor={`${id}-path`} className="block">
            Option path
          </label>
          <Input
            id={`${id}-path`}
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
              helpRequest.current++;
              setPolicy(undefined);
              setHelp("");
            }}
          />
          {componentRoot && (
            <>
              <label htmlFor={`${id}-component`}>Component ID</label>
              <Input
                id={`${id}-component`}
                value={componentId}
                onChange={(event) => setComponentId(event.target.value)}
              />
            </>
          )}
          <label htmlFor={`${id}-value`} className="block">
            Value (JSON)
          </label>
          <Input
            id={`${id}-value`}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          {policy && (
            <p
              className="text-fg-3"
              data-option-availability={policy.availability}
              data-option-reason={"reason" in policy ? policy.reason : undefined}
            >
              {policy.availability === "managed"
                ? `Set this under ${policy.control}.`
                : policy.availability === "unavailable"
                  ? (policy.alternative ?? policy.reason)
                  : policy.availability === "reference"
                    ? (policy.condition ?? "Use an approved application reference.")
                    : (policy.workLimit ?? "Editable option")}
            </p>
          )}
          {help && <p className="max-h-24 overflow-auto text-fg-3">{help}</p>}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={
              !path ||
              value === "" ||
              policy?.availability === "unavailable" ||
              policy?.availability === "managed"
            }
            onClick={() => {
              try {
                const target = componentTarget(readObject(source), path, componentId.trim(), true);
                let updated = withValue(target.object, target.path ?? path, JSON.parse(value));
                if (target.component && componentId.trim()) {
                  updated = withValue(updated, `${target.component}.id`, componentId.trim());
                }
                setDraft(JSON.stringify(updated, null, 2));
                setErrors([]);
              } catch (error) {
                setErrors([
                  {
                    path: "$",
                    message: error instanceof Error ? error.message : "Enter a JSON value.",
                  },
                ]);
              }
            }}
          >
            Set draft value
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!path}
            onClick={() => {
              try {
                const target = componentTarget(readObject(source), path, componentId.trim(), false);
                if (!target.path) return;
                setDraft(JSON.stringify(removeValue(target.object, target.path), null, 2));
                setValue("");
                setErrors([]);
              } catch (error) {
                setErrors([
                  {
                    path: "$",
                    message: error instanceof Error ? error.message : "Enter an option path.",
                  },
                ]);
              }
            }}
          >
            Clear draft value
          </Button>
        </>
      )}
      {errors.length > 0 && (
        <ul className="space-y-1 text-red-700" role="alert">
          {errors.map(({ path, message }) => (
            <li key={`${path}/${message}`}>
              {path} — {message}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-1">
        <Button
          type="button"
          size="sm"
          disabled={applying || draft === undefined}
          onClick={() => void apply()}
        >
          Apply
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={draft === undefined}
          onClick={() => {
            setDraft(undefined);
            setErrors([]);
          }}
        >
          Discard draft
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!config.overrides}
          onClick={() => {
            set({ ...block, chartConfig: { ...config, overrides: undefined } });
            setDraft(undefined);
            setErrors([]);
          }}
        >
          Reset options
        </Button>
      </div>
    </div>
  );
}
