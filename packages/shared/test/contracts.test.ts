import { expect, test } from "bun:test";
import {
  CreateUserRequestSchema,
  LoginRequestSchema,
  PasswordSchema,
  UpdateUserRequestSchema,
} from "../src/index.ts";

test("passwords need at least 8 characters", () => {
  expect(PasswordSchema.safeParse("1234567").success).toBe(false);
  expect(PasswordSchema.safeParse("12345678").success).toBe(true);
});

test("create-user normalises email and validates role", () => {
  const ok = CreateUserRequestSchema.parse({
    email: "  Ana@Example.COM ",
    displayName: " Ana ",
    role: "editor",
    password: "password-1",
  });
  expect(ok.email).toBe("ana@example.com");
  expect(ok.displayName).toBe("Ana");
  expect(CreateUserRequestSchema.safeParse({ ...ok, role: "owner" }).success).toBe(false);
  expect(CreateUserRequestSchema.safeParse({ ...ok, email: "nope" }).success).toBe(false);
});

test("update-user needs role or disabled", () => {
  expect(UpdateUserRequestSchema.safeParse({}).success).toBe(false);
  expect(UpdateUserRequestSchema.safeParse({ disabled: true }).success).toBe(true);
});

test("login requires both fields", () => {
  expect(LoginRequestSchema.safeParse({ email: "a@b.io" }).success).toBe(false);
});
