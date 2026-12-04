import { EMBED_MAX_LIFETIME_S, type EmbedApp } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppWindow } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { embedAddress } from "@/components/embed/embed";
import { shortDate, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { EMBED_APPS_KEY, GROUPS_KEY } from "@/lib/keys";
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

export const DELETE_DETAIL =
  "Every page that embeds its reports stops showing them at once. This can’t be undone.";
export const ROTATE_DETAIL =
  "The current secret stops working at once: embeds fail until the host application signs with the new one.";

/** File › Embedding (admins): applications that show reports inside their own pages. */
export function EmbeddingPage() {
  const apps = useQuery({ queryKey: EMBED_APPS_KEY, queryFn: api.embedApps });
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const rows = (apps.data ?? []).filter((a) =>
    matches(q, `${a.name} ${a.origins.join(" ")} ${a.groups.map((g) => g.name).join(" ")}`),
  );
  const [selected, select] = useSelected(rows.map((a) => a.id));
  useFileListCommands({
    ids: rows.map((a) => a.id),
    selected,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const current = rows.find((a) => a.id === selected) ?? null;

  const columns: Column<EmbedApp>[] = [
    {
      key: "name",
      label: "App",
      width: "minmax(0,1.2fr)",
      render: (a) => <Cell strong main={a.name} />,
    },
    {
      key: "origins",
      label: "Allowed origins",
      width: "minmax(0,1.6fr)",
      render: (a) => <Cell main={a.origins.join(", ")} />,
    },
    {
      key: "groups",
      label: "Groups",
      width: "minmax(0,1fr)",
      render: (a) => <Cell main={a.groups.map((g) => g.name).join(", ") || "None"} />,
    },
    {
      key: "used",
      label: "Last used",
      width: "minmax(0,1fr)",
      render: (a) => <Cell main={a.lastUsedAt ? when(a.lastUsedAt) : "Never"} />,
    },
  ];

  return (
    <FilePage
      title="Embedding"
      sub="Show reports inside other applications, to their own users, with tokens those applications sign."
      actions={<Button onClick={() => setCreating(true)}>New app</Button>}
      filters={<FilterInput label="Filter apps" value={q} onChange={setQ} />}
      preview={
        current ? (
          <AppPreview key={current.id} app={current} />
        ) : (
          <PreviewEmpty>Select an app to see, change or delete it.</PreviewEmpty>
        )
      }
    >
      {apps.error && <Alert>{message(apps.error)}</Alert>}
      <DataGrid
        label="Embedding apps"
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        rowLabel={(a) => a.name}
        selected={selected}
        onSelect={select}
        loading={apps.isPending}
        empty={
          q ? (
            "No apps match this filter."
          ) : (
            <>
              <AppWindow aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>No apps. Create one to embed reports in another application.</span>
            </>
          )
        }
      />
      {creating && <AppDialog onClose={() => setCreating(false)} />}
    </FilePage>
  );
}

function AppPreview({ app: a }: { app: EmbedApp }) {
  const qc = useQueryClient();
  const decisions = useDecisions();
  const [editing, setEditing] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => api.deleteEmbedApp(a.id),
    onSettled: () => qc.invalidateQueries({ queryKey: EMBED_APPS_KEY }),
  });
  const rotate = useMutation({
    mutationFn: () => api.rotateEmbedApp(a.id),
    onSuccess: (r) => setSecret(r.secret),
    onSettled: () => qc.invalidateQueries({ queryKey: EMBED_APPS_KEY }),
  });
  return (
    <>
      <PreviewHeader title={a.name} meta={`Created ${shortDate(a.createdAt)}`} />
      <PreviewActions>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          Edit
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void askToDelete(
              decisions.ask,
              `embed-rotate:${a.id}`,
              `Rotate the secret of ${a.name}?`,
              ROTATE_DETAIL,
              "Rotate secret",
              () => rotate.mutateAsync(),
            ).catch(() => {})
          }
        >
          Rotate secret
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="text-bad"
          onClick={() =>
            void askToDelete(
              decisions.ask,
              `embed-app:${a.id}`,
              `Delete ${a.name}?`,
              DELETE_DETAIL,
              "Delete app",
              () => remove.mutateAsync(),
            ).catch(() => {})
          }
        >
          Delete
        </Button>
      </PreviewActions>
      {(rotate.error ?? remove.error) && <Alert>{message(rotate.error ?? remove.error)}</Alert>}
      <PreviewSection title="Details">
        <PreviewRow k="App id" v={<code className="font-mono text-xs">{a.id}</code>} />
        <PreviewRow k="Allowed origins" v={a.origins.join(", ")} />
        <PreviewRow k="Groups" v={a.groups.map((g) => g.name).join(", ") || "None"} />
        <PreviewRow k="Last used" v={a.lastUsedAt ? when(a.lastUsedAt) : "Never"} />
      </PreviewSection>
      <PreviewSection title="Frame address">
        <p className="text-xs break-all text-fg-3">
          <code className="font-mono">{embedAddress(a.id)}#&lt;token&gt;</code>
        </p>
      </PreviewSection>
      {editing && <AppDialog app={a} onClose={() => setEditing(false)} />}
      {secret !== null && (
        <SecretDialog
          app={a}
          secret={secret}
          rotated
          onClose={() => {
            setSecret(null);
            rotate.reset();
          }}
        />
      )}
    </>
  );
}

