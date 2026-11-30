import {
  type Destination,
  type DestinationRequest,
  type DestinationType,
  SMTP_TLS_STRENGTH,
  type SmtpTls,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { type FormEvent, useState } from "react";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { TYPE_LABEL } from "@/components/delivery/delivery";
import { plural, shortDate } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { DESTINATIONS_KEY, destinationsChanged } from "@/lib/keys";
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

const TLS_LABEL: Record<SmtpTls, string> = {
  implicit: "TLS from the start (usually port 465)",
  starttls: "STARTTLS, required (usually port 587)",
  none: "None (no username or password)",
};
const SECRET_LABEL: Record<string, string> = {
  password: "Password",
  token: "Bot token",
  address: "Address",
  signingSecret: "Signing secret",
};

/** Where it sends, without anything secret. */
const where = (d: Destination) =>
  d.email ? `${d.email.host}:${d.email.port}` : (d.host ?? "The bot’s workspace");

/** File › Destinations (admins): where schedules and people can send reports. */
export function DestinationsPage() {
  const query = useQuery({ queryKey: DESTINATIONS_KEY, queryFn: api.listDestinations });
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const rows = (query.data?.destinations ?? []).filter((d) =>
    matches(q, `${d.name} ${TYPE_LABEL[d.type]}`),
  );
  const [selected, select] = useSelected(rows.map((d) => d.id));
  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const current = rows.find((d) => d.id === selected) ?? null;
  const missing = query.data?.missingSettings ?? [];
  const noKey = missing.includes("QUACKUI_SECRET_KEY");

  const columns: Column<Destination>[] = [
    {
      key: "name",
      label: "Destination",
      width: "minmax(0,2fr)",
      render: (d) => <Cell strong main={d.name} sub={where(d)} />,
    },
    {
      key: "type",
      label: "Type",
      width: "minmax(0,1fr)",
      render: (d) => <Cell main={TYPE_LABEL[d.type]} />,
    },
    {
      key: "used",
      label: "Used by",
      width: "minmax(0,1fr)",
      render: (d) => <Cell main={plural(d.scheduleCount ?? 0, "schedule")} />,
    },
    {
      key: "state",
      label: "State",
      width: "minmax(0,1fr)",
      render: (d) => (
        <span>
          <Badge tone={d.enabled ? "green" : "neutral"}>{d.enabled ? "Enabled" : "Disabled"}</Badge>
        </span>
      ),
    },
  ];

  return (
    <FilePage
      title="Destinations"
      sub="Mail servers, Slack workspaces and webhooks that reports can be sent to. Editors choose from them by name."
      actions={
        <Button onClick={() => setAdding(true)} disabled={noKey}>
          New destination
        </Button>
      }
      filters={<FilterInput label="Filter destinations" value={q} onChange={setQ} />}
      preview={
        current ? (
          <DestinationPreview key={current.id} destination={current} />
        ) : (
          <PreviewEmpty>Select a destination to see, test or change it.</PreviewEmpty>
        )
      }
    >
      {query.error && <Alert>{message(query.error)}</Alert>}
      {missing.length > 0 && (
        <Alert tone="warning" title="Delivery isn’t set up">
          Set {missing.join(" and ")} for this installation, then restart it.{" "}
          {noKey && "Destinations can’t be saved or used without the key."}
        </Alert>
      )}
      <DataGrid
        label="Destinations"
        columns={columns}
        rows={rows}
        rowKey={(d) => d.id}
        rowLabel={(d) => d.name}
        selected={selected}
        onSelect={select}
        loading={query.isPending}
        empty={
          q ? (
            "No destinations match this filter."
          ) : (
            <>
              <Send aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>No destinations yet. Add one to send reports by email, Slack or webhook.</span>
            </>
          )
        }
      />
      {adding && (
        <DestinationDialog
          destination={null}
          onClose={() => setAdding(false)}
          onDone={(d) => select(d.id)}
        />
      )}
    </FilePage>
  );
}

/** The request that saves a destination as it stands, keeping its secrets. */
function asRequest(d: Destination, enabled = d.enabled): DestinationRequest {
  if (d.type === "email")
    return {
      type: "email",
      name: d.name,
      enabled,
      config: d.email as NonNullable<Destination["email"]>,
    };
  return { type: d.type, name: d.name, enabled };
}

function DestinationPreview({ destination: d }: { destination: Destination }) {
  const qc = useQueryClient();
  const decisions = useDecisions();
  const [dialog, setDialog] = useState<"edit" | "test" | null>(null);
  const changed = () => destinationsChanged(qc);
  const toggle = useMutation({
    mutationFn: () => api.updateDestination(d.id, asRequest(d, !d.enabled)),
    onSuccess: changed,
  });
  const del = useMutation({
    mutationFn: () => api.deleteDestination(d.id),
    onSuccess: changed,
  });
  const askDelete = () => {
    del.reset();
    void askToDelete(
      decisions.ask,
      `destination:${d.id}`,
      `Delete ${d.name}?`,
      "Its secrets are removed and nothing more is sent through it. A destination that schedules use can only be disabled.",
      "Delete destination",
      () => del.mutateAsync(),
    ).catch(() => {});
  };
  const accountEmail = useMutation({
    mutationFn: () => api.setAccountEmail(d.id, !d.accountEmail),
    onSuccess: changed,
  });
  const error = toggle.error ?? accountEmail.error ?? del.error;
  return (
    <>
      <PreviewHeader
        title={d.name}
        badge={
          d.enabled ? { label: "Enabled", tone: "green" } : { label: "Disabled", tone: "neutral" }
        }
        meta={`${TYPE_LABEL[d.type]} · used by ${plural(d.scheduleCount ?? 0, "schedule")}`}
      />
      <PreviewActions>
        <Button size="sm" variant="outline" onClick={() => setDialog("edit")}>
          Edit
        </Button>
        <Button size="sm" variant="outline" onClick={() => setDialog("test")}>
          Test
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={toggle.isPending}
          onClick={() => toggle.mutate()}
        >
          {d.enabled ? "Disable" : "Enable"}
        </Button>
        <Button size="sm" variant="outline" className="text-bad" onClick={askDelete}>
          Delete
        </Button>
      </PreviewActions>
      {error && <Alert>{message(error)}</Alert>}
      {d.type === "email" && (
        <PreviewSection title="Password reset email">
          <p className="text-xs text-fg-3">
            {d.accountEmail
              ? d.enabled
                ? "Password reset links are sent through this destination."
                : "Chosen for password reset links, which aren’t offered while it’s disabled."
              : "Let people who forget their password get a reset link through this destination. Only one can be chosen."}
          </p>
          <div className="mt-2">
            <Button
              size="sm"
              variant="outline"
              disabled={accountEmail.isPending}
              onClick={() => accountEmail.mutate()}
            >
              {d.accountEmail ? "Stop using" : "Use for password resets"}
            </Button>
          </div>
        </PreviewSection>
      )}
      <PreviewSection title="Settings">
        {d.email ? (
          <>
            <PreviewRow k="Server" v={`${d.email.host}:${d.email.port}`} />
            <PreviewRow
              k="Security"
              v={{ implicit: "TLS", starttls: "STARTTLS", none: "None" }[d.email.tls]}
            />
            <PreviewRow k="Username" v={d.email.username ?? "None"} />
            <PreviewRow k="From" v={d.email.from} />
            <PreviewRow
              k="Allowed domains"
              v={d.email.allowedDomains.length ? d.email.allowedDomains.join(", ") : "Any"}
            />
          </>
        ) : d.type === "webhook" ? (
          <PreviewRow k="Host" v={d.host ?? ""} />
        ) : (
          <PreviewRow k="Workspace" v="The bot’s own" />
        )}
        {d.createdAt && <PreviewRow k="Added" v={shortDate(d.createdAt)} />}
      </PreviewSection>
      <PreviewSection title="Secrets">
        {Object.entries(d.secrets ?? {}).map(([k, set]) => (
          <PreviewRow key={k} k={SECRET_LABEL[k] ?? k} v={set ? "Set" : "Not set"} />
        ))}
      </PreviewSection>
      {dialog === "edit" && <DestinationDialog destination={d} onClose={() => setDialog(null)} />}
      {dialog === "test" && <TestDialog destination={d} onClose={() => setDialog(null)} />}
    </>
  );
}

function TestDialog({
  destination: d,
  onClose,
}: {
  destination: Destination;
  onClose: () => void;
}) {
  const [target, setTarget] = useState("");
  const test = useMutation({
    mutationFn: () =>
      api.testDestination(
        d.id,
        d.type === "email"
          ? { recipient: target.trim() }
          : d.type === "slack"
            ? { channel: target.trim() }
            : {},
      ),
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    test.mutate();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Test ${d.name}`}
      description="Sends a short message with no report data."
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
        {d.type !== "webhook" && (
          <Field label={d.type === "email" ? "Send to" : "Channel"} id="test-target">
            <Input
              id="test-target"
              type={d.type === "email" ? "email" : "text"}
              required
              value={target}
              placeholder={d.type === "email" ? "you@example.com" : "#general"}
              onChange={(e) => setTarget(e.target.value)}
              autoFocus
            />
          </Field>
        )}
        {test.error && <Alert>{message(test.error)}</Alert>}
        {test.data &&
          (test.data.ok ? (
            <Alert tone="info" title="Test message sent">
              {test.data.message}
            </Alert>
          ) : (
            <Alert title="The test message wasn’t sent">{test.data.message}</Alert>
          ))}
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button type="submit" disabled={test.isPending}>
            {test.isPending ? "Sending…" : "Send test"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** A secret that can be set or replaced, never read. */
function SecretField({
  label,
  id,
  value,
  onChange,
  set,
  required,
  hint,
  minLength,
}: {
  label: string;
  id: string;
  value: string;
  onChange: (v: string) => void;
  /** One is stored, and stays when this is left empty. */
  set: boolean;
  required: boolean;
  hint?: string;
  minLength?: number;
}) {
  return (
    <Field
      label={label}
      id={id}
      hint={set ? (required ? "Enter it again." : "Set. Leave empty to keep it.") : hint}
    >
      <Input
        id={id}
        type="password"
        autoComplete="new-password"
        required={required}
        minLength={minLength}
        placeholder={set && !required ? "••••••••" : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

function DestinationDialog({
  destination: cur,
  onClose,
  onDone,
}: {
  destination: Destination | null;
  onClose: () => void;
  onDone?: (d: Destination) => void;
}) {
  const qc = useQueryClient();
  const was = cur?.email;
  const [type, setType] = useState<DestinationType>(cur?.type ?? "email");
  const [name, setName] = useState(cur?.name ?? "");
  const [host, setHost] = useState(was?.host ?? "");
  const [port, setPort] = useState(String(was?.port ?? 587));
  const [tls, setTls] = useState<SmtpTls>(was?.tls ?? "starttls");
  const [username, setUsername] = useState(was?.username ?? "");
  const [from, setFrom] = useState(was?.from ?? "");
  const [fromName, setFromName] = useState(was?.fromName ?? "");
  const [domains, setDomains] = useState(was?.allowedDomains.join(", ") ?? "");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [address, setAddress] = useState("");
  const [signingSecret, setSigningSecret] = useState("");

  const isSet = (k: string) => !!cur?.secrets?.[k];
  const user = tls === "none" ? "" : username.trim();
  // The password goes only where it was entered for.
  const passwordAgain =
    !!was &&
    (was.host !== host.trim().toLowerCase() ||
      was.port !== Number(port) ||
      (was.username ?? "") !== user ||
      SMTP_TLS_STRENGTH[tls] < SMTP_TLS_STRENGTH[was.tls]);

  const save = useMutation({
    mutationFn: () => {
      const base = { name: name.trim(), enabled: cur?.enabled ?? true };
      const body: DestinationRequest =
        type === "email"
          ? {
              ...base,
              type,
              config: {
                host: host.trim(),
                port: Number(port),
                tls,
                username: user || null,
                from: from.trim(),
                fromName: fromName.trim(),
                allowedDomains: domains.split(/[\s,;]+/).filter(Boolean),
              },
              ...(user && password ? { password } : {}),
            }
          : type === "slack"
            ? { ...base, type, ...(token ? { token } : {}) }
            : {
                ...base,
                type,
                ...(address ? { address: address.trim() } : {}),
                ...(signingSecret ? { signingSecret } : {}),
              };
      return cur ? api.updateDestination(cur.id, body) : api.createDestination(body);
    },
    onSuccess: async (d) => {
      await destinationsChanged(qc);
      onDone?.(d);
      onClose();
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={cur ? `Edit ${cur.name}` : "New destination"}
      description={
        cur
          ? "Saving cancels anything still waiting to be sent through it. Saved secrets can’t be read back."
          : "Secrets are encrypted and can’t be read back."
      }
      wide
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5" autoComplete="off">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" id="dest-name">
            <Input
              id="dest-name"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </Field>
          <Field label="Type" id="dest-type">
            <Select
              id="dest-type"
              value={type}
              disabled={!!cur}
              onChange={(e) => setType(e.target.value as DestinationType)}
            >
              {(Object.keys(TYPE_LABEL) as DestinationType[]).map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {type === "email" && (
          <>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
              <Field label="Mail server" id="dest-host">
                <Input
                  id="dest-host"
                  required
                  value={host}
                  placeholder="smtp.example.com"
                  onChange={(e) => setHost(e.target.value)}
                />
              </Field>
              <Field label="Port" id="dest-port">
                <Input
                  id="dest-port"
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                />
              </Field>
            </div>
            <Field label="Security" id="dest-tls">
              <Select id="dest-tls" value={tls} onChange={(e) => setTls(e.target.value as SmtpTls)}>
                {(Object.keys(TLS_LABEL) as SmtpTls[]).map((t) => (
                  <option key={t} value={t}>
                    {TLS_LABEL[t]}
                  </option>
                ))}
              </Select>
            </Field>
            {tls !== "none" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Username (optional)" id="dest-username">
                  <Input
                    id="dest-username"
                    autoComplete="off"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                </Field>
                {user && (
                  <SecretField
                    label="Password"
                    id="dest-password"
                    value={password}
                    onChange={setPassword}
                    set={isSet("password")}
                    required={!isSet("password") || passwordAgain}
                  />
                )}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="From address" id="dest-from">
                <Input
                  id="dest-from"
                  type="email"
                  required
                  value={from}
                  placeholder="reports@example.com"
                  onChange={(e) => setFrom(e.target.value)}
                />
              </Field>
              <Field label="From name (optional)" id="dest-from-name">
                <Input
                  id="dest-from-name"
                  maxLength={200}
                  value={fromName}
                  onChange={(e) => setFromName(e.target.value)}
                />
              </Field>
            </div>
            <Field
              label="Allowed recipient domains (optional)"
              id="dest-domains"
              hint="Apart by commas. Empty allows any address."
            >
              <Input
                id="dest-domains"
                value={domains}
                placeholder="example.com"
                onChange={(e) => setDomains(e.target.value)}
              />
            </Field>
          </>
        )}

        {type === "slack" && (
          <SecretField
            label="Bot token"
            id="dest-token"
            value={token}
            onChange={setToken}
            set={isSet("token")}
            required={!isSet("token")}
            hint="Needs the chat:write and files:write scopes."
          />
        )}

        {type === "webhook" && (
          <>
            <SecretField
              label="Address"
              id="dest-address"
              value={address}
              onChange={setAddress}
              set={isSet("address")}
              required={!isSet("address")}
              hint="An https:// address. It is kept secret, as it may hold a token."
            />
            <SecretField
              label="Signing secret"
              id="dest-signing"
              value={signingSecret}
              onChange={setSigningSecret}
              set={isSet("signingSecret")}
              required={!isSet("signingSecret") || !!address}
              minLength={16}
              hint="At least 16 characters. The receiver uses it to check each request."
            />
          </>
        )}

        {save.error && <Alert>{message(save.error)}</Alert>}
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || save.isPending}>
            {cur ? "Save destination" : "Add destination"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
