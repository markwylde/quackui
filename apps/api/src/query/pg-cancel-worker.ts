/** Cancels a query's statements on its Postgres servers (see cancelPostgresSessions). */
import { cancelPostgresSessions, type PostgresSourceFile } from "@quackui/catalog";

declare const self: Worker;

self.onmessage = async (ev: MessageEvent) => {
  const targets = ev.data as PostgresSourceFile[];
  await Promise.allSettled(
    targets.flatMap((t) =>
      t.session ? [cancelPostgresSessions(t.connection, t.password, t.session)] : [],
    ),
  );
  postMessage("done");
};
