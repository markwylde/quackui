/** Images uploaded to a report (add-report-tabs-and-content D6). */
import {
  IMAGE_TYPES,
  type ImageType,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_SIDE,
  MAX_REPORT_IMAGE_BYTES,
  MAX_REPORT_IMAGES,
  type RenderPayload,
  type ReportDefinition,
  type ReportImage,
  type ReportProblem,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type Actor, requireReport } from "../access/index.ts";
import { type Ctx, errors, type Handler, HttpError, json } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";

/** Room for the multipart headers around a file. */
const MULTIPART_OVERHEAD = 64 * 1024;
const MB = 1024 * 1024;

const tooBig = () =>
  new HttpError(413, "image_too_large", `An image can be at most ${MAX_IMAGE_BYTES / MB} MB`);
const unsupported = () =>
  new HttpError(
    400,
    "unsupported_image",
    "Only PNG, JPEG and WebP images can be uploaded; this file isn't one",
  );

type Sniffed = { mime: ImageType; width: number; height: number };

const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n));

function png(b: Uint8Array, v: DataView): Sniffed | null {
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 33 || magic.some((x, i) => b[i] !== x) || ascii(b, 12, 4) !== "IHDR") return null;
  return { mime: "image/png", width: v.getUint32(16), height: v.getUint32(20) };
}

function jpeg(b: Uint8Array, v: DataView): Sniffed | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  for (let at = 2; at + 9 < b.length; ) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1] as number;
    // Fill bytes before a marker, and markers without a body.
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    // The image data starts before any frame header: not a picture we can size.
    if (marker === 0xda || marker === 0xd9) return null;
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame)
      return { mime: "image/jpeg", height: v.getUint16(at + 5), width: v.getUint16(at + 7) };
    at += 2 + v.getUint16(at + 2);
  }
  return null;
}

