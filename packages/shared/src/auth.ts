import { z } from "zod";

export const ROLES = ["admin", "editor", "viewer"] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const PASSWORD_MIN_LENGTH = 8;
export const PasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(1024);

export const EmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(320));

/** Error code (403) for a session that must change its password before anything else. */
export const PASSWORD_CHANGE_REQUIRED = "password_change_required";

export const UserSchema = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string(),
  role: RoleSchema,
  disabled: z.boolean(),
  /** The password must be changed. For the signed-in user: this session can do nothing else first. */
  mustChangePassword: z.boolean(),
  /** False for accounts created by single sign-on until an admin sets a password. */
  hasPassword: z.boolean(),
  /** Linked to the configured single sign-on provider. */
  ssoLinked: z.boolean(),
  createdAt: z.string(),
});
export type User = z.infer<typeof UserSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const MeResponseSchema = z.object({ user: UserSchema });
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const ChangePasswordRequestSchema = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: PasswordSchema,
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    path: ["newPassword"],
    message: "The new password must be different from the current one",
  });
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

export const ForgotPasswordRequestSchema = z.object({ email: EmailSchema });
export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequestSchema>;

/** Reset a forgotten password with the token of an emailed link. */
export const ResetByLinkRequestSchema = z.object({
  token: z.string().min(1).max(200),
  newPassword: PasswordSchema,
});
export type ResetByLinkRequest = z.infer<typeof ResetByLinkRequestSchema>;

/** Error code (400) for a link that is unknown, used, expired or overtaken. */
export const INVALID_RESET_LINK = "invalid_reset_link";

/** Sign-in methods the login page offers. */
export const AuthOptionsResponseSchema = z.object({
  /** "admins" when password sign-in is limited to admins. */
  password: z.enum(["all", "admins"]),
  sso: z.object({ label: z.string() }).nullable(),
  /** Whether a forgotten password can be reset by email. */
  passwordReset: z.boolean().default(false),
});
export type AuthOptionsResponse = z.infer<typeof AuthOptionsResponseSchema>;

export const OidcLinkRequestSchema = z.object({ currentPassword: z.string().min(1).max(1024) });
export type OidcLinkRequest = z.infer<typeof OidcLinkRequestSchema>;

/** Where the browser goes next to link at the provider. */
export const OidcLinkResponseSchema = z.object({ url: z.string() });
export type OidcLinkResponse = z.infer<typeof OidcLinkResponseSchema>;

/**
 * Outcomes of a single sign-on callback, sent as `/login?error=<code>` (sign-in) or
 * `/account?sso=<code>` (linking). Provider text is never shown.
 */
export const SSO_ERROR_MESSAGES = {
  failed: "Single sign-on failed. Try again.",
  unavailable: "Single sign-on is unavailable right now. Try again later.",
  refused:
    "This account can’t sign in with single sign-on. Existing users can sign in with a password and link single sign-on from Account.",
  unverified:
    "Your identity provider didn’t confirm your email address, so QuackUI can’t sign you in.",
  domain: "Your email address isn’t in a domain allowed to sign in to QuackUI.",
  link_conflict:
    "That single sign-on identity belongs to another account, or this account is already linked to a different one.",
} as const;
export type SsoErrorCode = keyof typeof SSO_ERROR_MESSAGES;
export const isSsoErrorCode = (v: string | null): v is SsoErrorCode =>
  v !== null && Object.hasOwn(SSO_ERROR_MESSAGES, v);
