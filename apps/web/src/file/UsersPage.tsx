import { PASSWORD_MIN_LENGTH, ROLES, type Role, type User } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { ME_KEY } from "@/auth";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { ROLE_TONE, shortDate } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { USERS_KEY, userTokensKey } from "@/lib/keys";
import { deletionDetail } from "@/lib/user-deletion";
import { useShell } from "@/shell/context";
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
import { ROLE_LABEL } from "@/shell/TitleBar";
import { UserTokens } from "./ApiTokens";
import { UserAttributes } from "./UserAttributes";

const ROLE_HELP: Record<Role, string> = {
  admin: "Manages users, sources and models",
  editor: "Creates and edits reports",
  viewer: "Reads and runs shared reports",
};

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong");

export function UsersPage() {
  const shell = useShell();
  const users = useQuery({ queryKey: USERS_KEY, queryFn: api.listUsers });
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const rows = (users.data ?? []).filter((u) => matches(q, `${u.displayName} ${u.email}`));
  const [selected, select] = useSelected(rows.map((u) => u.id));
  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const current = rows.find((u) => u.id === selected) ?? null;
  const activeAdmins = (users.data ?? []).filter((u) => u.role === "admin" && !u.disabled).length;

  const columns: Column<User>[] = [
    {
      key: "user",
      label: "User",
      width: "minmax(0,2fr)",
      render: (u) => (
        <Cell
          strong
          main={`${u.displayName}${u.id === shell.user.id ? " (you)" : ""}`}
          sub={u.email}
        />
      ),
    },
    {
      key: "role",
      label: "Role",
      width: "minmax(0,0.8fr)",
      render: (u) => (
        <span>
          <Badge tone={ROLE_TONE[u.role]}>{ROLE_LABEL[u.role]}</Badge>
        </span>
      ),
    },
    {
      key: "status",
      label: "Status",
      width: "minmax(0,0.8fr)",
      render: (u) => (
        <span>
          <Badge tone={u.disabled ? "neutral" : "green"}>
            {u.disabled ? "Disabled" : "Active"}
          </Badge>
        </span>
      ),
    },
    {
      key: "signin",
      label: "Sign-in",
      width: "minmax(0,1fr)",
      render: (u) => <Cell main={signInMethods(u)} />,
    },
    {
      key: "added",
      label: "Added",
      width: "minmax(0,1fr)",
      render: (u) => <Cell main={shortDate(u.createdAt)} />,
    },
  ];

  return (
    <FilePage
      title="Users"
      sub="People who can sign in, and what they can do. Viewers read and run; editors also build reports; admins manage everything."
      actions={<Button onClick={() => setAdding(true)}>Add user</Button>}
      filters={
        <FilterInput
          label="Filter users"
          value={q}
          onChange={setQ}
          placeholder="Filter by name or email"
        />
      }
      preview={
        current ? (
          <UserPreview
            key={current.id}
            user={current}
            isYou={current.id === shell.user.id}
            lastAdmin={current.role === "admin" && !current.disabled && activeAdmins <= 1}
            recipients={(users.data ?? []).filter(
              (u) => u.id !== current.id && !u.disabled && u.role !== "viewer",
            )}
            me={shell.user.id}
          />
        ) : (
          <PreviewEmpty>Select a user to change their role or reset their password.</PreviewEmpty>
        )
      }
    >
      {users.error && <Alert>{message(users.error)}</Alert>}
      <DataGrid
        label="Users"
        columns={columns}
        rows={rows}
        rowKey={(u) => u.id}
        rowLabel={(u) => `${u.displayName}, ${ROLE_LABEL[u.role]}${u.disabled ? ", disabled" : ""}`}
        selected={selected}
        onSelect={select}
        loading={users.isPending}
        empty="No users match this filter."
      />
      <AddUserDialog open={adding} onClose={() => setAdding(false)} onAdded={(u) => select(u.id)} />
    </FilePage>
  );
}

/** How an account can sign in, for the Users list. */
export function signInMethods(u: User): string {
  if (u.hasPassword && u.ssoLinked) return "Password, SSO";
  if (u.ssoLinked) return "SSO only";
  return u.hasPassword ? "Password" : "None";
}

