import { PASSWORD_MIN_LENGTH } from "@quackui/shared";
import { errors } from "../http.ts";

export function assertPasswordPolicy(pw: string) {
  if (pw.length < PASSWORD_MIN_LENGTH) {
    throw errors.badRequest(`Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
}

export async function hashPassword(pw: string): Promise<string> {
  assertPasswordPolicy(pw);
  return Bun.password.hash(pw, { algorithm: "argon2id" });
}

export function verifyPassword(pw: string, hash: string): Promise<boolean> {
  return Bun.password.verify(pw, hash);
}

// A fixed hash so unknown-email logins spend the same time as real ones (no user enumeration by timing).
let dummyHash: Promise<string> | undefined;
export function dummyVerify(pw: string): Promise<boolean> {
  dummyHash ??= Bun.password.hash("quackui-dummy-password", { algorithm: "argon2id" });
  return dummyHash.then((h) => Bun.password.verify(pw, h)).then(() => false);
}