function webp(b: Uint8Array, v: DataView): Sniffed | null {
  if (b.length < 30 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const u24 = (at: number) =>
    (b[at] as number) | ((b[at + 1] as number) << 8) | ((b[at + 2] as number) << 16);
  const size = (width: number, height: number): Sniffed => ({ mime: "image/webp", width, height });
  switch (ascii(b, 12, 4)) {
    case "VP8X":
      return size(u24(24) + 1, u24(27) + 1);
    case "VP8L": {
      if (b[20] !== 0x2f) return null;
      const bits = v.getUint32(21, true);
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    case "VP8 ":
      if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
      return size(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
  }
  return null;
}

/** An image's type and size from its content; null for anything but PNG, JPEG or WebP. */
export function sniffImage(bytes: Uint8Array): Sniffed | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return png(bytes, view) ?? jpeg(bytes, view) ?? webp(bytes, view);
}

/** Reads a body of at most `limit` bytes, stopping as soon as it is larger. */
async function readLimited(req: Request, limit: number): Promise<Uint8Array> {
  if (Number(req.headers.get("content-length")) > limit) throw tooBig();
  if (!req.body) throw errors.badRequest("The upload has no body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw tooBig();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new Uint8Array(Buffer.concat(chunks));
}

async function uploadedFile(req: Request): Promise<Uint8Array> {
  const type = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\b/i.test(type))
    throw errors.badRequest("Upload the image as multipart/form-data");
  const body = await readLimited(req, MAX_IMAGE_BYTES + MULTIPART_OVERHEAD);
  let file: unknown;
  try {
    file = (
      await new Response(body as Uint8Array<ArrayBuffer>, {
        headers: { "content-type": type },
      }).formData()
    ).get("file");
  } catch {
    throw errors.badRequest("The upload isn't valid multipart/form-data");
  }
  if (!(file instanceof Blob)) throw errors.badRequest('The upload has no "file"');
  if (file.size > MAX_IMAGE_BYTES) throw tooBig();
  return new Uint8Array(await file.arrayBuffer());
}

/** The ids of the images a definition's blocks use. */
export const usedImages = (def: ReportDefinition): string[] => [
  ...new Set(def.blocks.flatMap((b) => (b.type === "image" && b.imageId ? [b.imageId] : []))),
];

/** Image blocks naming an image the report doesn't have (`reportId` null: a report being made). */
export async function imageProblems(
  sql: SQL,
  reportId: string | null,
  def: ReportDefinition,
): Promise<ReportProblem[]> {
  const ids = usedImages(def);
  if (!ids.length) return [];
  const rows: { id: string }[] = reportId
    ? await sql`SELECT id FROM report_images WHERE report_id = ${reportId} AND id IN ${sql(ids)}`
    : [];
  const have = new Set(rows.map((r) => r.id));
  return def.blocks.flatMap((b) =>
    b.type === "image" && b.imageId && !have.has(b.imageId)
      ? [
          {
            code: "unknown_image",
            message: `"${b.title || b.id}" names an image this report doesn't have`,
            blockId: b.id,
          },
        ]
      : [],
  );
}

/** The bytes of a definition's images, from its own report only, for the PDF renderer. */
export async function loadImages(
  sql: SQL,
  reportId: string,
  def: ReportDefinition,
): Promise<RenderPayload["assets"]> {
  const ids = usedImages(def);
  if (!ids.length) return {};
  const rows: { id: string; mime: string; bytes: Uint8Array }[] = await sql`
    SELECT id, mime, bytes FROM report_images WHERE report_id = ${reportId} AND id IN ${sql(ids)}`;
  return Object.fromEntries(
    rows.map((r) => [r.id, { type: r.mime, data: Buffer.from(r.bytes).toString("base64") }]),
  );
}

/** Gives a new report the images a definition copied into it uses, under their ids. */
export async function copyImages(sql: SQL, from: string, to: string, def: ReportDefinition) {
  const ids = usedImages(def);
  if (!ids.length) return;
  await sql`
    INSERT INTO report_images (report_id, id, mime, bytes, width, height, size, created_by)
    SELECT ${to}, id, mime, bytes, width, height, size, created_by FROM report_images
    WHERE report_id = ${from} AND id IN ${sql(ids)}`;
}

/** How long an image no definition names is kept, for unsaved drafts and undo. */
export const IMAGE_GRACE_HOURS = 24;

/** Deletes old images that neither their report, its retained runs nor its kept revisions use. */
export async function purgeImages(sql: SQL, graceHours = IMAGE_GRACE_HOURS): Promise<number> {
  const grace = `${graceHours} hours`;
  const reports: { id: string }[] = await sql`
    SELECT DISTINCT report_id AS id FROM report_images
    WHERE created_at < now() - ${grace}::interval`;
  let n = 0;
  for (const { id } of reports)
    n += await sql.begin(async (tx) => {
      // A save checks its images under the same lock.
      await tx`SELECT 1 FROM reports WHERE id = ${id} FOR UPDATE`;
      const gone = await tx`
        DELETE FROM report_images i
        WHERE i.report_id = ${id} AND i.created_at < now() - ${grace}::interval
          AND NOT EXISTS (
            SELECT 1 FROM (
              SELECT definition FROM reports WHERE id = ${id}
              UNION ALL SELECT definition FROM report_runs WHERE report_id = ${id}
              UNION ALL SELECT definition FROM report_revisions WHERE report_id = ${id}
            ) d
            WHERE strpos(d.definition::text, i.id::text) > 0)
        RETURNING i.id`;
      return gone.length;
    });
  return n;
}

function idParam(params: Record<string, string>, name: string, message: string): string {
  const id = params[name] ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(message);
  return id.toLowerCase();
}

export function imageRoutes(handler: Handler) {
  return {
    "/api/reports/:id/images": {
      POST: handler({ access: "editor" }, async (ctx: Ctx) => {
        const id = idParam(ctx.params, "id", "Report not found");
        const { sql } = ctx.deps;
        const a = ctx.user as Actor;
        await requireReport(sql, a, id, "edit");
        const bytes = await uploadedFile(ctx.req);
        const image = sniffImage(bytes);
        if (!image || !image.width || !image.height) throw unsupported();
        if (image.width > MAX_IMAGE_SIDE || image.height > MAX_IMAGE_SIDE)
          throw new HttpError(
            400,
            "image_dimensions",
            `An image can be at most ${MAX_IMAGE_SIDE} pixels wide and high; this one is ${image.width} × ${image.height}`,
          );
        const saved = await sql.begin(async (tx) => {
          // Uploads to one report wait for each other, so the limits hold.
          await tx`SELECT 1 FROM reports WHERE id = ${id} FOR UPDATE`;
          await requireReport(tx, a, id, "edit");
          // Images kept only for runs or past revisions don't count: those the report uses now
          // and recent uploads (not yet purgeable) do.
          const [used]: { n: number; bytes: number }[] = await tx`
            SELECT count(*)::int AS n, coalesce(sum(i.size), 0)::int AS bytes
            FROM report_images i
            WHERE i.report_id = ${id}
              AND (i.created_at >= now() - ${`${IMAGE_GRACE_HOURS} hours`}::interval
                OR EXISTS (SELECT 1 FROM reports r WHERE r.id = ${id}
                  AND strpos(r.definition::text, i.id::text) > 0))`;
          if ((used?.n ?? 0) >= MAX_REPORT_IMAGES)
            throw new HttpError(
              409,
              "image_quota",
              `A report can hold at most ${MAX_REPORT_IMAGES} images; unused ones are removed after a day`,
            );
          if ((used?.bytes ?? 0) + bytes.byteLength > MAX_REPORT_IMAGE_BYTES)
            throw new HttpError(
              409,
              "image_quota",
              `A report's images can take at most ${MAX_REPORT_IMAGE_BYTES / MB} MB together; unused ones are removed after a day`,
            );
          const [row]: { id: string }[] = await tx`
            INSERT INTO report_images (report_id, mime, bytes, width, height, size, created_by)
            VALUES (${id}, ${image.mime}, ${Buffer.from(bytes)}, ${image.width}, ${image.height},
                    ${bytes.byteLength}, ${a.id})
            RETURNING id`;
          return row as { id: string };
        });
        const out: ReportImage = { id: saved.id, ...image, size: bytes.byteLength };
        return json({ image: out }, { status: 201 });
      }),
    },
    "/api/reports/:id/images/:imageId": {
      GET: handler({ access: "viewer" }, async (ctx: Ctx) => {
        const id = idParam(ctx.params, "id", "Report not found");
        const imageId = idParam(ctx.params, "imageId", "Image not found");
        const { sql } = ctx.deps;
        await requireReport(sql, ctx.user as Actor, id, "view");
        const [row]: { mime: string; bytes: Uint8Array }[] = await sql`
          SELECT mime, bytes FROM report_images WHERE report_id = ${id} AND id = ${imageId}`;
        if (!row || !(IMAGE_TYPES as readonly string[]).includes(row.mime))
          throw errors.notFound("Image not found");
        return new Response(Buffer.from(row.bytes), {
          headers: {
            "content-type": row.mime,
            "content-disposition": "inline",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            // An image never changes under its id; only the signed-in user's browser may keep it.
            "cache-control": "private, max-age=300",
          },
        });
      }),
    },
  };
}
