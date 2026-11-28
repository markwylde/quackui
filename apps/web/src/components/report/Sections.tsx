import { sectionKey, sectionLabel, type TabSections } from "@quackui/report";
import type { ResultValue, TabSection } from "@quackui/shared";
import { Loader2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** "Region: North". */
export const sectionHeading = (
  section: TabSection,
  value: ResultValue,
  label: (id: string) => string,
) => `${label(section.field)}: ${sectionLabel(value)}`;

/** "Showing the first 100 of 300 sections." when some aren't shown. */
export const omittedSections = (s: TabSections): string | null =>
  s.total > s.values.length
    ? `Showing the first ${s.values.length.toLocaleString()} of ${s.total.toLocaleString()} sections.`
    : null;

/** Sections drawn before any scrolling. */
const EAGER = 2;

export const MISSING_SECTIONS =
  "Some sections may be missing: not all of this tab’s data was returned or kept.";

/** Draws its children once they are near the viewport, and keeps them after that. */
function Lazy({
  height,
  eager,
  children,
}: {
  height: number;
  eager: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(() => eager || typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (shown || !el) return;
    const io = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setShown(true),
      { rootMargin: "800px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [shown]);
  return (
    <div ref={ref} style={shown ? undefined : { minHeight: height }}>
      {shown && children}
    </div>
  );
}

/**
 * A sectioned tab: its layout once per value under a heading, the first ones drawn at once and
 * the rest as they near the viewport.
 */
export function SectionList({
  sections,
  label,
  height,
  loading = false,
  first,
  empty,
  render,
  className,
}: {
  sections: TabSections;
  label: (id: string) => string;
  /** About how tall one section is, held for it until it is drawn. */
  height: number;
  loading?: boolean;
  /** Draws the first section instead of `render` (the editor's canvas). */
  first?: (value: ResultValue | undefined) => ReactNode;
  /** Shown when there are no sections. */
  empty?: ReactNode;
  render: (value: ResultValue, index: number) => ReactNode;
  className?: string;
}) {
  const { section, values, mayBeMissing } = sections;
  const omitted = omittedSections(sections);
  const none = !values.length;
  const heading = (value: ResultValue) => (
    <h2 className="border-b border-line pb-1 text-[15px] font-semibold">
      {sectionHeading(section, value, label)}
    </h2>
  );
  return (
    <div className={cn("flex flex-col gap-5", className)} data-sections={values.length}>
      {mayBeMissing && (
        <p
          role="status"
          className="rounded-md bg-duck-50 px-2 py-1 text-xs text-duck-600"
          data-sections-missing
        >
          {MISSING_SECTIONS}
        </p>
      )}
      {omitted && (
        <p role="status" className="text-xs text-fg-3">
          {omitted}
        </p>
      )}
      {none && loading && (
        <p className="flex items-center justify-center gap-2 py-6 text-sm text-fg-3">
          <Loader2 aria-hidden className="size-4 animate-spin" /> Loading sections…
        </p>
      )}
      {none && !loading && (
        <p role="status" className="py-6 text-center text-sm text-fg-3">
          No data: there are no {label(section.field)} sections to show.
        </p>
      )}
      {none && !first && !loading && empty}
      {first && (
        // In one place whether or not there are sections, so the canvas is never remounted.
        <section
          aria-label={none ? undefined : sectionHeading(section, values[0] ?? null, label)}
          className="flex min-w-0 flex-col gap-2"
        >
          {none ? null : heading(values[0] ?? null)}
          {first(values[0])}
        </section>
      )}
      {(first ? values.slice(1) : values).map((value, i) => (
        <section
          key={sectionKey(value)}
          aria-label={sectionHeading(section, value, label)}
          className="flex min-w-0 flex-col gap-2"
        >
          {heading(value)}
          <Lazy height={height} eager={i < EAGER}>
            {render(value, first ? i + 1 : i)}
          </Lazy>
        </section>
      ))}
    </div>
  );
}
