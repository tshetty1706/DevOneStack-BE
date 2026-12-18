import Item from '../models/Item.js';
import uploadToCloudinary from '../utils/uploadToCloudinary.js';
import { safeDeleteCloudinaryAsset, inferResourceType } from '../utils/cloudinaryCleanup.js';
import { validateFileSignature } from '../config/multer.js';
import axios from 'axios';
import cloudinary from '../config/cloudinary.js';
import {
  verifySpaceOwnership,
  verifySpaceViewAccess,
  updateSpaceResourceCount,
  logUserHistory,
  parseTags,
  sendError,
} from '../utils/spaceHelpers.js';

// GET /api/spaces/:spaceId/docs
export const listDocs = async (req, res) => {
  try {
    const { spaceId } = req.params;
    const { lastId, tag } = req.query;

    const space = await verifySpaceViewAccess(spaceId, req.user);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const filter = { spaceId, type: { $in: ['doc', 'image'] } };
    if (lastId) filter._id = { $gt: lastId };
    if (tag) filter.tags = tag.toLowerCase().trim();

    const items = await Item.find(filter)
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    const docs = items.map(i => ({
      _id: i._id,
      title: i.title,
      type: i.docType || i.type,
      url: i.url,
      cloudinaryPublicId: i.cloudinaryPublicId,
      cloudinaryUrl: i.cloudinaryUrl,
      format: i.format,
      fileSize: i.fileSize,
      width: i.width,
      height: i.height,
      caption: i.caption,
      tags: i.tags,
      isPinned: i.isPinned,
      folderId: i.folderId,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
    }));

    res.json({ docs, hasMore: items.length === 50 });
  } catch (err) {
    sendError(res, err, 'Failed to load docs');
  }
};

// POST /api/spaces/:spaceId/docs/url
export const addUrlDoc = async (req, res) => {
  try {
    const { title, url, caption, tags, folderId } = req.body;
    const { spaceId } = req.params;

    const space = await verifySpaceOwnership(spaceId, req.user._id);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const item = await Item.create({
      owner: req.user._id,
      spaceId,
      folderId: folderId || null,
      title: title.trim(),
      type: 'doc',
      docType: 'url',
      url: url.trim(),
      caption: caption?.trim() || '',
      tags: parseTags(tags),
    });

    await updateSpaceResourceCount(spaceId, 'docsCount', 1);

    await logUserHistory(
      req.user._id,
      'created_doc',
      `Added url doc "${item.title}"`,
      { spaceId, docId: item._id }
    );

    res.status(201).json({
      doc: {
        _id: item._id,
        title: item.title,
        type: 'url',
        url: item.url,
        caption: item.caption,
        tags: item.tags,
        isPinned: item.isPinned,
        folderId: item.folderId,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      }
    });
  } catch (err) {
    sendError(res, err);
  }
};

// POST /api/spaces/:spaceId/docs/upload
export const uploadDoc = async (req, res) => {
  let uploadedCloudinaryPublicId = null;
  let uploadedResourceType = 'image';

  try {
    const { spaceId } = req.params;
    const { title, caption, tags, folderId } = req.body;
    const file = req.file;

    if (!file) return res.status(400).json({ error: 'No file provided' });

    const sigCheck = validateFileSignature(file.buffer, file.mimetype, file.originalname);
    if (!sigCheck.valid) {
      return res.status(400).json({ error: sigCheck.error });
    }

    const space = await verifySpaceOwnership(spaceId, req.user._id);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const isPdf = file.mimetype === 'application/pdf' || file.originalname?.toLowerCase().endsWith('.pdf');
    const isImage = file.mimetype?.startsWith('image/') || /\.(jpe?g|png|webp|gif|svg|bmp)$/i.test(file.originalname || '');
    const resourceType = isPdf ? 'raw' : 'image';
    uploadedResourceType = resourceType;

    let parsedTags = tags;
    if (typeof tags === 'string') {
      try { parsedTags = JSON.parse(tags); } catch { parsedTags = []; }
    }

    const fileExt = file.originalname.substring(file.originalname.lastIndexOf('.')) || (isPdf ? '.pdf' : '.jpg');
    const cleanOrigName = file.originalname.substring(0, file.originalname.lastIndexOf('.'))
      .replace(/[^a-zA-Z0-9]/g, '_') || 'doc';
    const customPublicId = isPdf
      ? `${cleanOrigName}-${Date.now()}${fileExt}`
      : `${cleanOrigName}-${Date.now()}`;

    const cloudinaryResult = await uploadToCloudinary(file.buffer, {
      folder: `devonestack/${req.user._id}/${spaceId}`,
      resource_type: resourceType,
      public_id: customPublicId,
    });
    if (!cloudinaryResult?.secure_url && !cloudinaryResult?.url) {
      return res.status(500).json({ error: "Failed to upload file to cloud storage." });
    }
    uploadedCloudinaryPublicId = cloudinaryResult.public_id;

    const item = await Item.create({
      owner: req.user._id,
      spaceId,
      folderId: (folderId && folderId !== 'root') ? folderId : null,
      title: title?.trim() || file.originalname,
      type: isPdf ? 'doc' : (isImage ? 'image' : 'doc'),
      docType: isPdf ? 'pdf' : (isImage ? 'image' : 'doc'),
      cloudinaryPublicId: cloudinaryResult.public_id || '',
      cloudinaryUrl: cloudinaryResult.secure_url || cloudinaryResult.url || '',
      format: cloudinaryResult.format || (isPdf ? 'pdf' : fileExt.replace('.', '')),
      fileSize: cloudinaryResult.bytes || file.size,
      width: cloudinaryResult.width || null,
      height: cloudinaryResult.height || null,
      localPath: '',
      caption: caption?.trim() || '',
      tags: parseTags(parsedTags),
    });

    await updateSpaceResourceCount(spaceId, isPdf ? 'docsCount' : 'imagesCount', 1);

    await logUserHistory(
      req.user._id,
      'created_doc',
      `Uploaded doc "${item.title}"`,
      { spaceId, docId: item._id }
    );

    res.status(201).json({
      doc: {
        _id: item._id,
        title: item.title,
        type: item.docType,
        cloudinaryUrl: item.cloudinaryUrl,
        cloudinaryPublicId: item.cloudinaryPublicId,
        format: item.format,
        fileSize: item.fileSize,
        caption: item.caption,
        tags: item.tags,
        isPinned: item.isPinned,
        folderId: item.folderId,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      },
      item
    });
  } catch (err) {
    if (uploadedCloudinaryPublicId) {
      await safeDeleteCloudinaryAsset(uploadedCloudinaryPublicId, uploadedResourceType);
    }
    sendError(res, err);
  }
};

