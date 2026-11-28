// Run in Docker: scripts/bun.sh scripts/inspect-echarts-options.ts <pinned option.json>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import ts from "typescript";
import corrections from "../openspec/changes/add-echarts-report-charts/inventory-corrections.json";

interface SchemaNode {
  type?: string | string[];
  description?: string;
  uiControl?: { type?: string; options?: string };
  default?: unknown;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode | SchemaNode[];
  anyOf?: SchemaNode[];
}

const filename = process.argv[2];
assert(filename, "Pass the pinned upstream option.json path");
const source = await Bun.file(filename).text();
const checksum = createHash("sha256").update(source).digest("hex");
assert.equal(checksum, corrections.schemaSha256);
const started = performance.now();
const { option } = JSON.parse(source) as { option: SchemaNode };
const parseMs = performance.now() - started;

const typesPath = "apps/web/node_modules/echarts/types/dist/echarts.d.ts";
const program = ts.createProgram([typesPath], { skipLibCheck: true, strict: true });
const checker = program.getTypeChecker();
const declarations = program.getSourceFile(typesPath)?.statements;
assert(declarations);

function namedType(name: string): ts.Type {
  const declaration = declarations?.find(
    (node): node is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(node) && node.name.text === name,
  );
  assert(declaration, name);
  return checker.getTypeAtLocation(declaration);
}

const types = namedType("EChartsOption");
const aliasTypes = new Map(
  Object.entries(corrections.typeAliases).map(([path, name]) => [path, namedType(name)]),
);
const typeRules = corrections.pathTypeRules.map(({ pattern, type }) => ({
  pattern: new RegExp(pattern),
  type: namedType(type),
}));
const shapeRules = corrections.documentedShapeRules.map((rule) => ({
  ...rule,
  pattern: new RegExp(rule.pattern),
}));
const supplementalShapes = new Map<string, Record<string, string>>();
const exceptedPaths = new Set(corrections.exceptions.map(({ path }) => path));
const installed = await Bun.file("apps/web/node_modules/echarts/package.json").json();
assert.equal(installed.version, corrections.runtimeVersion);

const charts = await import("../apps/web/node_modules/echarts/charts.js");
const components = await import("../apps/web/node_modules/echarts/components.js");
const chartExports = Object.keys(charts)
  .filter((name) => name.endsWith("Chart"))
  .map((name) => name.slice(0, 1).toLowerCase() + name.slice(1, -"Chart".length));
const componentExports = Object.keys(components).filter((name) => name.endsWith("Component"));
const inventoryComponents = Object.fromEntries(
  componentExports.flatMap((name) => {
    const derived = name[0].toLowerCase() + name.slice(1, -"Component".length);
    return option.properties?.[derived] ? [[derived, name]] : [];
  }),
);
const coordinateComponents = {
  xAxis: "GridComponent",
  yAxis: "GridComponent",
  angleAxis: "PolarComponent",
  radiusAxis: "PolarComponent",
  parallelAxis: "ParallelComponent",
};
for (const [path, name] of Object.entries(coordinateComponents)) {
  assert(option.properties?.[path]);
  assert(componentExports.includes(name));
}

function members(type: ts.Type): ts.Type[] {
  return type.isUnion() ? type.types.flatMap(members) : [type];
}

function property(types: ts.Type[], name: string): ts.Type[] {
  return types.flatMap((type) => {
    if (/^<[^>]+>$/.test(name)) {
      const indexed = checker.getIndexTypeOfType(type, ts.IndexKind.String);
      return indexed ? members(indexed) : [];
    }
    const symbol = type.getProperty(name);
    const site = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    return symbol && site ? members(checker.getTypeOfSymbolAtLocation(symbol, site)) : [];
  });
}

function arrayItems(types: ts.Type[]): ts.Type[] {
  return types.flatMap((type) => {
    const item = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    return item && !checker.isTupleType(type) ? members(item) : [];
  });
}