const lines = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter(Boolean);

/** Create an app, or change one. A new app's secret is shown once, then forgotten. */
function AppDialog({ app, onClose }: { app?: EmbedApp; onClose: () => void }) {
  const qc = useQueryClient();
  const groups = useQuery({ queryKey: GROUPS_KEY, queryFn: api.listGroups });
  const [name, setName] = useState(app?.name ?? "");
  const [origins, setOrigins] = useState(app?.origins.join("\n") ?? "");
  const [chosen, setChosen] = useState<string[]>(app?.groups.map((g) => g.id) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Held here only, and gone when the dialog closes: a query or mutation would cache it.
  const [made, setMade] = useState<{ app: EmbedApp; secret: string } | null>(null);
  const choices = (groups.data ?? []).filter((g) => !g.builtin);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const body = { name, origins: lines(origins), groupIds: chosen };
    try {
      if (app) {
        await api.updateEmbedApp(app.id, body);
        onClose();
      } else setMade(await api.createEmbedApp(body));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: EMBED_APPS_KEY });
    }
  }

  if (made) return <SecretDialog app={made.app} secret={made.secret} onClose={onClose} />;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={app ? `Edit ${app.name}` : "New embedding app"}
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
        {error && <Alert>{error}</Alert>}
        <Field label="Name" id="embed-name" hint="The application, such as “Customer portal”.">
          <Input
            id="embed-name"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Allowed origins"
          id="embed-origins"
          hint="One per line, such as https://portal.example.com. Only these sites can frame the reports."
        >
          <textarea
            id="embed-origins"
            required
            rows={3}
            value={origins}
            onChange={(e) => setOrigins(e.target.value)}
            className="w-full border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-fg outline-none focus:border-ink"
          />
        </Field>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-xs font-medium text-fg-2">Groups tokens may use</legend>
          <p className="text-xs text-fg-4">
            Viewers see what the group and Everyone can: reports in folders they can view, rows by
            row security with the token’s attribute values, and columns by column security.
          </p>
          {choices.length === 0 && !groups.isPending && (
            <p className="text-xs text-fg-3">Create a group first in File › Groups.</p>
          )}
          {choices.map((g) => (
            <label key={g.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(g.id)}
                onChange={(e) =>
                  setChosen((cur) =>
                    e.target.checked ? [...cur, g.id] : cur.filter((x) => x !== g.id),
                  )
                }
                className="size-3.5 accent-[var(--color-ink)]"
              />
              <span>{g.name}</span>
            </label>
          ))}
        </fieldset>
        <DialogActions>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || chosen.length === 0 || !lines(origins).length}>
            {busy ? "Saving…" : app ? "Save" : "Create app"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** The claims a host signs, as an example for this app. */
export function claimsExample(app: EmbedApp): string {
  return JSON.stringify(
    {
      iss: app.id,
      report: "<report id>",
      group: app.groups[0]?.id ?? "<group id>",
      sub: "<your user's id>",
      iat: "<now, in seconds>",
      exp: `<at most ${EMBED_MAX_LIFETIME_S} seconds after iat>`,
      attributes: { "<attribute name>": ["<value>"] },
    },
    null,
    2,
  );
}

/** The one time a secret is shown. */
function SecretDialog({
  app,
  secret,
  rotated = false,
  onClose,
}: {
  app: EmbedApp;
  secret: string;
  rotated?: boolean;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setNote("Copied.");
    } catch {
      input.current?.select();
      setNote("Press Ctrl+C or ⌘C to copy.");
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Signing secret for ${app.name}`}
      explicitClose
    >
      <div className="flex flex-col gap-3.5">
        <Alert tone="warning">
          {rotated ? "The old secret has stopped working. " : ""}This is the only time the secret is
          shown. Keep it on the host application’s server, never in a browser.
        </Alert>
        <Field label="Secret" id="embed-secret">
          <div className="flex gap-2">
            <Input
              ref={input}
              id="embed-secret"
              readOnly
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-xs"
              value={secret}
              onFocus={(e) => e.target.select()}
            />
            <Button type="button" variant="outline" onClick={() => void copy()}>
              Copy
            </Button>
          </div>
        </Field>
        <p role="status" className="min-h-4 text-xs text-fg-4">
          {note}
        </p>
        <div className="flex flex-col gap-1.5 text-xs text-fg-3">
          <p>
            The host’s server signs these claims as an HS256 JWT with the secret, and frames{" "}
            <code className="font-mono break-all">{embedAddress(app.id)}#&lt;token&gt;</code>:
          </p>
          <pre className="overflow-x-auto border border-line bg-canvas p-2 font-mono text-[11px] text-fg-2">
            {claimsExample(app)}
          </pre>
        </div>
        <DialogActions>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}
