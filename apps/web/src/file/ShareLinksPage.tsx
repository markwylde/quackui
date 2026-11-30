import type { ShareLink } from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { useState } from "react";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { useFileListCommands } from "@/browser/file-list";
import {
  groupName,
  linkState,
  REVOKE_DETAIL,
  SETTING_CONFIRM,
  STOPPED_TEXT,
} from "@/components/share/share";
import { shortDate, when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { ALL_SHARE_LINKS_KEY, SHARE_LINKS_KEY, SHARE_SETTINGS_KEY } from "@/lib/keys";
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

/** File › Share links (admins): whether reports can be shared by link, and every link. */
export function ShareLinksPage() {
  const qc = useQueryClient();
  const decisions = useDecisions();
  const settings = useQuery({ queryKey: SHARE_SETTINGS_KEY, queryFn: api.shareSettings });
  const query = useQuery({ queryKey: ALL_SHARE_LINKS_KEY, queryFn: api.listShareLinks });
  const save = useMutation({
    mutationFn: (enabled: boolean) => api.saveShareSettings({ enabled }),
    onSuccess: (s) => qc.setQueryData(SHARE_SETTINGS_KEY, s),
    onSettled: () => qc.invalidateQueries({ queryKey: SHARE_LINKS_KEY }),
  });
  const [q, setQ] = useState("");
  const rows = (query.data ?? []).filter((l) =>
    matches(q, `${l.report.name} ${l.name} ${groupName(l)} ${l.createdBy.displayName}`),
  );
  const [selected, select] = useSelected(rows.map((l) => l.id));
  useFileListCommands({
    ids: rows.map((l) => l.id),
    selected,
    select,
    filters: { query: q },
    setFilters(input) {
      if (input.query !== undefined) setQ(input.query);
    },
  });
  const current = rows.find((l) => l.id === selected) ?? null;
  const enabled = settings.data?.enabled;
  const toggle = () => {
    const on = !enabled;
    const { title, detail, label } = SETTING_CONFIRM[on ? "on" : "off"];
    save.reset();
    void askToDelete(decisions.ask, "share-settings", title, detail, label, () =>
      save.mutateAsync(on),
    ).catch(() => {});
  };

  const columns: Column<ShareLink>[] = [
    {
      key: "report",
      label: "Report",
      width: "minmax(0,1.6fr)",
      render: (l) => <Cell strong main={l.report.name} sub={l.name} />,
    },
    {
      key: "group",
      label: "Viewed as",
      width: "minmax(0,1fr)",
      render: (l) => <Cell main={groupName(l)} />,
    },
    {
      key: "creator",
      label: "Created by",
      width: "minmax(0,1fr)",
      render: (l) => <Cell main={l.createdBy.displayName} />,
    },
    {
      key: "expires",
      label: "Expires",
      width: "minmax(0,1fr)",
      render: (l) => <Cell main={shortDate(l.expiresAt)} />,
    },
    {
      key: "viewed",
      label: "Last view",
      width: "minmax(0,1fr)",
      render: (l) => <Cell main={l.lastViewedAt ? when(l.lastViewedAt) : "Never"} />,
    },
    {
      key: "password",
      label: "Password",
      width: "80px",
      render: (l) => <Cell main={l.hasPassword ? "Yes" : "No"} />,
    },
    {
      key: "state",
      label: "State",
      width: "84px",
      render: (l) => {
        const s = linkState(l);
        return (
          <span>
            <Badge tone={s.tone}>{s.label}</Badge>
          </span>
        );
      },
    },
  ];

  return (
    <FilePage
      title="Share links"
      sub={
        enabled === undefined
          ? "Show reports to people without an account, for a limited time."
          : enabled
            ? "On: people who can edit a report can share it with anyone, for a limited time."
            : "Off: no link works, and none can be created."
      }
      actions={
        <Button
          variant={enabled ? "outline" : "primary"}
          disabled={enabled === undefined || save.isPending}
          onClick={toggle}
        >
          {enabled ? "Turn off share links" : "Turn on share links"}
        </Button>
      }
      filters={<FilterInput label="Filter share links" value={q} onChange={setQ} />}
      preview={
        current ? (
          <LinkPreview key={current.id} link={current} />
        ) : (
          <PreviewEmpty>Select a link to see or revoke it.</PreviewEmpty>
        )
      }
    >
      {(settings.error ?? query.error) && <Alert>{message(settings.error ?? query.error)}</Alert>}
      <DataGrid
        label="Share links"
        columns={columns}
        rows={rows}
        rowKey={(l) => l.id}
        rowLabel={(l) => l.name}
        selected={selected}
        onSelect={select}
        loading={query.isPending}
        empty={
          q ? (
            "No share links match this filter."
          ) : (
            <>
              <Link2 aria-hidden className="size-6 text-fg-faint" strokeWidth={1.5} />
              <span>No share links. People create them with Share in a report.</span>
            </>
          )
        }
      />
    </FilePage>
  );
}

function LinkPreview({ link: l }: { link: ShareLink }) {
  const qc = useQueryClient();
  const decisions = useDecisions();
  const revoke = useMutation({
    mutationFn: () => api.revokeShareLink(l.id),
    onSettled: () => qc.invalidateQueries({ queryKey: SHARE_LINKS_KEY }),
  });
  const state = linkState(l);
  return (
    <>
      <PreviewHeader title={l.name} badge={state} meta={l.report.name} />
      <PreviewActions>
        <Button
          size="sm"
          variant="outline"
          className="text-bad"
          onClick={() =>
            void askToDelete(
              decisions.ask,
              `share-link:${l.id}`,
              `Revoke ${l.name}?`,
              REVOKE_DETAIL,
              "Revoke link",
              () => revoke.mutateAsync(),
            ).catch(() => {})
          }
        >
          Revoke
        </Button>
      </PreviewActions>
      {l.stopped && (
        <Alert tone="warning" title="This link doesn’t work">
          {STOPPED_TEXT[l.stopped]}
        </Alert>
      )}
      <PreviewSection title="Details">
        <PreviewRow k="Viewed as" v={groupName(l)} />
        <PreviewRow k="Created by" v={l.createdBy.displayName} />
        <PreviewRow k="Created" v={shortDate(l.createdAt)} />
        <PreviewRow k="Expires" v={shortDate(l.expiresAt)} />
        <PreviewRow k="Last view" v={l.lastViewedAt ? when(l.lastViewedAt) : "Never"} />
        <PreviewRow k="Password" v={l.hasPassword ? "Yes" : "No"} />
      </PreviewSection>
    </>
  );
}
