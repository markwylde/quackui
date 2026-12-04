import {
  ChangePasswordRequestSchema,
  CreateUserRequestSchema,
  DeleteUserRequestSchema,
  ForgotPasswordRequestSchema,
  LoginRequestSchema,
  OidcLinkRequestSchema,
  ResetByLinkRequestSchema,
  ResetPasswordRequestSchema,
  UpdateUserRequestSchema,
  type User,
} from "@quackui/shared";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { z } from "zod";
import { ME_KEY, useMe } from "@/auth";
import { ApiError, api, ssoStartUrl } from "@/lib/api";
import { tokensKey, USERS_KEY, userTokensKey } from "@/lib/keys";
import { deletionDetail } from "@/lib/user-deletion";
import { commandBinding, commandsFor, restrictCommands } from "./binding";
import { available, CommandError, noInput, unavailable } from "./commands";
import { askToDelete } from "./decisions";
import { getBrowserWorkspace } from "./workspace";

export function safeNext(next: string | null): string {
  return next?.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login")
    ? next
    : "/home";
}

export async function signIn(qc: QueryClient, input: z.output<typeof LoginRequestSchema>) {
  const user = await api.login(input);
  qc.setQueryData(ME_KEY, user);
  return user;
}

/** The page to return to after signing in, kept across the signed-out pages. */
export function nextSearch(params: URLSearchParams) {
  const next = params.get("next");
  return next ? `?${new URLSearchParams({ next })}` : "";
}

/** Set a new password with a link's token. Every session of that account ends, maybe this one. */
export async function resetByLink(
  qc: QueryClient,
  input: z.output<typeof ResetByLinkRequestSchema>,
) {
  const before = qc.getQueryData<User | null>(ME_KEY);
  await api.resetByLink(input);
  await qc.invalidateQueries({ queryKey: ME_KEY, refetchType: "all" });
  // It was this session's account: nothing it read stays for the next person.
  if (before && !qc.getQueryData(ME_KEY))
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
}

/** Leave the app for the provider; the callback brings the browser back to `next`. */
export function startSso(next: string) {
  window.location.assign(ssoStartUrl(next));
}

/** Re-check the password, then go to the provider to link this account. */
export async function linkSso(currentPassword: string) {
  const url = await api.linkSso({ currentPassword });
  window.location.assign(url);
  return url;
}

export async function changePassword(
  qc: QueryClient,
  input: z.output<typeof ChangePasswordRequestSchema>,
) {
  const user = await api.changePassword(input);
  // A read that started before the change must not bring the requirement back.
  await qc.cancelQueries({ queryKey: ME_KEY });
  qc.setQueryData(ME_KEY, user);
  return user;
}

/** Sign out when there is no workspace, so no unsaved documents to ask about. */
export async function signOutRestricted(qc: QueryClient, navigate: ReturnType<typeof useNavigate>) {
  try {
    await api.logout();
  } finally {
    // Leave the protected page first so the sign-in gate doesn't record it as `next`.
    await navigate("/login", { replace: true });
    qc.setQueryData(ME_KEY, null);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
  }
}

const session = commandBinding<{
  qc: QueryClient;
  user: User | null | undefined;
  next: string;
  navigate: ReturnType<typeof useNavigate>;
}>();
const define = commandsFor(session);
const defineSignIn = commandsFor(session, ({ user }) =>
  user ? unavailable("already_authenticated", "Sign out before switching accounts.") : available,
);
// Read from the cache, not the last render, so a command can follow a sign-in or password change.
const currentUser = (qc: QueryClient) => qc.getQueryData<User | null>(ME_KEY);
restrictCommands(() => {
  const qc = session.get()?.qc;
  return (qc && currentUser(qc)?.mustChangePassword) ?? false;
});
const viewer = {
  role: "viewer",
  user: ({ qc }: { qc: QueryClient }) => currentUser(qc),
} as const;
const admin = { ...viewer, role: "admin" } as const;
const restricted = { whileRestricted: true } as const;
const userId = "00000000-0000-4000-8000-000000000001";

async function credentials<T>(action: () => Promise<T>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof ApiError) {
      throw new CommandError(error.code, `Account request failed (${error.status}).`);
    }
    throw error;
  }
}