// GET /api/spaces/:spaceId/docs/:docId/file
export const getDocFile = async (req, res) => {
  try {
    const { spaceId, docId } = req.params;

    const space = await verifySpaceViewAccess(spaceId, req.user);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const item = await Item.findOne({ _id: docId, spaceId });
    if (!item) return res.status(404).json({ error: 'Not found' });

    const isPdf =
      item.docType === 'pdf' ||
      item.type === 'pdf' ||
      item.format === 'pdf' ||
      (item.title && item.title.toLowerCase().endsWith('.pdf')) ||
      (item.cloudinaryUrl && item.cloudinaryUrl.toLowerCase().includes('.pdf')) ||
      (item.cloudinaryPublicId && item.cloudinaryPublicId.toLowerCase().includes('.pdf')) ||
      (item.url && item.url.toLowerCase().includes('.pdf'));

    // Stream PDF directly from Cloudinary without local disk caching
    if (isPdf && (item.cloudinaryUrl || item.cloudinaryPublicId)) {
      const fetchUrls = [];

      if (item.cloudinaryPublicId) {
        const cleanPublicId = item.cloudinaryPublicId.replace(/\.pdf$/i, '');
        try {
          const privateRaw = cloudinary.utils.private_download_url(cleanPublicId, 'pdf', {
            resource_type: 'raw',
          });
          if (privateRaw) fetchUrls.push(privateRaw);
        } catch (e) {}

        try {
          const privateImage = cloudinary.utils.private_download_url(cleanPublicId, 'pdf', {
            resource_type: 'image',
          });
          if (privateImage) fetchUrls.push(privateImage);
        } catch (e) {}

        try {
          const signedRaw = cloudinary.url(item.cloudinaryPublicId, {
            resource_type: 'raw',
            sign_url: true,
            secure: true,
          });
          if (signedRaw) fetchUrls.push(signedRaw);
        } catch (e) {}
      }

      if (item.cloudinaryUrl) {
        fetchUrls.push(item.cloudinaryUrl);
      }

      for (const targetUrl of fetchUrls) {
        try {
          const response = await axios.get(targetUrl, {
            responseType: 'stream',
            timeout: 30000,
          });

          if (response.status === 200) {
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(item.title || 'document')}.pdf"`);
            res.setHeader('Cache-Control', 'public, max-age=86400');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            return response.data.pipe(res);
          }
        } catch (streamErr) {
          // Try next candidate
        }
      }

      if (item.cloudinaryUrl) return res.redirect(item.cloudinaryUrl);
    }

    if (item.cloudinaryUrl) {
      return res.redirect(item.cloudinaryUrl);
    }

    if (item.url) {
      return res.redirect(item.url);
    }

    return res.status(404).json({ error: 'No file found' });
  } catch (err) {
    console.error('getDocFile error:', err);
    if (!res.headersSent) sendError(res, err);
  }
};

