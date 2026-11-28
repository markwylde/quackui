import type {
  Folder,
  FolderGrant,
  FolderGrantsResponse,
  GrantLevel,
  Group,
  Overlap,
  ReportSummary,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { OverlapAlert, overlapsOf } from "@/components/access/RowSecurityDialog";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { folderLabel, myRoot, targetFolders } from "@/lib/folders";
import {
  FOLDERS_KEY,
  folderGrantsKey,
  GROUPS_KEY,
  MODELS_KEY,
  modelGrantsKey,
  REPORTS_KEY,
  reportKey,
} from "@/lib/keys";
import { useShell } from "@/shell/context";

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
export const LEVEL_LABEL: Record<GrantLevel, string> = { view: "View", edit: "Edit" };

/** Every folder the signed-in user can see. */
export function useFolders() {
  return useQuery({ queryKey: FOLDERS_KEY, queryFn: api.listFolders });
}

/** What a failed folder delete means, in words. */
export function folderDeleteMessage(e: unknown) {
  if (e instanceof ApiError && e.code === "folder_not_empty")
    return "This folder isn’t empty. Move or delete what’s in it first, including anything you can’t see.";
  return message(e, "Couldn’t delete the folder");
}

/** New subfolder (or a top-level folder when there is no parent), or rename a folder. */
export function FolderNameDialog({
  action,
  onClose,
  onDone,
}: {
  action: { kind: "create"; parent: Folder | null } | { kind: "rename"; folder: Folder };
  onClose: () => void;
  onDone?: (folder: Folder) => void;
}) {
  const { user } = useShell();
  const qc = useQueryClient();
  const id = useId();
  const [name, setName] = useState(action.kind === "rename" ? action.folder.name : "");
  const save = useMutation({
    mutationFn: () =>
      action.kind === "rename"
        ? api.updateFolder(action.folder.id, { name: name.trim() })
        : api.createFolder({ name: name.trim(), parentId: action.parent?.id ?? null }),
    onSuccess: async (f) => {
      await qc.invalidateQueries({ queryKey: FOLDERS_KEY });
      if (action.kind === "rename") await qc.invalidateQueries({ queryKey: REPORTS_KEY });
      onDone?.(f);
      onClose();
    },
  });
  const title =
    action.kind === "rename"
      ? `Rename ${action.folder.name}`
      : action.parent
        ? "New subfolder"
        : "New folder";
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={
        action.kind === "create"
          ? action.parent
            ? `Inside ${folderLabel(action.parent, user)}. It shares that folder’s access.`
            : "A top-level shared folder. Nobody else can see it until you grant access in Permissions."
          : undefined
      }
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {save.error && <Alert>{message(save.error, "Couldn’t save the folder")}</Alert>}
        <Field label="Name" id={`${id}-name`}>
          <Input
            id={`${id}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={200}
            required
            autoFocus
          />
        </Field>
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || save.isPending}>
            {action.kind === "rename" ? "Rename" : "Create folder"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/**
 * Choose where a report goes: Move (to another folder the user edits) or Duplicate (a copy in a
 * folder the user edits, by default the original's folder when they edit it, else My reports).
 */
export function ReportFolderDialog({
  report,
  action,
  onClose,
  onDone,
}: {
  report: Pick<ReportSummary, "id" | "name" | "model" | "folder" | "permission">;
  action: "move" | "duplicate";
  onClose: () => void;
  onDone?: (report: ReportSummary) => void;
}) {
  const { user } = useShell();
  const qc = useQueryClient();
  const id = useId();
  const folders = useFolders();
  const options = targetFolders(folders.data ?? [], user).filter(
    (f) => action === "duplicate" || f.id !== report.folder.id,
  );
  const fallback =
    action === "duplicate"
      ? report.permission === "edit" && options.some((f) => f.id === report.folder.id)
        ? report.folder.id
        : (myRoot(folders.data, user)?.id ?? options[0]?.id ?? "")
      : (options[0]?.id ?? "");
  const [picked, setPicked] = useState<string | null>(null);
  const target = picked !== null && options.some((f) => f.id === picked) ? picked : fallback;
  const targetLabel = options.find((f) => f.id === target)?.label;
  const run = useMutation({
    mutationFn: () =>
      action === "move"
        ? api.moveReport(report.id, target)
        : api.duplicateReport(report.id, target || undefined),
    onSuccess: async (r) => {
      qc.setQueryData(reportKey(r.id), r);
      await Promise.all([
        qc.invalidateQueries({ queryKey: REPORTS_KEY }),
        qc.invalidateQueries({ queryKey: FOLDERS_KEY }),
      ]);
      onDone?.(r);
      onClose();
    },
  });
  // Without the folder list (an older server, or it failed), Duplicate still works: the server
  // picks the default folder.
  const unknown = !folders.data;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={action === "move" ? `Move ${report.name}` : `Duplicate ${report.name}`}
      description={
        action === "move"
          ? `It keeps its schedules and runs. Who can open them changes with the folder.`
          : "The copy is yours to edit, in a folder you can edit."
      }
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate();
        }}
      >
        {folders.error && action === "move" && (
          <Alert>{message(folders.error, "Couldn’t load folders")}</Alert>
        )}
        <Field label={action === "move" ? "Move to" : "Save the copy in"} id={`${id}-folder`}>
          <Select
            id={`${id}-folder`}
            value={target}
            onChange={(e) => setPicked(e.target.value)}
            disabled={options.length === 0}
          >
            {options.length === 0 && (
              <option value="">
                {folders.isPending
                  ? "Loading folders…"
                  : action === "duplicate"
                    ? "The default folder"
                    : "No other folder you can edit"}
              </option>
            )}
            {options.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </Select>
        </Field>
        {action === "move" && targetLabel && (
          <p className="text-fg-3">
            People who can view {targetLabel} and use {report.model.name} will be able to open it.
          </p>
        )}
        {run.error && (
          <Alert>
            {message(
              run.error,
              action === "move" ? "Couldn’t move the report" : "Couldn’t duplicate the report",
            )}
          </Alert>
        )}
        <DialogActions>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={
              run.isPending || (action === "move" ? !target : folders.isPending && !unknown)
            }
          >
            {action === "move" ? "Move report" : "Duplicate"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** Admins: who can view and edit a shared folder. Inherited grants are shown read-only. */
export function FolderPermissionsDialog({
  folder,
  onClose,
}: {
  folder: Folder;
  onClose: () => void;
}) {
  const grants = useQuery({
    queryKey: folderGrantsKey(folder.id),
    queryFn: () => api.folderGrants(folder.id),
  });
  const groups = useQuery({ queryKey: GROUPS_KEY, queryFn: api.listGroups });
  const error = grants.error ?? groups.error;
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={`Permissions · ${folder.name}`}
      description="Groups with view can open the reports in this folder and its subfolders; edit also lets editors change them. Viewing a report also needs use of its model."
    >
      {error ? (
        <Alert>{message(error, "Couldn’t load permissions")}</Alert>
      ) : grants.data && groups.data ? (
        <GrantsForm folder={folder} initial={grants.data} groups={groups.data} onClose={onClose} />
      ) : (
        <p className="text-fg-4">Loading…</p>
      )}
    </Dialog>
  );
}

function GrantsForm({
  folder,
  initial,
  groups,
  onClose,
}: {
  folder: Folder;
  initial: FolderGrantsResponse;
  groups: Group[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const id = useId();
  const [draft, setDraft] = useState<FolderGrant[]>(initial.grants);
  const free = groups.filter((g) => !draft.some((d) => d.groupId === g.id));
  const [adding, setAdding] = useState<{ groupId: string; level: GrantLevel }>({
    groupId: "",
    level: "view",
  });
  const addId = free.some((g) => g.id === adding.groupId) ? adding.groupId : (free[0]?.id ?? "");
  const save = useMutation({
    mutationFn: () =>
      api.setFolderGrants(folder.id, {
        grants: draft.map((g) => ({ groupId: g.groupId, level: g.level })),
      }),
    onSuccess: async (data) => {
      qc.setQueryData(folderGrantsKey(folder.id), data);
      await Promise.all([
        qc.invalidateQueries({ queryKey: FOLDERS_KEY }),
        qc.invalidateQueries({ queryKey: REPORTS_KEY }),
      ]);
      onClose();
    },
  });
  const add = () => {
    const g = groups.find((x) => x.id === addId);
    if (!g) return;
    setDraft([
      ...draft,
      { groupId: g.id, groupName: g.name, builtin: g.builtin, level: adding.level },
    ]);
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(initial.grants);
  return (
    <form
      className="flex flex-col gap-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <section aria-label="Granted on this folder" className="flex flex-col gap-1.5">
        <h3 className="text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">
          On this folder
        </h3>
        {draft.length === 0 ? (
          <p className="text-fg-3">No groups are granted access here.</p>
        ) : (
          <ul className="flex flex-col border border-line-soft">
            {draft.map((g) => (
              <li
                key={g.groupId}
                className="flex items-center gap-2 border-t border-line-soft px-3 py-1.5 first:border-t-0"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{g.groupName}</span>
                <Select
                  aria-label={`Access for ${g.groupName}`}
                  className="w-28"
                  value={g.level}
                  onChange={(e) =>
                    setDraft(
                      draft.map((d) =>
                        d.groupId === g.groupId ? { ...d, level: e.target.value as GrantLevel } : d,
                      ),
                    )
                  }
                >
                  <option value="view">View</option>
                  <option value="edit">Edit</option>
                </Select>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove ${g.groupName}`}
                  onClick={() => setDraft(draft.filter((d) => d.groupId !== g.groupId))}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {free.length > 0 && (
          <div className="flex items-end gap-2">
            <Field label="Group" id={`${id}-group`}>
              <Select
                id={`${id}-group`}
                value={addId}
                onChange={(e) => setAdding({ ...adding, groupId: e.target.value })}
              >
                {free.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Access" id={`${id}-level`}>
              <Select
                id={`${id}-level`}
                className="w-28"
                value={adding.level}
                onChange={(e) => setAdding({ ...adding, level: e.target.value as GrantLevel })}
              >
                <option value="view">View</option>
                <option value="edit">Edit</option>
              </Select>
            </Field>
            <Button type="button" variant="outline" onClick={add}>
              Add
            </Button>
          </div>
        )}
      </section>
      <section aria-label="Inherited" className="flex flex-col gap-1.5">
        <h3 className="text-[11px] font-semibold tracking-[0.04em] text-fg-4 uppercase">
          Inherited
        </h3>
        {initial.inherited.length === 0 ? (
          <p className="text-fg-3">Nothing is inherited from folders above this one.</p>
        ) : (
          <>
            <ul className="flex flex-col border border-line-soft bg-canvas">
              {initial.inherited.map((g) => (
                <li
                  key={`${g.from.id}:${g.groupId}`}
                  className="flex items-center gap-2 border-t border-line-soft px-3 py-2 first:border-t-0"
                >
                  <span className="min-w-0 flex-1 truncate">{g.groupName}</span>
                  <Badge>{LEVEL_LABEL[g.level]}</Badge>
                  <span className="text-fg-3">from {g.from.name}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-fg-4">
              Inherited access is changed on the folder it comes from.
            </p>
          </>
        )}
      </section>
      {save.error && <Alert>{message(save.error, "Couldn’t save permissions")}</Alert>}
      <DialogActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!changed || save.isPending}>
          Save permissions
        </Button>
      </DialogActions>
    </form>
  );
}

/** Admins: which groups can use a model. With none, only admins can. */
export function ModelPermissionsDialog({
  model,
  onClose,
}: {
  model: { id: string; name: string };
  onClose: () => void;
}) {
  const grants = useQuery({
    queryKey: modelGrantsKey(model.id),
    queryFn: () => api.modelGrants(model.id),
  });
  const groups = useQuery({ queryKey: GROUPS_KEY, queryFn: api.listGroups });
  const error = grants.error ?? groups.error;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Permissions · ${model.name}`}
      description="Members of these groups can see the model, query it and open reports built on it, where their folders allow."
    >
      {error ? (
        <Alert>{message(error, "Couldn’t load permissions")}</Alert>
      ) : grants.data && groups.data ? (
        <ModelGrantsForm
          modelId={model.id}
          initial={grants.data.map((g) => g.groupId)}
          groups={groups.data}
          onClose={onClose}
        />
      ) : (
        <p className="text-fg-4">Loading…</p>
      )}
    </Dialog>
  );
}

function ModelGrantsForm({
  modelId,
  initial,
  groups,
  onClose,
}: {
  modelId: string;
  initial: string[];
  groups: Group[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState(() => new Set(initial));
  const save = useMutation({
    mutationFn: (ack?: Overlap[]) => api.setModelGrants(modelId, [...picked], ack),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: modelGrantsKey(modelId) }),
        qc.invalidateQueries({ queryKey: MODELS_KEY }),
        qc.invalidateQueries({ queryKey: ["model", modelId], exact: true }),
      ]);
      onClose();
    },
  });
  const changed = picked.size !== initial.length || initial.some((groupId) => !picked.has(groupId));
  return (
    <form
      className="flex flex-col gap-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <fieldset className="flex flex-col gap-1.5">
        <legend className="pb-1 text-xs font-medium text-fg-2">Groups that can use it</legend>
        {groups.map((g) => (
          <label key={g.id} className="flex min-h-7 items-center gap-2">
            <input
              type="checkbox"
              checked={picked.has(g.id)}
              onChange={(e) => {
                const n = new Set(picked);
                if (e.target.checked) n.add(g.id);
                else n.delete(g.id);
                setPicked(n);
              }}
              className="size-3.5 accent-[var(--color-ink)]"
            />
            {g.name}
            {g.builtin && <span className="text-xs text-fg-4">every user</span>}
          </label>
        ))}
      </fieldset>
      {picked.size === 0 && (
        <Alert tone="info">Only admins can use this model until a group is granted use.</Alert>
      )}
      {save.error && overlapsOf(save.error) ? (
        <OverlapAlert
          overlaps={overlapsOf(save.error) ?? []}
          action="save"
          busy={save.isPending}
          onAcknowledge={() => save.mutate(overlapsOf(save.error) ?? [])}
        />
      ) : (
        save.error && <Alert>{message(save.error, "Couldn’t save permissions")}</Alert>
      )}
      <DialogActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!changed || save.isPending}>
          Save permissions
        </Button>
      </DialogActions>
    </form>
  );
}
