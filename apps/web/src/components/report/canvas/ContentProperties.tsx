import type { Action } from "@quackui/report";
import {
  type ContentBlock,
  type ImageBlock,
  MAX_IMAGE_ALT,
  MAX_TEXT_LENGTH,
  type ReportDefinition,
  type ReportProblem,
  type ReportTab,
  type TextBlock,
} from "@quackui/shared";
import { ArrowDown, ArrowUp, ImageUp, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { BLOCK_TYPE_LABEL } from "../BlockView";
import { ImageUploadDialog } from "../ImageUpload";
import { PositionFields, Section } from "./Properties";

/** A text area that applies what was typed when it loses focus, so it is one undo step. */
function CommitText({
  id,
  value,
  onCommit,
  ...rest
}: {
  id: string;
  value: string;
  onCommit: (v: string) => void;
  maxLength: number;
  rows: number;
  placeholder?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <textarea
      id={id}
      {...rest}
      value={text ?? value}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text !== null && text !== value) onCommit(text);
        setText(null);
      }}
      className="w-full resize-y border border-line bg-surface dark:border-field px-2 py-1.5 font-mono text-xs"
    />
  );
}

function TextFields({ block: b, set }: { block: TextBlock; set: (b: TextBlock) => void }) {
  const id = useId();
  return (
    <Section title="Text">
      <label htmlFor={id} className="block text-xs text-stone-500">
        Markdown
      </label>
      <CommitText
        id={id}
        value={b.markdown}
        maxLength={MAX_TEXT_LENGTH}
        rows={12}
        placeholder={"# Heading\n\nSome **bold** text and a [link](https://example.com)"}
        onCommit={(markdown) => set({ ...b, markdown })}
      />
      <p className="text-xs text-stone-500">
        Headings (#), **bold**, *italic*, `code`, lists and links. Up to{" "}
        {MAX_TEXT_LENGTH.toLocaleString()} characters.
      </p>
    </Section>
  );
}

function ImageFields({
  block: b,
  set,
  reportId,
}: {
  block: ImageBlock;
  set: (b: ImageBlock) => void;
  reportId: string;
}) {
  const id = useId();
  const [uploading, setUploading] = useState(false);
  return (
    <Section title="Image">
      <Button size="sm" variant="outline" onClick={() => setUploading(true)}>
        <ImageUp /> {b.imageId ? "Replace image…" : "Upload image…"}
      </Button>
      <label htmlFor={`${id}-alt`} className="block text-xs text-stone-500">
        Alternative text
      </label>
      <CommitText
        id={`${id}-alt`}
        value={b.alt}
        maxLength={MAX_IMAGE_ALT}
        rows={3}
        placeholder="What the image shows"
        onCommit={(alt) => set({ ...b, alt })}
      />
      <label className="flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={b.decorative}
          onChange={(e) => set({ ...b, decorative: e.target.checked })}
        />
        Decorative: nothing to describe
      </label>
      <label htmlFor={`${id}-fit`} className="block text-xs text-stone-500">
        Fit
      </label>
      <Select
        id={`${id}-fit`}
        value={b.fit}
        onChange={(e) => set({ ...b, fit: e.target.value as ImageBlock["fit"] })}
        className="h-7 text-xs"
      >
        <option value="contain">Contain: show all of it</option>
        <option value="cover">Cover: fill the block</option>
      </Select>
      {uploading && (
        <ImageUploadDialog
          reportId={reportId}
          onClose={() => setUploading(false)}
          onDone={(image) => {
            setUploading(false);
            set({ ...b, imageId: image.id });
          }}
        />
      )}
    </Section>
  );
}

/** A selected text or image block's settings. */
export function ContentProperties({
  block: b,
  def,
  reportId,
  problems,
  dispatch,
  onDuplicate,
  onRemove,
}: {
  block: ContentBlock;
  def: ReportDefinition;
  reportId: string;
  problems: ReportProblem[];
  dispatch: (a: Action) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState<string | null>(null);
  const set = (block: ContentBlock) => dispatch({ type: "block", id: b.id, block });
  const commitTitle = () => {
    if (title !== null) set({ ...b, title: title.trim() || undefined });
    setTitle(null);
  };
  return (
    <div>
      <Section title={BLOCK_TYPE_LABEL[b.type]}>
        <label htmlFor={id} className="block text-xs text-stone-500">
          Title
        </label>
        <Input
          id={id}
          value={title ?? b.title ?? ""}
          placeholder="None"
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => e.key === "Enter" && commitTitle()}
          className="h-7 text-xs"
        />
      </Section>
      {b.type === "text" ? (
        <TextFields block={b} set={set} />
      ) : (
        <ImageFields block={b} set={set} reportId={reportId} />
      )}
      <PositionFields block={b} mode={def.layout.mode} dispatch={dispatch} />
      {problems.length > 0 && (
        <Section title="Problems">
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-red-700">
            {problems.map((p) => (
              <li key={p.code}>{p.message}</li>
            ))}
          </ul>
        </Section>
      )}
      <div className="flex gap-2 px-3 py-3">
        <Button size="sm" variant="outline" onClick={onDuplicate}>
          Duplicate
        </Button>
        <Button size="sm" variant="ghost" className="text-red-700" onClick={onRemove}>
          <Trash2 /> Remove
        </Button>
      </div>
    </div>
  );
}

/** The shown tab's name and section, when no block is selected. */
export function TabProperties({
  tab,
  dimensions,
  rename,
  dispatch,
  problems,
}: {
  tab: ReportTab;
  /** The dimensions a tab can be sectioned by, with what to call them. */
  dimensions: { id: string; label: string }[];
  /** Renames the tab; a message says why it was refused. */
  rename: (name: string) => string | null;
  dispatch: (a: Action) => void;
  problems: ReportProblem[];
}) {
  const id = useId();
  const [name, setName] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const commit = () => {
    if (name === null) return;
    setProblem(name.trim() === tab.name ? null : rename(name));
    setName(null);
  };
  const { section } = tab;
  const known = !section || dimensions.some((d) => d.id === section.field);
  return (
    <Section title="Tab">
      <label htmlFor={`${id}-name`} className="block text-xs text-stone-500">
        Tab name
      </label>
      <Input
        id={`${id}-name`}
        value={name ?? tab.name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        className="h-7 text-xs"
      />
      {problem && (
        <p role="alert" className="text-xs text-red-700">
          {problem}
        </p>
      )}
      <label htmlFor={`${id}-section`} className="block text-xs text-stone-500">
        Section by
      </label>
      <div className="flex gap-1">
        <Select
          id={`${id}-section`}
          value={section?.field ?? ""}
          onChange={(e) =>
            dispatch({
              type: "section",
              tabId: tab.id,
              section: e.target.value
                ? { field: e.target.value, dir: section?.dir ?? "asc" }
                : undefined,
            })
          }
          className="h-7 min-w-0 flex-1 text-xs"
        >
          <option value="">No sections</option>
          {!known && section && <option value={section.field}>{section.field}</option>}
          {dimensions.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </Select>
        {section && (
          <Button
            size="icon"
            variant="outline"
            aria-label={
              section.dir === "asc" ? "Sort sections descending" : "Sort sections ascending"
            }
            title={section.dir === "asc" ? "Ascending" : "Descending"}
            onClick={() =>
              dispatch({
                type: "section",
                tabId: tab.id,
                section: { ...section, dir: section.dir === "asc" ? "desc" : "asc" },
              })
            }
          >
            {section.dir === "asc" ? <ArrowUp /> : <ArrowDown />}
          </Button>
        )}
      </div>
      <p className="text-xs text-stone-500">
        Repeats the whole tab once per value, each with only that value’s data.
      </p>
      {problems.map((p) => (
        <p key={p.code} role="alert" className="text-xs text-red-700">
          {p.message}
        </p>
      ))}
    </Section>
  );
}
