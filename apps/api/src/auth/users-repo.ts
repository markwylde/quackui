import type { Role, User } from "@quackui/shared";

export type UserRow = {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  password_hash: string;
  disabled_at: Date | null;
  must_change_password: boolean;
  auth_epoch: number;
  created_at: Date;
};

export function toUser(r: UserRow): User {
  return {
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    role: r.role,
    disabled: r.disabled_at !== null,
    mustChangePassword: r.must_change_password,
    createdAt: new Date(r.created_at).toISOString(),
  };
}
