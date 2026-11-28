export type ChartJson = null | boolean | number | string | ChartJson[] | ChartOptionObject;
export type ChartOptionObject = { [key: string]: ChartJson };
export type ChartOptionIssue = { path: string; message: string };

export const chartOptionLimits = {
  chartBytes: 128 * 1024,
  reportBytes: 1024 * 1024,
  depth: 32,
  branches: 8,
  components: 64,
  transforms: 4,
  formatterCharacters: 256,
  formatterTokens: 16,
  pixels: 4096,
  milliseconds: 10_000,
  ticks: 1_000,
  calendarCells: 3_660,
  graphicElements: 2_000,
  marks: 2_000,
} as const;

const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);
const executableKeys = new Set([
  "onclick",
  "onmouseover",
  "onmouseout",
  "ondblclick",
  "onmousedown",
  "onmouseup",
  "onmousemove",
  "onmousewheel",
  "oncontextmenu",
  "onblur",
  "onfocus",
  "onchange",
  "during",
  "optionToContent",
  "contentToOption",
]);
const resourceKeys = new Set(["url", "href", "src", "image", "link", "sublink", "appendTo"]);
const timeKeys = /(?:Duration|Delay)(?:Update)?$|^(?:duration|delay|playInterval)$/;
const boundedPixels =
  /^(?:width|height|itemWidth|itemHeight|symbolSize|fontSize|barWidth|lineHeight|lineWidth|borderWidth|radius|cornerRadius|shadowBlur)$/;

function numericStyleLimit(key: string, path: string): number | undefined {
  if (
    key === "transitionDuration" ||
    (key === "period" && /\.(?:effect|rippleEffect)\.period$/.test(path))
  ) {
    return chartOptionLimits.milliseconds / 1000;
  }
  if (timeKeys.test(key)) return chartOptionLimits.milliseconds;
  return boundedPixels.test(key) ? chartOptionLimits.pixels : undefined;
}
const cssStyleKeys = /(?:Color|Image|Family)$|^(?:color|fontStyle|fontWeight)$/;
const cssDeclaration = /(?:url\s*\(|expression\s*\(|@import\b|[;{}])/i;
const pixelValue = /^([+-]?\d+(?:\.\d+)?)\s*(?:px)?$/i;
const html = /<(?:\/?[a-z]|!--|!doctype|\?)[^>]*>/i;
const resource = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const safeFilename = /^[\p{L}\p{N} _.-]{1,80}$/u;

function optionPath(path: string, key: string): string {
  return /^[a-zA-Z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

export function chartOptionBytes(value: ChartJson): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function isChartOptionObject(value: unknown): value is ChartOptionObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateAuthoredChartOptions(value: unknown): ChartOptionIssue[] {
  const issues: ChartOptionIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (!isChartOptionObject(value))
    return [{ path: "$", message: "Expected a chart option object" }];

  const ancestors = new Set<object>();
  function visit(input: unknown, path: string, depth: number, key: string) {
    if (depth > chartOptionLimits.depth) {
      add(path, `JSON depth exceeds ${chartOptionLimits.depth}`);
      return;
    }
    if (input === null || typeof input === "boolean") return;
    if (typeof input === "number") {
      if (!Number.isFinite(input)) add(path, "Expected a finite number");
      const limit = numericStyleLimit(key, path);
      if (limit !== undefined && (input < 0 || input > limit))
        add(path, `Expected a value between 0 and ${limit}`);
      return;
    }
    if (typeof input === "string") {
      if (html.test(input)) add(path, "Raw HTML is unavailable in chart options");
      if (cssStyleKeys.test(key) && cssDeclaration.test(input)) {
        add(path, "Use a declarative style value without inline CSS");
      }
      if (boundedPixels.test(key)) {
        const value = Number(pixelValue.exec(input.trim())?.[1]);
        if (Number.isFinite(value) && (value < 0 || value > chartOptionLimits.pixels)) {
          add(path, `Expected a value between 0 and ${chartOptionLimits.pixels} CSS pixels`);
        }
      }
      if (
        (resourceKeys.has(key) && input.trim()) ||
        ((key === "symbol" || key === "icon") && resource.test(input.trim()))
      ) {
        add(path, "Use an approved local chart resource");
      }
      if (key === "formatter" || key === "valueFormatter") {
        const tokens = [...input.matchAll(/\{([^{}]*)\}/gu)];
        if (
          [...input].length > chartOptionLimits.formatterCharacters ||
          tokens.length > chartOptionLimits.formatterTokens
        ) {
          add(path, "Formatter exceeds its character or token limit");
        }
        if (
          tokens.some(
            ([, token]) =>
              !/^(?:field|value|series|name)(?::[a-z][a-zA-Z0-9_-]*)?$/.test(token ?? ""),
          )
        ) {
          add(path, "Expected a documented field, value, series or name token");
        }
      }
      if (
        key === "name" &&
        path.endsWith(".saveAsImage.name") &&
        (!safeFilename.test(input) || /^\.+$/.test(input))
      ) {
        add(path, "Expected a safe filename without path separators");
      }
      return;
    }
    if (!input || typeof input !== "object") {
      add(path, "Expected a JSON value");
      return;
    }
    if (ancestors.has(input)) {
      add(path, "Chart options cannot contain a cycle");
      return;
    }
    ancestors.add(input);
    if (Array.isArray(input)) {
      for (const [index, item] of input.entries()) visit(item, `${path}[${index}]`, depth + 1, key);
    } else {
      if (
        Object.getPrototypeOf(input) !== Object.prototype &&
        Object.getPrototypeOf(input) !== null
      ) {
        add(path, "Expected a plain JSON object");
      }
      for (const [name, item] of Object.entries(input)) {
        const childPath = optionPath(path, name);
        if (unsafeKeys.has(name)) {
          add(childPath, "Prototype property is forbidden");
        } else if (executableKeys.has(name) || typeof item === "function") {
          add(childPath, "Use a registered chart callback");
        } else if (
          name === "extraCssText" ||
          (name === "renderMode" && item === "html") ||
          (name === "appendToBody" && item === true)
        ) {
          add(childPath, "Use the chart's text rendering");
        } else if (name === "readOnly" && path.endsWith(".feature.dataView") && item === false) {
          add(childPath, "Chart data views are read-only");
        } else {
          visit(item, childPath, depth + 1, name);
        }
      }
    }
    ancestors.delete(input);
  }
  visit(value, "$", 0, "");
  if (!issues.length && chartOptionBytes(value) > chartOptionLimits.chartBytes) {
    add("$", `Chart options exceed ${chartOptionLimits.chartBytes} UTF-8 bytes`);
  }
  return issues;
}
