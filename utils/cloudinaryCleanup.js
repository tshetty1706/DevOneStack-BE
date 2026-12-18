import deleteFromCloudinary from "./deleteFromCloudinary.js";
import PendingCloudinaryDeletion from "../models/PendingCloudinaryDeletion.js";
import Item from "../models/Item.js";
import Doc from "../models/Doc.js";
import Space from "../models/Space.js";
import User from "../models/User.js";

/**
 * Checks if a Cloudinary publicId is still referenced by any active MongoDB document.
 */
export async function isAssetStillReferenced(publicId) {
  if (!publicId) return false;
  const [itemRef, docRef, spaceRef, userRef] = await Promise.all([
    Item.exists({ cloudinaryPublicId: publicId }),
    Doc.exists({ cloudinaryPublicId: publicId }),
    Space.exists({ thumbnailPublicId: publicId }),
    User.exists({ avatarPublicId: publicId }),
  ]);
  return Boolean(itemRef || docRef || spaceRef || userRef);
}

/**
 * Infers Cloudinary resource_type from item/doc metadata.
 */
export function inferResourceType(docOrItem) {
  if (!docOrItem) return "image";
  if (docOrItem.resourceType) return docOrItem.resourceType;
  const fmt = (docOrItem.format || "").toLowerCase();
  if (fmt === "pdf" || docOrItem.docType === "pdf") return "raw";
  return "image";
}

/**
 * Safely deletes a single Cloudinary asset.
 * - Skips if still referenced in MongoDB.
 * - Treats 'ok' and 'not found' as success.
 * - Queues a PendingCloudinaryDeletion record on failure for idempotent retry.
 */
export async function safeDeleteCloudinaryAsset(publicId, resourceType = "image", deliveryType = "upload") {
  if (!publicId || typeof publicId !== "string") return { skipped: true, reason: "missing_public_id" };

  try {
    const referenced = await isAssetStillReferenced(publicId);
    if (referenced) {
      return { skipped: true, reason: "still_referenced" };
    }

    const res = await deleteFromCloudinary(publicId, resourceType, { type: deliveryType });
    const result = res?.result;
    if (result === "ok" || result === "not found") {
      await PendingCloudinaryDeletion.deleteOne({ publicId }).catch(() => {});
      return { deleted: true, result };
    }

    throw new Error(`Unexpected Cloudinary destroy result: ${result || "unknown"}`);
  } catch (err) {
    console.error(`Cloudinary cleanup failed for ${publicId}:`, err.message);
    await PendingCloudinaryDeletion.findOneAndUpdate(
      { publicId },
      {
        $set: {
          resourceType,
          deliveryType,
          lastError: err.message || "Unknown error",
          nextRetryAt: new Date(Date.now() + 5 * 60 * 1000),
        },
        $inc: { attempts: 1 },
      },
      { upsert: true, new: true }
    ).catch(() => {});
    return { deleted: false, queuedForRetry: true, error: err.message };
  }
}

/**
 * Retries pending Cloudinary deletions that are due.
 */
export async function retryPendingCloudinaryDeletions(limit = 25) {
  const due = await PendingCloudinaryDeletion.find({
    nextRetryAt: { $lte: new Date() },
  })
    .limit(limit)
    .lean();

  const results = [];
  for (const record of due) {
    const r = await safeDeleteCloudinaryAsset(record.publicId, record.resourceType, record.deliveryType);
    results.push({ publicId: record.publicId, ...r });
  }
  return results;
}
