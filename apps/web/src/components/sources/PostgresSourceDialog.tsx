import {
  POSTGRES_SSL_MODES,
  type PostgresConnection,
  type PostgresConnectionDetail,
  type PostgresSslMode,
  type Source,
  sslModeRank,
  type TestPostgresConnectionResponse,
} from "@quackui/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, fieldClass, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { SOURCES_KEY } from "@/lib/keys";
import { cn } from "@/lib/utils";

export const SSL_MODE_LABEL: Record<PostgresSslMode, string> = {
  disable: "Off",
  prefer: "Prefer",
  require: "Require",
  "verify-full": "Verify CA and host",
};

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Schemas typed one per line or apart by commas. */
export function parseSchemas(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

/** The stored password goes only where, and as whom, it was entered for, and never with weaker TLS. */
export function needsPasswordAgain(was: PostgresConnection, now: PostgresConnection): boolean {
  return (
    was.host.toLowerCase() !== now.host.trim().toLowerCase() ||
    was.port !== now.port ||
    was.database !== now.database.trim() ||
    was.username !== now.username.trim() ||
    sslModeRank(now.sslMode) < sslModeRank(was.sslMode)
  );
}

/** One line for a connection: `reader@db.example.com:5432/shop`. */
export function connectionLine(
  c: Pick<PostgresConnection, "host" | "port" | "database" | "username">,
) {
  return `${c.username}@${c.host}:${c.port}/${c.database}`;
}

/**
 * Add or edit a Postgres source: connection details with Test connection and Save. Saving
 * connects first; a stored password is never shown, and is asked for again when the details it
 * was entered for change.
 */
export function PostgresSourceDialog({
  source,
  connection: was,
  onClose,
  onSaved,
}: {
  /** Editing this source; omitted to add one. */
  source?: Source;
  connection?: PostgresConnectionDetail | null;
  onClose: () => void;
  onSaved?: (source: Source, scanWarning?: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(source?.name ?? "");
  const [host, setHost] = useState(was?.host ?? "");
  const [port, setPort] = useState(String(was?.port ?? 5432));
  const [database, setDatabase] = useState(was?.database ?? "");
  const [username, setUsername] = useState(was?.username ?? "");
  const [password, setPassword] = useState("");
  const [sslMode, setSslMode] = useState<PostgresSslMode>(was?.sslMode ?? "prefer");
  const [schemas, setSchemas] = useState(was?.schemas.join("\n") ?? "");
  const [tested, setTested] = useState<TestPostgresConnectionResponse | null>(null);

  const connection: PostgresConnection = {
    host: host.trim(),
    port: Number(port),
    database: database.trim(),
    username: username.trim(),
    sslMode,
    schemas: parseSchemas(schemas),
  };
  const editing = !!source;
  const again = !!was && needsPasswordAgain(was, connection);
  const passwordRequired = !editing || again;

  const test = useMutation({
    mutationFn: () =>
      api.testPostgresConnection({
        connection,
        ...(password ? { password } : {}),
        ...(source ? { sourceId: source.id } : {}),
      }),
    onMutate: () => setTested(null),
    onSuccess: setTested,
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), connection, ...(password ? { password } : {}) };
      return source
        ? api.updatePostgresSource(source.id, body)
        : api.createPostgresSource({ ...body, password });
    },
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: SOURCES_KEY });
      if (source) await qc.invalidateQueries({ queryKey: ["source", source.id] });
      onSaved?.(r.source, r.scanWarning);
      onClose();
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const busy = save.isPending || test.isPending;

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && !busy && onClose()}
      title={source ? `Edit ${source.name}` : "New Postgres source"}
      description="Queries read the database live and read-only. Connect as a role that can only read what reports need. The password is encrypted and can’t be read back."
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5" aria-label="Postgres connection">
        <Field label="Name" id="pg-name" hint="How the source is listed under postgres/.">
          <Input
            id="pg-name"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
          <Field label="Host" id="pg-host">
            <Input
              id="pg-host"
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="db.example.com"
              value={host}
              onChange={(e) => setHost(e.target.value)}
            />
          </Field>
          <Field label="Port" id="pg-port">
            <Input
              id="pg-port"
              type="number"
              required
              min={1}
              max={65535}
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Database" id="pg-database">
            <Input
              id="pg-database"
              required
              autoComplete="off"
              spellCheck={false}
              value={database}
              onChange={(e) => setDatabase(e.target.value)}
            />
          </Field>
          <Field label="TLS" id="pg-ssl" hint="Verify CA and host is safest across a network.">
            <Select
              id="pg-ssl"
              value={sslMode}
              onChange={(e) => setSslMode(e.target.value as PostgresSslMode)}
            >
              {POSTGRES_SSL_MODES.map((m) => (
                <option key={m} value={m}>
                  {SSL_MODE_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Username" id="pg-username">
            <Input
              id="pg-username"
              required
              autoComplete="off"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
          <Field
            label="Password"
            id="pg-password"
            hint={
              !editing
                ? undefined
                : again
                  ? "Enter it again: the host, port, database, username or TLS changed."
                  : "Set. Leave empty to keep it."
            }
          >
            <Input
              id="pg-password"
              type="password"
              autoComplete="new-password"
              required={passwordRequired}
              maxLength={1024}
              placeholder={editing && !again ? "••••••••" : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
        </div>
        <Field
          label="Schemas (optional)"
          id="pg-schemas"
          hint="One per line or apart by commas. Empty reads every schema the role can see."
        >
          <textarea
            id="pg-schemas"
            rows={2}
            spellCheck={false}
            value={schemas}
            onChange={(e) => setSchemas(e.target.value)}
            className={cn(fieldClass, "h-auto resize-y py-1.5 font-mono text-xs")}
          />
        </Field>

        {test.error && <Alert>{message(test.error, "Couldn’t test the connection")}</Alert>}
        {tested &&
          (tested.ok ? (
            <Alert tone="info" title="Connected">
              {`The role can read ${tested.tables} ${tested.tables === 1 ? "table or view" : "tables and views"}.`}
            </Alert>
          ) : (
            <Alert title="Couldn’t connect">{tested.message}</Alert>
          ))}
        {save.error && <Alert>{message(save.error, "Couldn’t save the source")}</Alert>}
        <DialogActions
          start={
            <Button
              type="button"
              variant="outline"
              disabled={busy || (passwordRequired && !password)}
              onClick={() => test.mutate()}
            >
              {test.isPending ? "Testing…" : "Test connection"}
            </Button>
          }
        >
          <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {save.isPending ? "Connecting…" : source ? "Save" : "Add source"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
