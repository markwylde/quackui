import { ATTRIBUTE_KINDS, type AttributeKind, type UserAttribute } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Tags } from "lucide-react";
import { type FormEvent, useState } from "react";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { plural, shortDate } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { ATTRIBUTES_KEY, rowPreviews } from "@/lib/keys";
import {
  Cell,
  type Column,
  DataGrid,
  FilePage,
  FilterInput,
  PreviewActions,
  PreviewEmpty,
  PreviewHeader,
  PreviewRow,
  PreviewSection,
  useSelected,
} from "@/shell/ListPreview";
import { matches } from "@/shell/Palette";

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong");
export const KIND_LABEL: Record<AttributeKind, string> = {
  text: "Text",
  number: "Whole number",
  date: "Date",
  boolean: "True or false",
};
const sourceLabel = (a: UserAttribute) => (a.claim === null ? "Set by admins" : `SSO: ${a.claim}`);

/** File › Attributes (admins): facts about each user that row rules refer to. */
export function AttributesPage() {
  const attributes = useQuery({ queryKey: ATTRIBUTES_KEY, queryFn: api.listAttributes });
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const rows = (attributes.data ?? []).filter((a) => matches(q, `${a.name} ${a.claim ?? ""}`));
  const [selected, select] = useSelected(rows.map((a) => a.id));
  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const current = rows.find((a) => a.id === selected) ?? null;
  const columns: Column<UserAttribute>[] = [
    {
      key: "name",
      label: "Attribute",
      width: "minmax(0,2fr)",
      render: (a) => <Cell strong main={a.name} sub={sourceLabel(a)} />,
    },
    {
      key: "kind",
      label: "Kind",
      width: "minmax(0,1fr)",
      render: (a) => <Cell main={KIND_LABEL[a.kind]} />,
    },
    {
      key: "users",
      label: "Has values",
      width: "minmax(0,1fr)",
      render: (a) => <Cell main={plural(a.userCount, "user")} />,
    },
  ];
  return (
    <FilePage
      title="Attributes"
      sub="Facts about each user, such as their region, that row security rules can refer to. Set them per user in File › Users, or map them to a single sign-on claim."
      actions={<Button onClick={() => setAdding(true)}>New attribute</Button>}
      filters={<FilterInput label="Filter attributes" value={q} onChange={setQ} />}
      preview={
        current ? (
          <AttributePreview key={current.id} attribute={current} />
        ) : (
          <PreviewEmpty>Select an attribute to see where its values come from.</PreviewEmpty>
        )
      }
    >
      {attributes.error && <Alert>{message(attributes.error)}</Alert>}
      <DataGrid
        label="Attributes"
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        rowLabel={(a) => a.name}
        selected={selected}
        onSelect={select}
        loading={attributes.isPending}
        empty={
          q ? (
            "No attributes match this filter."
          ) : (
            <>
              <Tags aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>No attributes yet.</span>
            </>
          )
        }
      />
      {adding && (
        <AttributeDialog
          attribute={null}
          onClose={() => setAdding(false)}
          onDone={(a) => select(a.id)}
        />
      )}
    </FilePage>
  );
}