define(
  "auth.inspect",
  noInput,
  "Inspect the session",
  "Current user or null",
  "Reads session state",
  {},
  ({ user }) => user ?? null,
  restricted,
);
defineSignIn(
  "auth.signIn",
  LoginRequestSchema,
  "Sign in",
  "Current user",
  "Starts a session and opens the app",
  { email: "user@example.com", password: "example-password" },
  async ({ qc, user, next, navigate }, input) => {
    if (user)
      throw new CommandError("already_authenticated", "Sign out before switching accounts.");
    const signedIn = await credentials(() => signIn(qc, input));
    await navigate(next, { replace: true });
    return signedIn;
  },
);
define(
  "auth.options",
  noInput,
  "Inspect sign-in methods",
  "Offered methods: password (all or admins) and single sign-on label or null",
  "Reads sign-in options",
  {},
  () => api.authOptions(),
  restricted,
);
defineSignIn(
  "auth.signInWithSso",
  noInput,
  "Sign in with single sign-on",
  "The provider URL the browser is leaving for",
  "Leaves QuackUI for the identity provider, which returns to the requested page",
  {},
  async ({ user, next }) => {
    if (user)
      throw new CommandError("already_authenticated", "Sign out before switching accounts.");
    const options = await credentials(() => api.authOptions());
    if (!options.sso)
      throw new CommandError("sso_not_configured", "Single sign-on is not configured.");
    startSso(next);
    return { url: ssoStartUrl(next) };
  },
);
define(
  "auth.linkSso",
  OidcLinkRequestSchema,
  "Link single sign-on to your account",
  "The provider URL the browser is leaving for",
  "Checks your password, then leaves QuackUI to link your identity provider account",
  { currentPassword: "example-password" },
  async (_ctx, input) => ({ url: await credentials(() => linkSso(input.currentPassword)) }),
  viewer,
);
define(
  "auth.changePassword",
  ChangePasswordRequestSchema,
  "Change your password",
  "Current user",
  "Changes your password and ends other sessions",
  { currentPassword: "old-example", newPassword: "new-example" },
  ({ qc }, input) => credentials(() => changePassword(qc, input)),
  { ...viewer, ...restricted },
);
define(
  "auth.requestPasswordReset",
  ForgotPasswordRequestSchema,
  "Request a password reset link",
  "No value, whether or not the account exists",
  "Emails a link if the address belongs to an account that can be reset",
  { email: "user@example.com" },
  (_, input) => credentials(() => api.forgotPassword(input)),
);
define(
  "auth.resetPassword",
  ResetByLinkRequestSchema,
  "Reset a forgotten password with an emailed link's token",
  "No value",
  "Sets the password, ends the account's sessions and revokes its API tokens",
  { token: "token-from-the-link", newPassword: "new-example" },
  ({ qc }, input) => credentials(() => resetByLink(qc, input)),
);
define(
  "auth.signOut",
  noInput,
  "Sign out",
  "Pending operation if there are unsaved changes",
  "Ends the signed-in session",
  {},
  ({ qc, navigate }) => {
    const workspace = getBrowserWorkspace();
    if (workspace && !currentUser(qc)?.mustChangePassword)
      return workspace.decisions.run((prompt) => workspace.shell.signOut(prompt));
    return signOutRestricted(qc, navigate);
  },
  { ...viewer, ...restricted },
);
define(
  "samples.inspect",
  noInput,
  "Inspect sample data preparation",
  "Sample data status",
  "Reads status",
  {},
  async () => (await api.health()).samples,
  viewer,
);
define(
  "users.list",
  noInput,
  "List users",
  "User records",
  "Reads user administration",
  {},
  () => api.listUsers(),
  admin,
);

async function updateUsers(qc: QueryClient, action: () => Promise<User>) {
  const user = await action();
  // Refetched, not replaced: `me` describes this session, the response describes the account.
  if (qc.getQueryData<User>(ME_KEY)?.id === user.id)
    await qc.invalidateQueries({ queryKey: ME_KEY });
  await qc.invalidateQueries({ queryKey: USERS_KEY });
  return user;
}

