import { z } from "zod";
import { AcknowledgeOverlapSchema } from "./overlap.ts";

/** A caller's effective access to a folder or report. */
export const PERMISSIONS = ["view", "edit"] as const;
export const PermissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof PermissionSchema>;

/** A grant on a shared folder. */
export const GRANT_LEVELS = ["view", "edit"] as const;
export const GrantLevelSchema = z.enum(GRANT_LEVELS);
export type GrantLevel = z.infer<typeof GrantLevelSchema>;

/** How deep a folder tree may go, counting its root. */
export const FOLDER_MAX_DEPTH = 10;

/** The name every private root folder shows. */
export const MY_REPORTS = "My reports";

/** The name of the built-in group that every user belongs to. */
export const EVERYONE = "Everyone";

const Name = z.string().trim().min(1).max(200);

// Groups

export const GroupSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  builtin: z.boolean(),
  /** Explicit members; Everyone has none and matches every user. */
  memberCount: z.number().int(),
  /** How many models give this group a row rule (deleting the group removes them). */
  rowRuleCount: z.number().int().optional(),
  /** Single sign-on sets this group's memberships at each sign-in (QUACKUI_OIDC_GROUP_MAP). */
  ssoMapped: z.boolean().optional(),
  createdAt: z.string(),
});
export type Group = z.infer<typeof GroupSchema>;

export const GroupMemberSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  role: z.enum(["admin", "editor", "viewer"]),
  disabled: z.boolean(),
  /** Single sign-on gave or confirmed this membership. */
  ssoManaged: z.boolean().optional(),
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const GroupListResponseSchema = z.object({ groups: z.array(GroupSchema) });
export type GroupListResponse = z.infer<typeof GroupListResponseSchema>;

export const GroupDetailResponseSchema = z.object({
  group: GroupSchema,
  members: z.array(GroupMemberSchema),
});
export type GroupDetailResponse = z.infer<typeof GroupDetailResponseSchema>;

export const GroupRequestSchema = z.object({ name: Name });
export type GroupRequest = z.infer<typeof GroupRequestSchema>;

export const GroupMemberRequestSchema = z.object({ userId: z.uuid() });
export type GroupMemberRequest = z.infer<typeof GroupMemberRequestSchema>;

// Folders

const Person = z.object({ id: z.string(), displayName: z.string() });

export const FolderSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** The parent, or null at the top and when the caller cannot see the parent. */
  parentId: z.uuid().nullable(),
  /** Private folders belong to one user's My reports tree. */
  kind: z.enum(["shared", "private"]),
  /** For private folders: whose My reports this is. */
  owner: Person.extend({ disabled: z.boolean() }).nullable(),
  /** The caller's effective access. */
  permission: PermissionSchema,
  /** Whether the caller may rename or delete this folder. */
  canManage: z.boolean(),
  /** Whether the caller may create a subfolder here. */
  canCreate: z.boolean(),
  /** Reports in this folder the caller can view. */
  reportCount: z.number().int(),
});
export type Folder = z.infer<typeof FolderSchema>;

export const FolderListResponseSchema = z.object({ folders: z.array(FolderSchema) });
export type FolderListResponse = z.infer<typeof FolderListResponseSchema>;

export const FolderResponseSchema = z.object({ folder: FolderSchema });
export type FolderResponse = z.infer<typeof FolderResponseSchema>;

export const CreateFolderRequestSchema = z.object({
  name: Name,
  parentId: z.uuid().nullable().optional(),
});
export type CreateFolderRequest = z.infer<typeof CreateFolderRequestSchema>;

export const UpdateFolderRequestSchema = z
  .object({ name: Name.optional(), parentId: z.uuid().nullable().optional() })
  .refine((v) => v.name !== undefined || v.parentId !== undefined, {
    message: "Provide name or parentId",
  });
export type UpdateFolderRequest = z.infer<typeof UpdateFolderRequestSchema>;

/** Admin listing of every user's My reports. */
export const PrivateFolderSchema = z.object({
  folder: FolderSchema,
  owner: Person.extend({ email: z.string(), disabled: z.boolean() }),
  /** All reports in the tree, including subfolders. */
  reportCount: z.number().int(),
});
export type PrivateFolder = z.infer<typeof PrivateFolderSchema>;

export const PrivateFolderListResponseSchema = z.object({
  folders: z.array(PrivateFolderSchema),
});
export type PrivateFolderListResponse = z.infer<typeof PrivateFolderListResponseSchema>;

// Grants

export const FolderGrantSchema = z.object({
  groupId: z.uuid(),
  groupName: z.string(),
  builtin: z.boolean(),
  level: GrantLevelSchema,
});
export type FolderGrant = z.infer<typeof FolderGrantSchema>;

export const InheritedGrantSchema = FolderGrantSchema.extend({
  from: z.object({ id: z.uuid(), name: z.string() }),
});
export type InheritedGrant = z.infer<typeof InheritedGrantSchema>;

export const FolderGrantsResponseSchema = z.object({
  grants: z.array(FolderGrantSchema),
  inherited: z.array(InheritedGrantSchema),
});
export type FolderGrantsResponse = z.infer<typeof FolderGrantsResponseSchema>;

export const PutFolderGrantsRequestSchema = z.object({
  grants: z
    .array(z.object({ groupId: z.uuid(), level: GrantLevelSchema }))
    .max(500)
    .refine((gs) => new Set(gs.map((g) => g.groupId.toLowerCase())).size === gs.length, {
      message: "A group can have only one grant",
    }),
});
export type PutFolderGrantsRequest = z.infer<typeof PutFolderGrantsRequestSchema>;

export const ModelGrantSchema = z.object({
  groupId: z.uuid(),
  groupName: z.string(),
  builtin: z.boolean(),
});
export type ModelGrant = z.infer<typeof ModelGrantSchema>;

export const ModelGrantsResponseSchema = z.object({ grants: z.array(ModelGrantSchema) });
export type ModelGrantsResponse = z.infer<typeof ModelGrantsResponseSchema>;

export const PutModelGrantsRequestSchema = z.object({
  groupIds: z
    .array(z.uuid())
    .max(500)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
      message: "A group can be listed only once",
    }),
  acknowledgeOverlap: AcknowledgeOverlapSchema.optional(),
});
export type PutModelGrantsRequest = z.infer<typeof PutModelGrantsRequestSchema>;

// Reports

export const MoveReportRequestSchema = z.object({ folderId: z.uuid() });
export type MoveReportRequest = z.infer<typeof MoveReportRequestSchema>;

export const DuplicateReportRequestSchema = z.object({ folderId: z.uuid().optional() });
export type DuplicateReportRequest = z.infer<typeof DuplicateReportRequestSchema>;