function AttributePreview({ attribute }: { attribute: UserAttribute }) {
  const qc = useQueryClient();
  const decisions = useDecisions();
  const [editing, setEditing] = useState(false);
  const del = useMutation({
    mutationFn: () => api.deleteAttribute(attribute.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ATTRIBUTES_KEY }),
  });
  const inUse = attribute.models.length > 0;
  const askDelete = () => {
    del.reset();
    void askToDelete(
      decisions.ask,
      `attribute:${attribute.id}`,
      `Delete ${attribute.name}?`,
      `The values of ${plural(attribute.userCount, "user")} are deleted too.`,
      "Delete attribute",
      () => del.mutateAsync(),
    ).catch(() => {});
  };
  return (
    <>
      <PreviewHeader
        title={attribute.name}
        badge={attribute.claim !== null ? { label: "SSO", tone: "blue" } : undefined}
        meta={`${KIND_LABEL[attribute.kind]} · added ${shortDate(attribute.createdAt)}`}
      />
      <PreviewActions>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          Edit
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="text-bad"
          aria-disabled={inUse || undefined}
          title={inUse ? "Row rules use this attribute" : undefined}
          onClick={() => !inUse && askDelete()}
        >
          Delete
        </Button>
      </PreviewActions>
      {del.error && <Alert>{message(del.error)}</Alert>}
      <PreviewSection title="Details">
        <PreviewRow k="Kind" v={KIND_LABEL[attribute.kind]} />
        <PreviewRow
          k="Values"
          v={
            attribute.claim === null
              ? "Set by admins in File › Users"
              : `Set from the ${attribute.claim} claim at each SSO sign-in`
          }
        />
        <PreviewRow k="Has values" v={plural(attribute.userCount, "user")} />
      </PreviewSection>
      <PreviewSection title="Used by row rules of" empty="No model.">
        {inUse ? attribute.models.map((m) => <span key={m.id}>{m.name}</span>) : undefined}
      </PreviewSection>
      {editing && <AttributeDialog attribute={attribute} onClose={() => setEditing(false)} />}
    </>
  );
}

function AttributeDialog({
  attribute,
  onClose,
  onDone,
}: {
  attribute: UserAttribute | null;
  onClose: () => void;
  onDone?: (a: UserAttribute) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(attribute?.name ?? "");
  const [kind, setKind] = useState<AttributeKind>(attribute?.kind ?? "text");
  const [mapped, setMapped] = useState(attribute ? attribute.claim !== null : false);
  const [claimText, setClaimText] = useState(attribute?.claim ?? "");
  const claim = mapped ? claimText : null;
  const remapped = !!attribute && claim !== attribute.claim;
  const save = useMutation({
    mutationFn: () =>
      attribute
        ? api.updateAttribute(attribute.id, {
            name: name.trim(),
            ...(remapped ? { claim } : {}),
          })
        : api.createAttribute({ name: name.trim(), kind, claim }),
    onSuccess: async (a) => {
      await qc.invalidateQueries({ queryKey: ATTRIBUTES_KEY });
      await qc.invalidateQueries({ queryKey: ["users"] });
      await qc.invalidateQueries(rowPreviews);
      onDone?.(a);
      onClose();
    },
  });
  const clears = remapped;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={attribute ? `Edit ${attribute.name}` : "New attribute"}
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {save.error && <Alert>{message(save.error)}</Alert>}
        <Field label="Name" id="attribute-name">
          <Input
            id="attribute-name"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </Field>
        {!attribute && (
          <Field
            label="Kind"
            id="attribute-kind"
            hint="Rules pair it with dimensions of the same kind. It can’t be changed later."
          >
            <Select
              id="attribute-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as AttributeKind)}
            >
              {ATTRIBUTE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Values come from" id="attribute-source">
          <Select
            id="attribute-source"
            value={mapped ? "claim" : "manual"}
            onChange={(e) => setMapped(e.target.value === "claim")}
          >
            <option value="manual">Admins, per user</option>
            <option value="claim">A single sign-on claim</option>
          </Select>
        </Field>
        {mapped && (
          <Field
            label="Claim"
            id="attribute-claim"
            hint="The exact name of a top-level claim. Pick one people can’t change about themselves at the provider."
          >
            <Input
              id="attribute-claim"
              required
              maxLength={300}
              value={claimText}
              onChange={(e) => setClaimText(e.target.value)}
            />
          </Field>
        )}
        {clears && (
          <Alert tone="warning" title="This removes every user’s values">
            {plural(attribute.userCount, "user")} lose their values of {attribute.name} now, and see
            no rows through rules that use it until they have new ones.
          </Alert>
        )}
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || (mapped && !claimText) || save.isPending}>
            {attribute ? (clears ? "Save and remove values" : "Save") : "Create attribute"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