define(
  "users.create",
  CreateUserRequestSchema,
  "Create a user",
  "Created user",
  "Creates an account",
  {
    email: "new@example.com",
    password: "example-password",
    displayName: "New User",
    role: "viewer",
  },
  ({ qc }, input) => updateUsers(qc, () => credentials(() => api.createUser(input))),
  admin,
);
define(
  "users.update",
  z.strictObject({ userId: z.uuid(), changes: UpdateUserRequestSchema }),
  "Update a user",
  "Updated user",
  "Updates role, status or account details; disabling ends sessions and revokes API tokens",
  { userId, changes: { role: "editor" } },
  ({ qc }, input) => updateUsers(qc, () => api.updateUser(input.userId, input.changes)),
  admin,
);
define(
  "users.resetPassword",
  ResetPasswordRequestSchema.extend({ userId: z.uuid() }),
  "Reset a password",
  "Updated user",
  "Sets a temporary password, ends the user's sessions and revokes their API tokens",
  { userId, password: "example-password" },
  ({ qc }, input) =>
    updateUsers(qc, () => credentials(() => api.resetPassword(input.userId, input.password))),
  admin,
);

define(
  "users.deletion",
  z.strictObject({ userId: z.uuid() }),
  "Read what a user owns before deleting them",
  "Counts of reports, folders, schedules, API tokens and share links",
  "Reads user administration",
  { userId },
  (_ctx, input) => api.userDeletion(input.userId),
  admin,
);
define(
  "users.delete",
  z.strictObject({ userId: z.uuid(), content: DeleteUserRequestSchema }),
  "Delete a user",
  "Pending decision",
  "Deletes the account after confirmation; their reports and schedules go to transferTo or are deleted",
  { userId, content: { content: "transfer", transferTo: "00000000-0000-4000-8000-000000000002" } },
  async ({ qc }, input) => {
    const [summary, users] = await Promise.all([api.userDeletion(input.userId), api.listUsers()]);
    const target = users.find((u) => u.id === input.userId);
    const to =
      input.content.content === "transfer"
        ? (users.find((u) => u.id === (input.content as { transferTo: string }).transferTo)
            ?.displayName ?? "the chosen user")
        : null;
    const workspace = getBrowserWorkspace();
    if (!workspace) throw new CommandError("context_unavailable", "The workspace ended.");
    return workspace.decisions.run(async (prompt) => {
      const choice = await askToDelete(
        prompt,
        `user:${input.userId}`,
        `Delete ${target?.displayName ?? "this user"}?`,
        deletionDetail(summary, to),
        "Delete user",
      );
      if (choice === "cancel") return { deleted: false };
      await api.deleteUser(input.userId, input.content);
      qc.removeQueries({ queryKey: [...USERS_KEY, input.userId] });
      await qc.invalidateQueries({ queryKey: USERS_KEY });
      return { deleted: true };
    });
  },
  admin,
);

// Any script in the page can call commands, so none creates a token or returns one.
define(
  "tokens.list",
  noInput,
  "List your API tokens",
  "Names, scopes, expiry and last use; never the tokens themselves",
  "Reads your API tokens",
  {},
  () => api.listTokens(),
  viewer,
);
define(
  "tokens.revoke",
  z.strictObject({ tokenId: z.uuid() }),
  "Revoke one of your API tokens",
  "No value",
  "Scripts using the token stop working at once",
  { tokenId: userId },
  async ({ qc, user }, { tokenId }) => {
    try {
      await api.revokeToken(tokenId);
    } finally {
      if (user) await qc.invalidateQueries({ queryKey: tokensKey(user.id) });
    }
  },
  viewer,
);
define(
  "users.tokens",
  z.strictObject({ userId: z.uuid() }),
  "List a user's API tokens",
  "Names, scopes, expiry and last use; never the tokens themselves",
  "Reads another user's API tokens",
  { userId },
  (_ctx, input) => api.listUserTokens(input.userId),
  admin,
);
define(
  "users.revokeToken",
  z.strictObject({ userId: z.uuid(), tokenId: z.uuid() }),
  "Revoke a user's API token",
  "No value",
  "Scripts using the token stop working at once",
  { userId, tokenId: userId },
  async ({ qc }, input) => {
    try {
      await api.revokeUserToken(input.userId, input.tokenId);
    } finally {
      await qc.invalidateQueries({ queryKey: userTokensKey(input.userId) });
      await qc.invalidateQueries({ queryKey: tokensKey(input.userId) });
    }
  },
  admin,
);

export function useSessionCommands() {
  const qc = useQueryClient();
  const user = useMe().data;
  const navigate = useNavigate();
  const { search } = useLocation();
  session.useBinding({
    qc,
    user,
    navigate,
    next: safeNext(new URLSearchParams(search).get("next")),
  });
}
