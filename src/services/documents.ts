import mongoose, { Types } from "mongoose";
import type { Readable } from "node:stream";
import { badRequest } from "../utils/errors";

/**
 * Identity documents (Aadhaar, selfies) are stored in MongoDB GridFS, not on a
 * public URL or local disk: they're shared by every API instance, backed up with
 * the database, and only ever streamed to authenticated admins.
 */
const BUCKET = "providerDocs";

function bucket() {
  const db = mongoose.connection.db;
  if (!db) throw new Error("MongoDB is not connected");
  return new mongoose.mongo.GridFSBucket(db, { bucketName: BUCKET });
}

/** Trust the file's bytes, not the browser-supplied MIME type or name. */
export function sniffImageType(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

export type StoredDocument = { fileId: Types.ObjectId; contentType: string; size: number; uploadedAt: Date };

export async function storeImage(buf: Buffer, label: string, meta: Record<string, string>): Promise<StoredDocument> {
  const contentType = sniffImageType(buf);
  if (!contentType) throw badRequest(`${label} must be a JPG, PNG or WebP photo`);
  const upload = bucket().openUploadStream(`${meta.kind ?? "doc"}-${Date.now()}`, { metadata: { ...meta, contentType } });
  await new Promise<void>((resolve, reject) => {
    upload.once("finish", () => resolve());
    upload.once("error", reject);
    upload.end(buf);
  });
  return { fileId: upload.id as Types.ObjectId, contentType, size: buf.length, uploadedAt: new Date() };
}

export function openImage(fileId: Types.ObjectId): Readable {
  return bucket().openDownloadStream(fileId);
}

/** Best effort: a leftover file is harmless, a failed request because of cleanup is not. */
export async function deleteImages(fileIds: Types.ObjectId[]): Promise<void> {
  const b = bucket();
  await Promise.all(fileIds.map((id) => b.delete(id).catch(() => undefined)));
}
