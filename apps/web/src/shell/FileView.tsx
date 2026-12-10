import { Compass, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { AccountPage } from "@/file/AccountPage";
import { AttributesPage } from "@/file/AttributesPage";
import { AuditPage } from "@/file/AuditPage";
import { DefinitionsPage } from "@/file/DefinitionsPage";
import { DestinationsPage } from "@/file/DestinationsPage";
import { EmbeddingPage } from "@/file/EmbeddingPage";
import { GroupsPage } from "@/file/GroupsPage";
import { HomePage } from "@/file/HomePage";
import { ModelsPage } from "@/file/ModelsPage";
import { NewPage } from "@/file/NewPage";
import { QueriesPage } from "@/file/QueriesPage";
import { ReportsPage } from "@/file/ReportsPage";
import { RunsPage } from "@/file/RunsPage";
import { ShareLinksPage } from "@/file/ShareLinksPage";
import { SourcesPage } from "@/file/SourcesPage";
import { UsagePage } from "@/file/UsagePage";
import { UsersPage } from "@/file/UsersPage";
import { useShell } from "./context";
import { FileMenu } from "./FileMenu";
import type { FilePage, Route } from "./routes";

const PAGES: Record<FilePage, () => ReactNode> = {
  home: () => <HomePage />,
  new: () => <NewPage />,
  reports: () => <ReportsPage />,
  models: () => <ModelsPage />,
  sources: () => <SourcesPage />,
  runs: () => <RunsPage />,
  users: () => <UsersPage />,
  groups: () => <GroupsPage />,
  attributes: () => <AttributesPage />,
  destinations: () => <DestinationsPage />,
  shareLinks: () => <ShareLinksPage />,
  embedding: () => <EmbeddingPage />,
  audit: () => <AuditPage />,
  usage: () => <UsagePage />,
  queries: () => <QueriesPage />,
  definitions: () => <DefinitionsPage />,
  account: () => <AccountPage />,
};

/** File: the menu on the left and the chosen page. Open documents stay open behind it. */
export function FileView({ route, allowed }: { route: Route; allowed: boolean }) {
  const page = route.type === "file" ? route.page : null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 max-md:flex-col">
      <FileMenu current={allowed ? page : null} />
      {!allowed ? (
        <Notice
          icon={ShieldAlert}
          title="You're not authorised to view this page"
          body="This area is only open to some roles. Ask an admin if you need access."
        />
      ) : page ? (
        PAGES[page]()
      ) : (
        <Notice
          icon={Compass}
          title="Page not found"
          body="There's nothing at this address. Choose a page from the File menu."
        />
      )}
    </div>
  );
}

function Notice({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof Compass;
  title: string;
  body: string;
}) {
  const shell = useShell();
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
      <Icon aria-hidden className="size-7 text-fg-4" strokeWidth={1.5} />
      <h1 className="text-lg font-semibold">{title}</h1>
      <p className="max-w-sm text-fg-3">{body}</p>
      <Button variant="outline" className="mt-2" onClick={() => shell.openFile("home")}>
        Go to Home
      </Button>
    </main>
  );
}