function variant(node: SchemaNode): string {
  return String(node.properties?.type?.default).replace(/^['"]|['"]$/g, "");
}

const inventory: [string, string][] = [];
const help: string[] = [];
const constraintRows: [number, string, string, 0 | 1, string][] = [];

function primitiveName(type: ts.Type): string | undefined {
  if (type.flags & ts.TypeFlags.NumberLike) return "number";
  if (type.flags & ts.TypeFlags.StringLike) return "string";
  if (type.flags & ts.TypeFlags.BooleanLike) return "boolean";
  if (type.flags & ts.TypeFlags.Null) return "null";
  return undefined;
}

function recordConstraints(node: SchemaNode, row: number, types: ts.Type[], path: string) {
  const enumOptions =
    node.uiControl?.type === "enum" && typeof node.uiControl.options === "string"
      ? node.uiControl.options
          .split(",")
          .map((option) => option.trim().replace(/^['"]|['"]$/g, ""))
          .filter(Boolean)
      : [];
  const wantsArray = [node.type].flat().includes("Array");
  const items = wantsArray
    ? arrayItems(types.filter((type) => type.flags & ts.TypeFlags.Object)).filter(
        (type) => !(type.flags & ts.TypeFlags.Undefined),
      )
    : [];
  const scalarKinds = items.map(primitiveName);
  const fallback = shapeRules.find((rule) => rule.kind === "Array" && rule.pattern.test(path));
  const arrayKinds =
    scalarKinds.length && scalarKinds.every(Boolean)
      ? [...new Set(scalarKinds)].join("|")
      : wantsArray && fallback?.shape === "array<number>"
        ? "number"
        : "";
  const nullable = node.default === null || types.some((type) => type.flags & ts.TypeFlags.Null);
  const declaredKinds = new Set([node.type].flat());
  const additionalKinds = [...new Set(types.map(primitiveName))]
    .filter((kind): kind is string => !!kind && kind !== "null" && !declaredKinds.has(kind))
    .join("|");
  if (enumOptions.length || arrayKinds || nullable || additionalKinds) {
    constraintRows.push([
      row,
      enumOptions.join("\t"),
      arrayKinds,
      nullable ? 1 : 0,
      additionalKinds,
    ]);
  }
}
const missingTypes = new Set<string>();
const opaqueTypes = new Set<string>();
const typeOnly = new Set<string>();
const metadataOnly = new Set<string>();
const manuallyDescribed = new Set<string>();
const candidateDescriptors = new Map<string, string[]>();
const unresolvedDescriptorShape = new Set<string>();
const knownDocumentedTypes = new Set([
  "Array",
  "Object",
  "Color",
  "Function",
  "string",
  "number",
  "boolean",
]);
const declarativeTypeOnly = new Set<string>();
const inheritedOptionCandidates = new Set<string>();
const unresolvedVariants = new Set<string>();
const variantGroups = new Map<string, string[]>();

function walk(node: SchemaNode, path: string, declaredTypes: ts.Type[]) {
  const typeCandidates = [
    ...declaredTypes,
    ...typeRules.filter(({ pattern }) => pattern.test(path)).map(({ type }) => type),
  ];
  const objectTypes = typeCandidates.filter(
    (type) => !checker.isArrayType(type) && !checker.isTupleType(type),
  );
  recordConstraints(node, inventory.length, typeCandidates, path);
  inventory.push([path, [node.type].flat().join("|")]);
  help.push(
    (node.description ?? "")
      .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (/^series\[\]<custom>\.renderItem\.(?:arguments|return(?:_\w+)?)(?:[.[]|$)/.test(path)) {
    metadataOnly.add(path);
  } else if (!typeCandidates.length && path.endsWith(".richInheritPlainLabel")) {
    assert.deepEqual(node.type, ["boolean"]);
    manuallyDescribed.add(path);
  } else if (
    !typeCandidates.length &&
    ![...exceptedPaths].some((exception) => path === exception || path.startsWith(`${exception}.`))
  ) {
    missingTypes.add(path);
    const documented = node.type ? [node.type].flat() : [];
    if (documented.length && documented.every((kind) => knownDocumentedTypes.has(kind))) {
      candidateDescriptors.set(path, documented);
      // A container kind without item/property metadata needs a supplemental shape.
      for (const kind of documented) {
        const needsShape =
          (kind === "Array" && !node.items) ||
          (kind === "Object" && !Object.keys(node.properties ?? {}).length);
        if (!needsShape) continue;
        const rule = shapeRules.find((rule) => rule.kind === kind && rule.pattern.test(path));
        if (rule) {
          const shapes = supplementalShapes.get(path) ?? {};
          shapes[kind] = rule.shape;
          supplementalShapes.set(path, shapes);
        } else {
          unresolvedDescriptorShape.add(path);
        }
      }
    } else {
      unresolvedDescriptorShape.add(path);
    }
  }
  if (typeCandidates.some((type) => type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) {
    opaqueTypes.add(path);
  }
  if (node.properties && !node.items) {
    for (const type of objectTypes) {
      if (!(type.flags & ts.TypeFlags.Object)) continue;
      for (const member of type.getProperties()) {
        const name = member.getName();
        if (Object.hasOwn(node.properties, name)) continue;
        const fullPath = path ? `${path}.${name}` : name;
        typeOnly.add(fullPath);
        if (
          member.declarations?.some(
            (entry) =>
              ts.isInterfaceDeclaration(entry.parent) &&
              ["ComponentOption", "LabelOption"].includes(entry.parent.name.text),
          )
        ) {
          inheritedOptionCandidates.add(fullPath);
        }
        if (name === "colorLayer" || name === "baseOption") declarativeTypeOnly.add(fullPath);
      }
    }
  }
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    const tupleIndex = /^\d+$/.test(key);
    const candidates = property(tupleIndex ? typeCandidates : objectTypes, key);
    const childPath = tupleIndex ? `${path}[${key}]` : path ? `${path}.${key}` : key;
    walk(child, childPath, [...new Set([...candidates, ...arrayItems(candidates)])]);
  }
  if (Array.isArray(node.items)) {
    for (const [index, item] of node.items.entries()) {
      walk(item, `${path}[${index}]`, property(typeCandidates, String(index)));
    }
  } else if (node.items) {
    const items = arrayItems(typeCandidates);
    walk(node.items, `${path}[]`, items.length ? items : objectTypes);
  }
  if (node.anyOf) {
    variantGroups.set(path, node.anyOf.map(variant));
    for (const child of node.anyOf) {
      const name = variant(child);
      const options = objectTypes.filter((type) =>
        property([type], "type").some((kind) => kind.isStringLiteral() && kind.value === name),
      );
      const variantPath = `${path}<${name}>`;
      const fallback = aliasTypes.get(variantPath);
      if (!options.length && !fallback && !exceptedPaths.has(variantPath)) {
        unresolvedVariants.add(variantPath);
      }
      walk(child, variantPath, fallback ? [...options, fallback] : options);
    }
  }
}

walk(option, "", [types]);
assert.deepEqual([...opaqueTypes].sort(), Object.keys(corrections.opaquePathDescriptors).sort());
assert.deepEqual([...unresolvedDescriptorShape], []);
assert.deepEqual([...unresolvedVariants], []);
const series = variantGroups.get("series[]");
assert(series);
assert.deepEqual([...series].sort(), chartExports.sort());
const typedSeries = property([types], "series").flatMap((type) => [
  ...property([type], "type"),
  ...property(arrayItems([type]), "type"),
]);
assert.deepEqual(
  [
    ...new Set(typedSeries.filter((type) => type.isStringLiteral()).map((type) => type.value)),
  ].sort(),
  [...series].sort(),
);

// In the prototype, intern strings and store each path relative to its preceding row.
const vocabulary: string[] = [];
const indexes = new Map<string, number>();
function intern(value: string): number {
  const existing = indexes.get(value);
  if (existing !== undefined) return existing;
  const index = vocabulary.length;
  indexes.set(value, index);
  vocabulary.push(value);
  return index;
}

let previous = "";
const rows = inventory.map(([path, kind]) => {
  let prefixLength = 0;
  while (prefixLength < previous.length && path[prefixLength] === previous[prefixLength]) {
    prefixLength++;
  }
  previous = path;
  return [prefixLength, intern(path.slice(prefixLength)), intern(kind)];
});
const manifest = JSON.stringify({ vocabulary, rows });
const loadSamples = [];
let entries = new Map<string, string>();
for (let run = 0; run < 100; run++) {
  const start = performance.now();
  const decoded: { vocabulary: string[]; rows: [number, number, number][] } = JSON.parse(manifest);
  let path = "";
  entries = new Map<string, string>();
  for (const [prefixLength, suffix, kind] of decoded.rows) {
    path = path.slice(0, prefixLength) + decoded.vocabulary[suffix];
    entries.set(path, decoded.vocabulary[kind]);
  }
  assert.equal(entries.size, inventory.length);
  assert(entries.has("series[]<bar>.emphasis.itemStyle.color"));
  loadSamples.push(performance.now() - start);
}
loadSamples.sort((left, right) => left - right);

function validatesPathShape(path: string, value: unknown): boolean {
  const kind = entries.get(path);
  if (!kind) return false;
  if (Array.isArray(value)) {
    return value.every((item) => validatesPathShape(`${path}[]`, item));
  }
  if (value && typeof value === "object") {
    return Object.entries(value).every(([key, item]) => validatesPathShape(`${path}.${key}`, item));
  }
  return kind.split("|").includes(typeof value);
}

const sample = {
  type: "bar",
  data: Array.from({ length: 2_000 }, (_, value) => ({
    name: `Category label for benchmark point ${value}`,
    value,
  })),
};
assert(validatesPathShape("series[]<bar>", sample));
assert(!validatesPathShape("series[]<bar>", { ...sample, unknown: 8 }));
const validationSamples = Array.from({ length: 100 }, () => {
  const start = performance.now();
  assert(validatesPathShape("series[]<bar>", sample));
  return performance.now() - start;
}).sort((left, right) => left - right);

const report = {
  checksum,
  upstreamBytes: Buffer.byteLength(source),
  upstreamParseMs: parseMs,
  groups: Object.keys(option.properties ?? {}).length,
  entries: inventory.length,
  pathSha256: createHash("sha256")
    .update(JSON.stringify(inventory.map(([path]) => path)))
    .digest("hex"),
  variants: Object.fromEntries(variantGroups),
  chartExports,
  componentExports,
  inventoryComponents: { ...inventoryComponents, ...coordinateComponents },
  metadataOnlyPaths: metadataOnly.size,
  documentedCandidateDescriptors: candidateDescriptors.size,
  supplementalShapePaths: supplementalShapes.size,
  unresolvedDescriptorShapes: unresolvedDescriptorShape.size,
  manuallyDescribedPaths: manuallyDescribed.size,
  inheritedTypeOnlyCandidates: inheritedOptionCandidates.size,
  confirmedTypeOnlyPaths: [...declarativeTypeOnly],
  missingTypePaths: missingTypes.size,
  firstMissingPaths: [...missingTypes].filter(
    (path) =>
      ![...path.matchAll(/\.|\[|</g)].some((prefix) =>
        missingTypes.has(path.slice(0, prefix.index)),
      ),
  ).length,
  opaqueTypePaths: opaqueTypes.size,
  typeOnlyPaths: typeOnly.size,
  rootTypeOnly: [...typeOnly].filter((path) => !path.includes(".") && !path.includes("[")),
  unresolvedVariants: [...unresolvedVariants],
  manifestBytes: Buffer.byteLength(manifest),
  gzippedManifestBytes: gzipSync(manifest).length,
  manifestLoadMedianMs: loadSamples[50],
  manifestLoadP95Ms: loadSamples[95],
  sampleBytes: Buffer.byteLength(JSON.stringify(sample)),
  pathShapeValidationMedianMs: validationSamples[50],
  pathShapeValidationP95Ms: validationSamples[95],
};
console.log(JSON.stringify(report, null, 2));

if (process.argv[3]) {
  await Bun.write(
    process.argv[3],
    JSON.stringify(
      {
        ...report,
        missingTypes: [...missingTypes],
        metadataOnly: [...metadataOnly],
        candidateDescriptors: Object.fromEntries(candidateDescriptors),
        unresolvedDescriptorShape: [...unresolvedDescriptorShape],
        supplementalShapes: Object.fromEntries(supplementalShapes),
        manuallyDescribed: [...manuallyDescribed],
        inheritedOptionCandidates: [...inheritedOptionCandidates],
        opaqueTypes: [...opaqueTypes],
        typeOnly: [...typeOnly],
      },
      null,
      2,
    ),
  );
}

const outputDirectory = process.argv[4];
if (outputDirectory) {
  const generated =
    "// biome-ignore-all format: Regenerate with scripts/inspect-echarts-options.ts.\n";
  const packedConstraints = constraintRows.map(
    ([row, enumOptions, itemKinds, nullable, additionalKinds]) => [
      row,
      intern(enumOptions),
      intern(itemKinds),
      nullable,
      intern(additionalKinds),
    ],
  );
  const descriptions = [...new Set(help)];
  const descriptionIds = new Map(descriptions.map((entry, index) => [entry, index]));
  await Bun.write(
    `${outputDirectory}/chart-option-index.generated.ts`,
    `${generated}export const vocabulary: string[] = ${JSON.stringify(vocabulary)};\nexport const rows: [number, number, number][] = ${JSON.stringify(rows)};\nexport const constraints: [number, number, number, 0 | 1, number][] = ${JSON.stringify(packedConstraints)};\n`,
  );
  await Bun.write(
    `${outputDirectory}/chart-option-help.generated.ts`,
    `${generated}export const descriptions: string[] = ${JSON.stringify(descriptions)};\n`,
  );
  await Bun.write(
    `${outputDirectory}/chart-option-help-rows.generated.ts`,
    `${generated}export const descriptionRows: number[] = ${JSON.stringify(help.map((entry) => descriptionIds.get(entry)))};\n`,
  );
}
