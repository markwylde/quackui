import type { SQL } from "bun";
import { recordAudit } from "../audit/record.ts";
import { type Config, DEFAULT_ADMIN_PASSWORD } from "../config.ts";
import { LOCKS } from "../db.ts";
import { log } from "../log.ts";
import { hashPassword } from "./password.ts";

/** Create the bootstrap admin when there are no users at all. Never touches existing users. */
export async function ensureBootstrapAdmin(
  sql: SQL,
  config: Pick<Config, "adminEmail" | "adminPassword">,
) {
  const hash = await hashPassword(config.adminPassword);
  const created = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${LOCKS.startup})`;
    const [{ n }] = await tx`SELECT count(*)::int AS n FROM users`;
    if (n > 0) return false;
    const [u]: { id: string }[] = await tx`
      INSERT INTO users (email, display_name, role, password_hash, must_change_password)
      VALUES (${config.adminEmail}, 'Administrator', 'admin', ${hash},
              ${config.adminPassword === DEFAULT_ADMIN_PASSWORD}) RETURNING id`;
    await recordAudit(
      tx,
      { kind: "system", name: "Startup" },
      {
        action: "user.create",
        target: { type: "user", id: u?.id ?? null, name: config.adminEmail },
        details: { role: "admin", bootstrap: true },
      },
    );
    return true;
  });
  if (created) log.info("created bootstrap admin", { email: config.adminEmail });
}
