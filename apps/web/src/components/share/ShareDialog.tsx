import {
  PASSWORD_MIN_LENGTH,
  type PromptAnswer,
  SHARE_DEFAULT_DAYS,
  SHARE_MAX_DAYS,
  type ShareGroup,
  type ShareLink,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { shortDate, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { SHARE_LINKS_KEY, shareLinksKey } from "@/lib/keys";
import {
  groupLimits,
  groupName,
  isExpired,
  linkState,
  REVOKE_DETAIL,
  STOPPED_TEXT,
  shareAddress,
} from "./share";

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong");

/** A report's share links: see, revoke and create them. */
export function ShareDialog({
  report,
  answers,
  onClose,
}: {
  report: { id: string; name: string };
  /** The prompt answers applied on screen, kept with a new link. */
  answers: Record<string, PromptAnswer>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: shareLinksKey(report.id),
    queryFn: () => api.reportShareLinks(report.id),
  });
  const [creating, setCreating] = useState(false);
  // Held here only, and gone when the dialog closes: a query or mutation would cache it.
  const [made, setMade] = useState<{ secret: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (made) return <NewLinkDialog secret={made.secret} name={made.name} onClose={onClose} />;
  const data = query.data;
  return (
    // Not closable while creating: the link would exist without ever being shown.
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title={`Share ${report.name}`} wide>
      <div className="flex flex-col gap-3.5">
        <p className="text-fg-3">
          Anyone with a link’s address can see this report’s data until it expires, without an
          account.
        </p>
        {query.error && <Alert>{message(query.error)}</Alert>}
        {data && !data.enabled && (
          <Alert tone="warning" title="Share links are turned off">
            No link works until an admin turns them on in File › Share links.
          </Alert>
        )}
        {data?.links.length === 0 && !creating && (
          <p className="text-fg-4">This report has no share links.</p>
        )}
        {data && data.links.length > 0 && <LinkRows links={data.links} />}
        {data?.enabled && !creating && (
          <div>
            <Button variant="outline" onClick={() => setCreating(true)}>
              New link
            </Button>
          </div>
        )}
        {data?.enabled && creating && (
          <CreateForm
            reportId={report.id}
            groups={data.groups}
            answers={answers}
            busy={busy}
            setBusy={setBusy}
            onCancel={() => setCreating(false)}
            onMade={setMade}
            onSettled={() => void qc.invalidateQueries({ queryKey: SHARE_LINKS_KEY })}
          />
        )}
        {!creating && (
          <DialogActions>
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
          </DialogActions>
        )}
      </div>
    </Dialog>
  );
}

function LinkRows({ links }: { links: ShareLink[] }) {
  const qc = useQueryClient();
  const decisions = useDecisions();
  const revoke = useMutation({
    mutationFn: (l: ShareLink) => api.revokeShareLink(l.id),
    onSettled: () => qc.invalidateQueries({ queryKey: SHARE_LINKS_KEY }),
  });
  return (
    <ul aria-label="Share links" className="flex flex-col gap-2.5">
      {links.map((l) => {
        const state = linkState(l);
        return (
          <li key={l.id} className="flex items-center justify-between gap-3 text-[12.5px]">
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-fg">{l.name}</span>
                <Badge tone={state.tone}>{state.label}</Badge>
                {l.hasPassword && <Badge tone="neutral">Password</Badge>}
              </span>
              <span className="text-xs text-fg-3">
                Viewed as {groupName(l)} · created by {l.createdBy.displayName}
              </span>
              <span className="text-xs text-fg-4">
                {isExpired(l) ? "Expired" : "Expires"} {shortDate(l.expiresAt)} ·{" "}
                {l.lastViewedAt ? `last viewed ${when(l.lastViewedAt)}` : "never viewed"}
              </span>
              {l.stopped && <span className="text-xs text-warn-fg">{STOPPED_TEXT[l.stopped]}</span>}
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Revoke ${l.name}`}
              onClick={() =>
                void askToDelete(
                  decisions.ask,
                  `share-link:${l.id}`,
                  `Revoke ${l.name}?`,
                  REVOKE_DETAIL,
                  "Revoke link",
                  () => revoke.mutateAsync(l),
                ).catch(() => {})
              }
            >
              Revoke
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function CreateForm({
  reportId,
  groups,
  answers,
  busy,
  setBusy,
  onCancel,
  onMade,
  onSettled,
}: {
  reportId: string;
  groups: ShareGroup[];
  answers: Record<string, PromptAnswer>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onCancel: () => void;
  onMade: (made: { secret: string; name: string }) => void;
  onSettled: () => void;
}) {
  const [name, setName] = useState("");
  const [days, setDays] = useState(String(SHARE_DEFAULT_DAYS));
  const [groupId, setGroupId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const group = groups.find((g) => g.id === groupId);
  const limits = group && groupLimits(group);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { secret } = await api.createShareLink(reportId, {
        name,
        expiresInDays: Number(days),
        groupId,
        password: password || null,
        answers,
      });
      onMade({ secret, name });
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
      // After a lost response too: the link may exist.
      onSettled();
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="New link"
      className="flex flex-col gap-3.5 border-t border-line-soft pt-3.5"
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Name" id="share-name" hint="Who it is for. Viewers don’t see it.">
        <Input
          id="share-name"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </Field>
      <Field
        label="Viewed as"
        id="share-group"
        hint="Viewers see the data of this group and Everyone."
      >
        <Select
          id="share-group"
          required
          value={groupId}
          onChange={(e) => setGroupId(e.target.value)}
        >
          <option value="" disabled>
            Choose a group
          </option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
      </Field>
      {groups.length === 0 && (
        <Alert tone="warning">None of your groups can use this report’s model.</Alert>
      )}
      {limits && <Alert tone={group?.rowScope === "none" ? "warning" : "info"}>{limits}</Alert>}
      <Field label="Expires after (days)" id="share-days" hint={`At most ${SHARE_MAX_DAYS} days.`}>
        <Input
          id="share-days"
          type="number"
          required
          min={1}
          max={SHARE_MAX_DAYS}
          step={1}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
      </Field>
      <Field
        label="Password (optional)"
        id="share-password"
        hint="Send it separately from the address."
      >
        <Input
          id="share-password"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={200}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      {Object.keys(answers).length > 0 && (
        <p className="text-xs text-fg-3">
          The prompt answers applied now are kept with the link. Viewers can’t change them.
        </p>
      )}
      <DialogActions>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !groupId}>
          {busy ? "Creating…" : "Create link"}
        </Button>
      </DialogActions>
    </form>
  );
}

/** The one time a link's address is shown. */
function NewLinkDialog({
  secret,
  name,
  onClose,
}: {
  secret: string;
  name: string;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState("");
  const address = shareAddress(secret);
  async function copy() {
    try {
      // Undefined outside a secure context (plain HTTP on another host).
      await navigator.clipboard.writeText(address);
      setNote("Copied.");
    } catch {
      input.current?.select();
      setNote("Press Ctrl+C or ⌘C to copy.");
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Copy the link" explicitClose>
      <div className="flex flex-col gap-3.5">
        <Alert tone="warning">
          This is the only time the address is shown. Anyone who has it can see the report’s data.
        </Alert>
        <Field label={`Address for ${name}`} id="share-address">
          <div className="flex gap-2">
            <Input
              ref={input}
              id="share-address"
              readOnly
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-xs"
              value={address}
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
        <DialogActions>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}
