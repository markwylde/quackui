import type { Group } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UsersRound } from "lucide-react";
import { type FormEvent, useState } from "react";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import { plural, ROLE_TONE, shortDate } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { FOLDERS_KEY, GROUPS_KEY, groupKey, REPORTS_KEY, USERS_KEY } from "@/lib/keys";
import {
  Cell,
  type Column,
  DataGrid,
  FilePage,
  FilterInput,
  PreviewActions,
  PreviewEmpty,
  PreviewHeader,
  PreviewSection,
  useSelected,
} from "@/shell/ListPreview";
import { matches } from "@/shell/Palette";
import { ROLE_LABEL } from "@/shell/TitleBar";

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong");

/** File › Groups (admins): groups of users that folders and models are shared with. */
export function GroupsPage() {
  const groups = useQuery({ queryKey: GROUPS_KEY, queryFn: api.listGroups });
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const rows = (groups.data ?? []).filter((g) => matches(q, g.name));
  const [selected, select] = useSelected(rows.map((g) => g.id));
  useFileListCommands({
    ids: rows.map((row) => row.id),
    selected,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const current = rows.find((g) => g.id === selected) ?? null;

  const columns: Column<Group>[] = [
    {
      key: "name",
      label: "Group",
      width: "minmax(0,2fr)",
      render: (g) => (
        <Cell
          strong
          main={g.name}
          sub={g.builtin ? "Every user" : g.ssoMapped ? "Managed by single sign-on" : undefined}
        />
      ),
    },
    {
      key: "members",
      label: "Members",
      width: "minmax(0,1fr)",
      render: (g) => <Cell main={g.builtin ? "All users" : plural(g.memberCount, "member")} />,
    },
    {
      key: "added",
      label: "Added",
      width: "minmax(0,1fr)",
      render: (g) => <Cell main={shortDate(g.createdAt)} />,
    },
  ];

  return (
    <FilePage
      title="Groups"
      sub="Folders and models are shared with groups. A user can be in any number of groups; Everyone always includes every user."
      actions={<Button onClick={() => setAdding(true)}>New group</Button>}
      filters={<FilterInput label="Filter groups" value={q} onChange={setQ} />}
      preview={
        current ? (
          <GroupPreview key={current.id} group={current} />
        ) : (
          <PreviewEmpty>Select a group to see and change its members.</PreviewEmpty>
        )
      }
    >
      {groups.error && <Alert>{message(groups.error)}</Alert>}
      <DataGrid
        label="Groups"
        columns={columns}
        rows={rows}
        rowKey={(g) => g.id}
        rowLabel={(g) => g.name}
        selected={selected}
        onSelect={select}
        loading={groups.isPending}
        empty={
          q ? (
            "No groups match this filter."
          ) : (
            <>
              <UsersRound aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>No groups yet.</span>
            </>
          )
        }
      />
      {adding && (
        <GroupNameDialog
          group={null}
          onClose={() => setAdding(false)}
          onDone={(g) => select(g.id)}
        />
      )}
    </FilePage>
  );
}

function GroupPreview({ group }: { group: Group }) {
  const qc = useQueryClient();
  const decisions = useDecisions();
  const [renaming, setRenaming] = useState(false);
  const detail = useQuery({
    queryKey: groupKey(group.id),
    queryFn: () => api.getGroup(group.id),
    enabled: !group.builtin,
  });
  const users = useQuery({ queryKey: USERS_KEY, queryFn: api.listUsers, enabled: !group.builtin });
  const [userId, setUserId] = useState("");
  const changed = async (data?: Awaited<ReturnType<typeof api.getGroup>>) => {
    if (data) qc.setQueryData(groupKey(group.id), data);
    // Membership changes who sees which folders and reports.
    await Promise.all([
      qc.invalidateQueries({ queryKey: GROUPS_KEY, exact: true }),
      qc.invalidateQueries({ queryKey: FOLDERS_KEY }),
      qc.invalidateQueries({ queryKey: REPORTS_KEY }),
    ]);
  };
  const add = useMutation({
    mutationFn: (id: string) => api.addGroupMember(group.id, id),
    onSuccess: (d) => {
      setUserId("");
      return changed(d);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeGroupMember(group.id, id),
    onSuccess: (d) => changed(d),
  });
  const del = useMutation({
    mutationFn: () => api.deleteGroup(group.id),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: groupKey(group.id) });
      await changed();
    },
  });
  const members = detail.data?.members ?? [];
  const candidates = (users.data ?? []).filter((u) => !members.some((m) => m.id === u.id));
  const pick = candidates.some((u) => u.id === userId) ? userId : (candidates[0]?.id ?? "");
  const askDelete = () => {
    del.reset();
    void askToDelete(
      decisions.ask,
      `group:${group.id}`,
      `Delete ${group.name}?`,
      `Members keep their accounts but lose any access they had only through this group. Its folder and model grants are removed.${
        group.rowRuleCount
          ? ` It has row rules on ${group.rowRuleCount === 1 ? "1 model" : `${group.rowRuleCount} models`}; they are removed too, so members see no rows of those models through this group.`
          : ""
      }`,
      "Delete group",
      () => del.mutateAsync(),
    ).catch(() => {});
  };
  const error = add.error ?? remove.error ?? del.error;

  return (
    <>
      <PreviewHeader
        title={group.name}
        badge={group.builtin ? { label: "Built in", tone: "neutral" } : undefined}
        meta={
          group.builtin
            ? "Every user, including people added later"
            : `${plural(group.memberCount, "member")} · added ${shortDate(group.createdAt)}`
        }
      />
      {group.builtin ? (
        <Alert tone="info" title="Everyone is built in">
          It always includes every user, so it can’t be renamed, deleted or have its members
          changed. Grant it access to share a folder or model with all users.
        </Alert>
      ) : (
        <PreviewActions>
          {group.ssoMapped && <Badge tone="blue">Managed by SSO</Badge>}
          <Button size="sm" variant="outline" onClick={() => setRenaming(true)}>
            Rename
          </Button>
          <Button size="sm" variant="outline" className="text-bad" onClick={askDelete}>
            Delete
          </Button>
        </PreviewActions>
      )}
      {group.ssoMapped && (
        <Alert tone="warning" title="Managed by single sign-on">
          The identity provider’s group claim sets who is in this group. Members you add or remove
          here are overwritten when each person next signs in with SSO.
        </Alert>
      )}
      {error && <Alert>{message(error)}</Alert>}
      {!group.builtin && (
        <PreviewSection title="Members" empty={detail.isPending ? "Loading…" : "No members yet."}>
          {members.length
            ? members.map((m) => (
                <div key={m.id} className="flex items-center justify-between gap-3 text-[12.5px]">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-fg">
                      {m.displayName}
                      {m.disabled ? " (disabled)" : ""}
                    </span>
                    <span className="truncate text-xs text-fg-3">{m.email}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {m.ssoManaged && (
                      <Badge tone="blue">
                        <span className="sr-only">Set by single sign-on: </span>SSO
                      </Badge>
                    )}
                    <Badge tone={ROLE_TONE[m.role]}>{ROLE_LABEL[m.role]}</Badge>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${m.displayName}`}
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(m.id)}
                    >
                      Remove
                    </Button>
                  </span>
                </div>
              ))
            : undefined}
        </PreviewSection>
      )}
      {!group.builtin && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) add.mutate(pick);
          }}
        >
          <Field label="Add a member" id={`add-member-${group.id}`}>
            <Select
              id={`add-member-${group.id}`}
              value={pick}
              onChange={(e) => setUserId(e.target.value)}
              disabled={candidates.length === 0}
            >
              {candidates.length === 0 && (
                <option value="">{users.isPending ? "Loading…" : "Everyone is a member"}</option>
              )}
              {candidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} ({u.email})
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit" variant="outline" disabled={!pick || add.isPending}>
            Add
          </Button>
        </form>
      )}
      {renaming && <GroupNameDialog group={group} onClose={() => setRenaming(false)} />}
    </>
  );
}

function GroupNameDialog({
  group,
  onClose,
  onDone,
}: {
  group: Group | null;
  onClose: () => void;
  onDone?: (g: Group) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(group?.name ?? "");
  const save = useMutation({
    mutationFn: () =>
      group
        ? api.renameGroup(group.id, { name: name.trim() })
        : api.createGroup({ name: name.trim() }),
    onSuccess: async (g) => {
      await qc.invalidateQueries({ queryKey: GROUPS_KEY });
      onDone?.(g);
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
      title={group ? `Rename ${group.name}` : "New group"}
      description={
        group ? undefined : "Add members next, then grant the group access to folders and models."
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
        {save.error && <Alert>{message(save.error)}</Alert>}
        <Field label="Name" id="group-name">
          <Input
            id="group-name"
            required
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </Field>
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || save.isPending}>
            {group ? "Rename" : "Create group"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
