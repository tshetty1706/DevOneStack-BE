import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import Item from '../models/Item.js';
import uploadToCloudinary from '../utils/uploadToCloudinary.js';
import { validateFileSignature } from '../config/multer.js';

/**
 * Idempotent migration script:
 * Finds Item records with `localPath` set, uploads any unmigrated local PDF/image
 * to Cloudinary, updates MongoDB, verifies the update, and only then removes
 * the local file.
 */
export async function migrateLocalDocsToCloudinary({
  dryRun = false,
  baseDir = process.cwd(),
} = {}) {
  const stats = {
    scanned: 0,
    migrated: 0,
    alreadyMigratedCleaned: 0,
    skippedMissingFile: 0,
    failedUpload: 0,
    failedDbUpdate: 0,
  };

  const items = await Item.find({
    localPath: { $exists: true, $nin: ['', null] },
    type: { $in: ['doc', 'image'] },
  });

  stats.scanned = items.length;

  for (const item of items) {
    const absPath = path.isAbsolute(item.localPath)
      ? item.localPath
      : path.join(baseDir, item.localPath);

    if (!fs.existsSync(absPath)) {
      stats.skippedMissingFile += 1;
      continue;
    }

    // Already has a valid Cloudinary reference -> just clean up local cache if not dryRun
    if (item.cloudinaryPublicId && item.cloudinaryUrl) {
      if (!dryRun) {
        item.localPath = '';
        await item.save();
        await fs.promises.unlink(absPath);
      }
      stats.alreadyMigratedCleaned += 1;
      continue;
    }

    const buffer = await fs.promises.readFile(absPath);
    const ext = path.extname(absPath).toLowerCase();
    const isPdf = item.docType === 'pdf' || ext === '.pdf';
    const mime = isPdf ? 'application/pdf' : `image/${ext.replace('.', '') || 'png'}`;

    const sigCheck = validateFileSignature(buffer, mime, path.basename(absPath));
    if (!sigCheck.valid) {
      stats.failedUpload += 1;
      continue;
    }

    if (dryRun) {
      stats.migrated += 1;
      continue;
    }

    const resourceType = sigCheck.kind === 'pdf' ? 'raw' : 'image';
    let uploadResult;
    try {
      uploadResult = await uploadToCloudinary(buffer, {
        folder: `devonestack/${item.owner}/${item.spaceId}`,
        resource_type: resourceType,
        public_id: `${path.basename(absPath, ext).replace(/[^a-zA-Z0-9]/g, '_')}-${Date.now()}${isPdf ? '.pdf' : ''}`,
      });
      if (!uploadResult?.public_id || (!uploadResult?.secure_url && !uploadResult?.url)) {
        throw new Error('Incomplete Cloudinary response');
      }
    } catch (err) {
      console.error(`[Migration] Upload failed for item ${item._id}:`, err.message);
      stats.failedUpload += 1;
      continue; // Retain local file
    }

    try {
      item.cloudinaryPublicId = uploadResult.public_id;
      item.cloudinaryUrl = uploadResult.secure_url || uploadResult.url;
      item.format = uploadResult.format || (isPdf ? 'pdf' : ext.replace('.', ''));
      item.fileSize = uploadResult.bytes || buffer.length;
      item.width = uploadResult.width || item.width || null;
      item.height = uploadResult.height || item.height || null;
      item.localPath = '';
      await item.save();

      const verified = await Item.findById(item._id).lean();
      if (!verified?.cloudinaryPublicId || !verified?.cloudinaryUrl) {
        throw new Error('Verification read failed');
      }
    } catch (err) {
      console.error(`[Migration] DB update failed for item ${item._id}:`, err.message);
      stats.failedDbUpdate += 1;
      continue; // Retain local file
    }

    await fs.promises.unlink(absPath);
    stats.migrated += 1;
  }

  return stats;
}

if (process.argv[1] && process.argv[1].endsWith('migrateLocalDocsToCloudinary.js')) {
  const dryRun = process.argv.includes('--dry-run');
  const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error('MONGO_URI / MONGODB_URI is required');
    process.exit(1);
  }
  mongoose
    .connect(mongoUri)
    .then(async () => {
      const stats = await migrateLocalDocsToCloudinary({ dryRun });
      console.log('Migration complete:', JSON.stringify(stats, null, 2));
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch((err) => {
      console.error('Migration error:', err);
      process.exit(1);
    });
}
