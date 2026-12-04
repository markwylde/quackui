import { z } from "zod";
import { EmailSchema, PasswordSchema, RoleSchema, UserSchema } from "./auth.ts";

export const UserListResponseSchema = z.object({ users: z.array(UserSchema) });
export type UserListResponse = z.infer<typeof UserListResponseSchema>;

export const CreateUserRequestSchema = z.object({
  email: EmailSchema,
  displayName: z.string().trim().min(1).max(200),
  role: RoleSchema,
  password: PasswordSchema,
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

export const UpdateUserRequestSchema = z
  .object({ role: RoleSchema.optional(), disabled: z.boolean().optional() })
  .refine((v) => v.role !== undefined || v.disabled !== undefined, {
    message: "Provide role or disabled",
  });
export type UpdateUserRequest = z.infer<typeof UpdateUserRequestSchema>;

export const ResetPasswordRequestSchema = z.object({ password: PasswordSchema });
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequestSchema>;

export const UserResponseSchema = z.object({ user: UserSchema });
export type UserResponse = z.infer<typeof UserResponseSchema>;

/** Deleting a user: their content goes to another user or is deleted with them (delete-users). */
export const DeleteUserRequestSchema = z.discriminatedUnion("content", [
  z.object({ content: z.literal("transfer"), transferTo: z.uuid() }),
  z.object({ content: z.literal("delete") }),
]);
export type DeleteUserRequest = z.infer<typeof DeleteUserRequestSchema>;

/** What a user owns, shown before deleting them. */
export const UserDeletionSummarySchema = z.object({
  reports: z.number().int(),
  folders: z.number().int(),
  schedules: z.number().int(),
  apiTokens: z.number().int(),
  shareLinks: z.number().int(),
});
export type UserDeletionSummary = z.infer<typeof UserDeletionSummarySchema>;