function UserPreview({
  user,
  isYou,
  lastAdmin,
  recipients,
  me,
}: {
  user: User;
  isYou: boolean;
  lastAdmin: boolean;
  recipients: User[];
  me: string;
}) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<"role" | "reset" | "delete" | null>(null);
  const toggle = useMutation({
    mutationFn: () => api.updateUser(user.id, { disabled: !user.disabled }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: USERS_KEY });
      await qc.invalidateQueries({ queryKey: userTokensKey(user.id) });
    },
  });
  const decisions = useDecisions();
  // Enabling again doesn't bring API tokens back, so say so before ending any.
  async function onToggle() {
    const tokens = user.disabled
      ? []
      : await qc
          .fetchQuery({
            queryKey: userTokensKey(user.id),
            queryFn: () => api.listUserTokens(user.id),
          })
          .catch(() => null);
    if (tokens?.length === 0) return toggle.mutate();
    await askToDelete(
      decisions.ask,
      `user:${user.id}`,
      `Disable ${user.displayName}?`,
      "They are signed out and their API tokens are revoked for good. Enabling them again doesn’t bring the tokens back.",
      "Disable user",
      () => toggle.mutateAsync(),
    ).catch(() => {});
  }
  const reason = isYou
    ? "You’re the only active admin. Add another admin first."
    : "This is the only active admin. Add another admin first.";

  return (
    <>
      <PreviewHeader
        title={`${user.displayName}${isYou ? " (you)" : ""}`}
        badge={{ label: ROLE_LABEL[user.role], tone: ROLE_TONE[user.role] }}
        meta={`${user.email} · added ${shortDate(user.createdAt)}`}
      />
      {lastAdmin && (
        <Alert tone="info" title={isYou ? "You’re the only active admin" : "The only active admin"}>
          QuackUI always keeps one active admin, so this account’s role can’t be changed and it
          can’t be disabled until there’s another.
        </Alert>
      )}
      {user.mustChangePassword && (
        <Alert tone="warning">
          They’ll have to choose a new password when they next sign in with one.
        </Alert>
      )}
      <PreviewActions>
        <Button
          size="sm"
          variant="outline"
          aria-disabled={lastAdmin || undefined}
          title={lastAdmin ? reason : undefined}
          onClick={() => !lastAdmin && setDialog("role")}
        >
          Change role
        </Button>
        <Button size="sm" variant="outline" onClick={() => setDialog("reset")}>
          {user.hasPassword ? "Reset password" : "Set password"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={user.disabled ? undefined : "text-bad"}
          aria-disabled={(lastAdmin && !user.disabled) || toggle.isPending || undefined}
          title={lastAdmin && !user.disabled ? reason : undefined}
          onClick={() => !(lastAdmin && !user.disabled) && !toggle.isPending && void onToggle()}
        >
          {user.disabled ? "Enable" : "Disable"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="text-bad"
          aria-disabled={isYou || undefined}
          title={isYou ? "You can’t delete your own account. Ask another admin." : undefined}
          onClick={() => !isYou && setDialog("delete")}
        >
          Delete user
        </Button>
      </PreviewActions>
      {toggle.error && <Alert>{message(toggle.error)}</Alert>}
      <PreviewSection title="Details">
        <PreviewRow k="Email" v={user.email} />
        <PreviewRow
          k="Role"
          v={`${ROLE_LABEL[user.role]} · ${ROLE_HELP[user.role].toLowerCase()}`}
        />
        <PreviewRow k="Status" v={user.disabled ? "Disabled" : "Active"} />
        <PreviewRow k="Password" v={user.hasPassword ? "Set" : "None (signs in with SSO)"} />
        <PreviewRow k="Single sign-on" v={user.ssoLinked ? "Linked" : "Not linked"} />
        <PreviewRow k="Added" v={shortDate(user.createdAt)} />
      </PreviewSection>
      <UserAttributes user={user} />
      <UserTokens user={user} />
      {dialog === "role" && <RoleDialog user={user} onClose={() => setDialog(null)} />}
      <ResetPasswordDialog
        user={dialog === "reset" ? user : null}
        onClose={() => setDialog(null)}
      />
      {dialog === "delete" && (
        <DeleteUserDialog
          user={user}
          recipients={recipients}
          me={me}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function AddUserDialog({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: (u: User) => void;
}) {
  const qc = useQueryClient();
  const blank = { email: "", displayName: "", role: "viewer" as Role, password: "" };
  const [form, setForm] = useState(blank);
  const create = useMutation({
    mutationFn: () => api.createUser(form),
    onSuccess: async (u) => {
      await qc.invalidateQueries({ queryKey: USERS_KEY });
      setForm(blank);
      onAdded(u);
      onClose();
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          create.reset();
          onClose();
        }
      }}
      title="Add user"
      description="They sign in with the password you set, then choose their own."
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
        {create.error && <Alert>{message(create.error)}</Alert>}
        <Field label="Name" id="new-name">
          <Input
            id="new-name"
            required
            value={form.displayName}
            onChange={(e) => setForm({ ...form, displayName: e.target.value })}
          />
        </Field>
        <Field label="Email" id="new-email">
          <Input
            id="new-email"
            type="email"
            required
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </Field>
        <Field label="Role" id="new-role" hint={ROLE_HELP[form.role]}>
          <Select
            id="new-role"
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Initial password"
          id="new-password"
          hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
        >
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </Field>
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={create.isPending}>
            {create.isPending ? "Adding…" : "Add user"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function RoleDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const qc = useQueryClient();
  const [role, setRole] = useState<Role>(user.role);
  const update = useMutation({
    mutationFn: () => api.updateUser(user.id, { role }),
    onSuccess: (updated) => {
      qc.invalidateQueries({ queryKey: USERS_KEY });
      if (qc.getQueryData<User>(ME_KEY)?.id === updated.id)
        qc.invalidateQueries({ queryKey: ME_KEY });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Change role" description={user.email}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate();
        }}
        className="flex flex-col gap-3.5"
      >
        {update.error && <Alert>{message(update.error)}</Alert>}
        <Field label="Role" id="role" hint={ROLE_HELP[role]}>
          <Select id="role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </Select>
        </Field>
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={update.isPending || role === user.role}>
            Save role
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function ResetPasswordDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [password, setPassword] = useState("");
  const reset = useMutation({
    mutationFn: () => api.resetPassword((user as User).id, password),
    onSuccess: () => {
      setPassword("");
      qc.invalidateQueries({ queryKey: USERS_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open={user !== null}
      onOpenChange={(o) => {
        if (!o) {
          reset.reset();
          onClose();
        }
      }}
      title="Reset password"
      description={`${user?.email ?? ""} will be signed out everywhere, and must choose a new password when they next sign in with one. Their API tokens stop working.`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          reset.mutate();
        }}
        className="flex flex-col gap-3.5"
      >
        {reset.error && <Alert>{message(reset.error)}</Alert>}
        <Field
          label="New password"
          id="reset-password"
          hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
        >
          <Input
            id="reset-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={reset.isPending}>
            Reset password
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function DeleteUserDialog({
  user,
  recipients,
  me,
  onClose,
}: {
  user: User;
  recipients: User[];
  me: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const summary = useQuery({
    queryKey: [...USERS_KEY, user.id, "deletion"],
    queryFn: () => api.userDeletion(user.id),
  });
  const [content, setContent] = useState<"transfer" | "delete">(
    recipients.length ? "transfer" : "delete",
  );
  const [to, setTo] = useState(
    () => (recipients.find((r) => r.id === me) ?? recipients[0])?.id ?? "",
  );
  const recipient = recipients.find((r) => r.id === to) ?? null;
  const transfer = content === "transfer";
  const remove = useMutation({
    mutationFn: () =>
      api.deleteUser(
        user.id,
        transfer ? { content: "transfer", transferTo: to } : { content: "delete" },
      ),
    onSuccess: async () => {
      // Their own queries would only 404 now; drop them before the list refreshes.
      onClose();
      qc.removeQueries({ queryKey: [...USERS_KEY, user.id] });
      await qc.invalidateQueries({ queryKey: USERS_KEY });
    },
  });
  const ready = summary.data && (!transfer || recipient);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Delete ${user.displayName}?`}
      description={user.email}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) remove.mutate();
        }}
        className="flex flex-col gap-3.5"
      >
        {remove.error && <Alert>{message(remove.error)}</Alert>}
        {summary.error && <Alert>{message(summary.error)}</Alert>}
        {summary.data && (
          <PreviewSection title="They own">
            <PreviewRow k="Reports" v={String(summary.data.reports)} />
            <PreviewRow k="Folders" v={String(summary.data.folders)} />
            <PreviewRow k="Schedules" v={String(summary.data.schedules)} />
            <PreviewRow k="API tokens" v={String(summary.data.apiTokens)} />
            <PreviewRow k="Share links" v={String(summary.data.shareLinks)} />
          </PreviewSection>
        )}
        <fieldset className="flex flex-col gap-1.5 text-[13px]">
          <legend className="mb-1 text-xs font-medium text-fg-2">
            Their reports and schedules
          </legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="delete-content"
              checked={transfer}
              disabled={recipients.length === 0}
              onChange={() => setContent("transfer")}
              className="size-3.5 accent-[var(--color-ink)]"
            />
            Transfer to another editor or admin
          </label>
          {transfer && (
            <div className="pl-5">
              <Select
                id="delete-recipient"
                aria-label="Transfer to"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              >
                {recipients.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.displayName} ({r.email})
                  </option>
                ))}
              </Select>
            </div>
          )}
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="delete-content"
              checked={!transfer}
              onChange={() => setContent("delete")}
              className="size-3.5 accent-[var(--color-ink)]"
            />
            Delete them
          </label>
        </fieldset>
        {summary.data && (
          <p className="text-xs text-fg-2">
            {deletionDetail(summary.data, transfer ? (recipient?.displayName ?? null) : null)}
          </p>
        )}
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={!ready || remove.isPending}>
            {remove.isPending ? "Deleting…" : "Delete user"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