// PATCH /api/spaces/:spaceId/docs/:docId
export const updateDoc = async (req, res) => {
  let newCloudinaryPublicId = null;
  let newResourceType = 'image';

  try {
    const { title, caption, tags, isPinned, folderId } = req.body;
    const { spaceId, docId } = req.params;
    const file = req.file;

    const space = await verifySpaceOwnership(spaceId, req.user._id);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const item = await Item.findOne({ _id: docId, spaceId });
    if (!item) return res.status(404).json({ error: 'Not found' });

    const previousPublicId = item.cloudinaryPublicId;
    const previousResourceType = inferResourceType(item);

    if (file) {
      const sigCheck = validateFileSignature(file.buffer, file.mimetype, file.originalname);
      if (!sigCheck.valid) {
        return res.status(400).json({ error: sigCheck.error });
      }

      const isPdf = sigCheck.kind === 'pdf';
      newResourceType = isPdf ? 'raw' : 'image';

      const fileExt = file.originalname.substring(file.originalname.lastIndexOf('.')) || (isPdf ? '.pdf' : '.jpg');
      const cleanOrigName = file.originalname.substring(0, file.originalname.lastIndexOf('.'))
        .replace(/[^a-zA-Z0-9]/g, '_') || 'doc';
      const customPublicId = isPdf
        ? `${cleanOrigName}-${Date.now()}${fileExt}`
        : `${cleanOrigName}-${Date.now()}`;

      const cloudinaryResult = await uploadToCloudinary(file.buffer, {
        folder: `devonestack/${req.user._id}/${spaceId}`,
        resource_type: newResourceType,
        public_id: customPublicId,
      });

      if (!cloudinaryResult?.secure_url && !cloudinaryResult?.url) {
        return res.status(500).json({ error: 'Failed to upload replacement file to cloud storage.' });
      }

      newCloudinaryPublicId = cloudinaryResult.public_id;
      item.type = isPdf ? 'doc' : 'image';
      item.docType = isPdf ? 'pdf' : 'image';
      item.cloudinaryPublicId = cloudinaryResult.public_id || '';
      item.cloudinaryUrl = cloudinaryResult.secure_url || cloudinaryResult.url || '';
      item.format = cloudinaryResult.format || (isPdf ? 'pdf' : fileExt.replace('.', ''));
      item.fileSize = cloudinaryResult.bytes || file.size;
      item.width = cloudinaryResult.width || null;
      item.height = cloudinaryResult.height || null;
      item.localPath = '';
    }

    if (title !== undefined) item.title = title.trim();
    if (caption !== undefined) item.caption = caption.trim();
    if (tags !== undefined) item.tags = parseTags(tags);
    if (isPinned !== undefined) item.isPinned = isPinned;
    if (folderId !== undefined) item.folderId = (folderId && folderId !== 'root') ? folderId : null;

    await item.save();

    if (file && previousPublicId && previousPublicId !== newCloudinaryPublicId) {
      await safeDeleteCloudinaryAsset(previousPublicId, previousResourceType);
    }

    res.json({
      doc: {
        _id: item._id,
        title: item.title,
        type: item.docType || item.type,
        cloudinaryUrl: item.cloudinaryUrl,
        cloudinaryPublicId: item.cloudinaryPublicId,
        format: item.format,
        fileSize: item.fileSize,
        caption: item.caption,
        tags: item.tags,
        isPinned: item.isPinned,
        folderId: item.folderId,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      }
    });
  } catch (err) {
    if (newCloudinaryPublicId) {
      await safeDeleteCloudinaryAsset(newCloudinaryPublicId, newResourceType);
    }
    sendError(res, err);
  }
};

// DELETE /api/spaces/:spaceId/docs/:docId
export const deleteDoc = async (req, res) => {
  try {
    const { spaceId, docId } = req.params;

    const space = await verifySpaceOwnership(spaceId, req.user._id);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const item = await Item.findOneAndDelete({
      _id: docId,
      spaceId,
    });
    if (!item) return res.status(404).json({ error: 'Not found' });

    if (item.cloudinaryPublicId) {
      await safeDeleteCloudinaryAsset(item.cloudinaryPublicId, inferResourceType(item));
    }

    await updateSpaceResourceCount(item.spaceId, item.type === 'image' ? 'imagesCount' : 'docsCount', -1);

    res.json({ message: 'Deleted' });
  } catch (err) {
    sendError(res, err);
  }
};

// GET /api/spaces/:spaceId/docs/search?q=
export const searchDocs = async (req, res) => {
  try {
    const { q } = req.query;
    const { spaceId } = req.params;

    const space = await verifySpaceViewAccess(spaceId, req.user);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const items = await Item.find({
      spaceId,
      type: { $in: ['doc', 'image'] },
      $or: [
        { title: { $regex: q, $options: 'i' } },
        { caption: { $regex: q, $options: 'i' } },
        { tags: { $regex: q, $options: 'i' } },
      ]
    }).limit(20).lean();

    res.json({ docs: items, count: items.length });
  } catch (err) {
    sendError(res, err);
  }
};
