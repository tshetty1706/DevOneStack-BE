import crypto from "crypto";
import Space from "../models/Space.js";
import StarredStack from "../models/StarredStack.js";
import Notification from "../models/Notification.js";
import User from "../models/User.js";
import InboxItem from "../models/InboxItem.js";
import History from "../models/History.js";
import Learning from "../models/Learning.js";
import Snippet from "../models/Snippet.js";
import SnippetContent from "../models/SnippetContent.js";
import Doc from "../models/Doc.js";
import Repo from "../models/Repo.js";
import Prompt from "../models/Prompt.js";
import Folder from "../models/Folder.js";
import Item from "../models/Item.js";
import SpaceView from "../models/SpaceView.js";
import deleteFromCloudinary from "../utils/deleteFromCloudinary.js";
import { safeDeleteCloudinaryAsset, inferResourceType } from "../utils/cloudinaryCleanup.js";
import uploadToCloudinary from "../utils/uploadToCloudinary.js";
import { logUserHistory } from "../utils/spaceHelpers.js";
import { can } from "../utils/authorization.js";
import { scanForSecrets } from "../utils/secretScanner.js";
import { createInboxNotification } from "../utils/notificationService.js";

/**
 * GET /api/spaces
 * List spaces with proper authorization and visibility filtering.
 */
export const getSpaces = async (req, res) => {
  try {
    const ownerId = req.user._id;
    const { tab, visibility } = req.query;

    let query = {};

    if (tab === 'starred') {
      query = {
        starredBy: ownerId,
        $or: [
          { visibility: 'public' },
          { owner: ownerId },
          { 'collaborators.user': ownerId }
        ]
      };
    } else if (tab === 'archived') {
      query = { owner: ownerId, isArchived: true };
    } else if (tab === 'shared') {
      // Spaces where user is an active collaborator (and not the owner)
      query = { owner: { $ne: ownerId }, 'collaborators.user': ownerId };
    } else if (tab === 'mine') {
      query = { owner: ownerId, isArchived: { $ne: true } };
    } else {
      // 'all' or default -> strictly user's owned spaces and active collaborated spaces (no starred spaces)
      query = {
        $or: [
          { owner: ownerId },
          { 'collaborators.user': ownerId }
        ]
      };
    }

    if (visibility && ['public', 'private'].includes(visibility)) {
      query.visibility = visibility;
    }

    const spaces = await Space.find(query)
      .populate('owner', 'username displayName avatarUrl')
      .sort({ isPinned: -1, updatedAt: -1 })
      .lean();

    return res.json(spaces);
  } catch (err) {
    console.error("getSpaces error:", err);
    return res.status(500).json({ error: "Something went wrong on our end. Try again shortly." });
  }
};

/**
 * GET /api/spaces/:id
 * Fetch a single space. Returns 404 if unauthorized or private.
 */
export const getSpace = async (req, res) => {
  try {
    const { id } = req.params;
    const space = await Space.findById(id)
      .populate('owner', 'username displayName avatarUrl')
      .populate('collaborators.user', 'username displayName avatarUrl')
      .lean();

    if (!space) {
      return res.status(404).json({ error: "Space not found" });
    }

    // Check central authorization
    if (!can(req.user, 'view', space)) {
      return res.status(403).json({
        error: "You do not have access to this private Space.",
        code: "PRIVATE_SPACE_ACCESS_DENIED",
        spaceName: space.name,
      });
    }

    // Track daily view deduplication for public spaces (exclude owner)
    if (space.visibility === 'public') {
      const isOwner = req.user?._id && space.owner?._id && req.user._id.toString() === space.owner._id.toString();
      if (!isOwner) {
        const viewerKey = req.user?._id ? req.user._id.toString() : (req.ip || 'guest');
        const viewDate = new Date().toISOString().slice(0, 10);
        try {
          const viewRecord = await SpaceView.create({ space: id, viewerKey, viewDate });
          if (viewRecord) {
            await Space.findByIdAndUpdate(id, { $inc: { viewsCount: 1 } });
            space.viewsCount = (space.viewsCount || 0) + 1;
          }
        } catch (dupErr) {
          // Already viewed today, ignored
        }
      }
    }

    // Lineage & Attribution: preserve clonedFrom metadata (informational only)
    if (space.clonedFrom?.spaceId) {
      const originalOwnerName = space.clonedFrom.originalOwnerName || space.clonedFrom.originalOwnerUsername || 'Unknown';
      const spaceOwnerName = space.owner?.displayName || space.owner?.username || 'Unknown';
      space.clonedAttribution = {
        label: `Original Space Owner: ${originalOwnerName}`,
        originalOwnerName,
        originalOwnerUsername: space.clonedFrom.originalOwnerUsername || '',
        spaceOwnerName,
      };
    }

    // Attach authoritative role and permission flags
    const isSpaceOwner = Boolean(req.user?._id && space.owner?._id && req.user._id.toString() === space.owner._id.toString());
    const userCollab = space.collaborators?.find(c => {
      const cId = c.user?._id ? c.user._id.toString() : c.user?.toString();
      return cId && req.user?._id && cId === req.user._id.toString();
    });
    const collabRole = userCollab?.role;
    space.currentUserRole = isSpaceOwner ? 'owner' : (collabRole || 'visitor');
    space.isOwner = isSpaceOwner;
    space.canEdit = isSpaceOwner || collabRole === 'edit';
    space.canManage = isSpaceOwner;

    return res.json(space);
  } catch (err) {
    console.error("getSpace error:", err);
    return res.status(500).json({ error: "Something went wrong on our end. Try again shortly." });
  }
};

/**
 * POST /api/spaces
 * Create a new space (starts private by default, public/private enum only).
 */
export const createSpace = async (req, res) => {
  try {
    const { name, description, tool, thumbnail, visibility, tags, iconKey, template, enabledModules, readme, allowCloning } = req.body;

    const trimmedName = (name || '').trim();
    if (!trimmedName) {
      return res.status(400).json({ error: "Space name is required" });
    }
    if (trimmedName.length > 80) {
      return res.status(400).json({ error: "Space name must be 80 characters or less" });
    }

    const trimmedDescription = (description || '').trim();
    if (trimmedDescription.length > 500) {
      return res.status(400).json({ error: "Description must be 500 characters or less" });
    }

    // Strict 2-state visibility
    const finalVisibility = visibility === 'public' ? 'public' : 'private';

    if (finalVisibility === 'public') {
      const scanResult = scanForSecrets({ name: trimmedName, description: trimmedDescription, readme });
      if (scanResult.hasSecrets) {
        return res.status(400).json({
          error: `Potential secrets detected (${scanResult.findings.join(', ')}). Please remove credentials before creating a public Space.`
        });
      }
    }

    let parsedTags = [];
    if (Array.isArray(tags)) {
      parsedTags = tags.map(t => typeof t === 'string' ? t.trim() : '').filter(Boolean);
    } else if (typeof tags === 'string') {
      parsedTags = tags.split(',').map(t => t.trim()).filter(Boolean);
    }

    let finalModules = ['overview', 'explorer'];
    if (Array.isArray(enabledModules) && enabledModules.length > 0) {
      const sanitized = enabledModules.map(m => typeof m === 'string' ? m.trim().toLowerCase() : '').filter(Boolean);
      finalModules = ['overview', 'explorer', ...sanitized.filter(m => m !== 'overview' && m !== 'explorer')];
    } else {
      finalModules = ['overview', 'explorer', 'notes', 'learnings', 'snippets', 'docs'];
    }

    const space = await Space.create({
      owner: req.user._id,
      name: trimmedName,
      description: trimmedDescription,
      tool: (tool || '').trim(),
      thumbnail: (thumbnail || '').trim(),
      visibility: finalVisibility,
      allowCloning: allowCloning !== false,
      icon: iconKey || 'ri-folder-line',
      iconKey: iconKey || 'ri-folder-line',
      tags: parsedTags,
      template: (template || 'blank').trim(),
      enabledModules: finalModules,
      readme: typeof readme === 'string' ? readme : '',
      starsCount: 0,
      viewsCount: 0,
      sharesCount: 0,
      contributorsCount: 1,
      progress: 0,
      docsCount: 0,
      notesCount: 0,
      learningsCount: 0,
      snippetsCount: 0,
      reposCount: 0,
      promptsCount: 0,
      communitiesCount: 0
    });

    const populatedSpace = await Space.findById(space._id).populate('owner', 'username displayName avatarUrl');

    await History.create({
      owner: req.user._id,
      action: 'created_space',
      label: `Created space "${trimmedName}"`,
      meta: { spaceId: space._id, spaceName: trimmedName, tags: parsedTags },
    });

    return res.status(201).json(populatedSpace);
  } catch (err) {
    console.error("createSpace error:", err);
    return res.status(500).json({ error: "Something went wrong on our end. Try again shortly." });
  }
};

/**
 * PATCH /api/spaces/:id
 * Update a space with secret scanning on visibility changes and strict clone permission enforcement.
 */
export const updateSpace = async (req, res) => {
  try {
    const { id } = req.params;
    const existingSpace = await Space.findById(id);

    if (!existingSpace) {
      return res.status(404).json({ error: "Space not found" });
    }

    const bodyKeys = Object.keys(req.body || {});
    const isReadmeOnlyUpdate = bodyKeys.length > 0 && bodyKeys.every((k) => k === 'readme');
    if (isReadmeOnlyUpdate) {
      if (!can(req.user, 'edit_items', existingSpace)) {
        return res.status(403).json({ error: "You do not have permission to edit this Space's README" });
      }
    } else if (!can(req.user, 'manage_space', existingSpace)) {
      return res.status(404).json({ error: "Space not found" });
    }

    const {
      name,
      description,
      tool,
      thumbnail,
      visibility,
      tags,
      iconKey,
      isPinned,
      isArchived,
      template,
      enabledModules,
      readme,
      allowCloning,
      requestLinkEnabled,
      requestDescription,
      regenerateRequestToken
    } = req.body;

    const update = {};

    if (name !== undefined) {
      const trimmed = name.trim();
      if (!trimmed) return res.status(400).json({ error: "Space name cannot be empty" });
      update.name = trimmed;
    }
    if (description !== undefined) {
      update.description = description.trim();
    }
    if (tool !== undefined) {
      update.tool = tool.trim();
    }
    if (thumbnail !== undefined) {
      update.thumbnail = thumbnail.trim();
    }
    if (allowCloning !== undefined) {
      update.allowCloning = Boolean(allowCloning);
    }
    if (requestDescription !== undefined) {
      update.requestDescription = String(requestDescription).trim();
    }

    let plaintextToken = null;

    // Request link token management with clone permission enforcement
    if (requestLinkEnabled !== undefined) {
      if (Boolean(requestLinkEnabled) && !can(req.user, 'enable_request_link', existingSpace)) {
        return res.status(403).json({ error: "Further cloning is disabled for this cloned Space." });
      }
      update.requestLinkEnabled = Boolean(requestLinkEnabled);
      if (update.requestLinkEnabled && (!existingSpace.requestLinkToken || regenerateRequestToken)) {
        plaintextToken = crypto.randomBytes(16).toString('hex');
        update.requestLinkToken = crypto.createHash('sha256').update(plaintextToken).digest('hex');
      }
    } else if (regenerateRequestToken) {
      if (!can(req.user, 'enable_request_link', existingSpace)) {
        return res.status(403).json({ error: "Further cloning is disabled for this cloned Space." });
      }
      plaintextToken = crypto.randomBytes(16).toString('hex');
      update.requestLinkToken = crypto.createHash('sha256').update(plaintextToken).digest('hex');
    }

    // Visibility update & Secret Scanning & Clone Permission enforcement
    if (visibility !== undefined && ['public', 'private'].includes(visibility)) {
      if (visibility === 'public') {
        if (!can(req.user, 'publish', existingSpace)) {
          return res.status(403).json({ error: "Publishing is disabled for this cloned Space. It must remain private." });
        }

        if (existingSpace.visibility !== 'public') {
          // Scan space metadata and all items
          const items = await Item.find({ spaceId: id }).select('title content preview codeExample url').lean();
          const scanPayload = {
            name: update.name || existingSpace.name,
            description: update.description || existingSpace.description,
            readme: readme !== undefined ? readme : existingSpace.readme,
            items
          };
          const scanResult = scanForSecrets(scanPayload);
          if (scanResult.hasSecrets) {
            return res.status(400).json({
              error: `Cannot make Space public: potential secrets or credentials detected (${scanResult.findings.join(', ')}). Please remove sensitive data first.`
            });
          }
        }
      }
      update.visibility = visibility;
    }

    if (isPinned !== undefined) {
      update.isPinned = Boolean(isPinned);
    }
    if (isArchived !== undefined) {
      update.isArchived = Boolean(isArchived);
    }
    if (template !== undefined) {
      update.template = typeof template === 'string' ? template.trim() : 'blank';
    }
    if (enabledModules !== undefined) {
      const sanitized = Array.isArray(enabledModules)
        ? enabledModules.map(m => typeof m === 'string' ? m.trim().toLowerCase() : '').filter(Boolean)
        : [];
      update.enabledModules = ['overview', 'explorer', ...sanitized.filter(m => m !== 'overview' && m !== 'explorer')];
    }
    if (readme !== undefined) {
      update.readme = typeof readme === 'string' ? readme : '';
    }

    if (iconKey !== undefined) {
      update.iconKey = iconKey;
      update.icon = iconKey;
    }

    if (tags !== undefined) {
      update.tags = Array.isArray(tags)
        ? tags.map(t => typeof t === 'string' ? t.trim() : '').filter(Boolean)
        : (typeof tags === 'string' ? tags.split(',').map(t => t.trim()).filter(Boolean) : []);
    }

    if (visibility !== undefined) {
      if (!can(req.user._id, 'change_visibility', existingSpace)) {
        return res.status(403).json({ error: 'You are not allowed to change visibility for this Space' });
      }
      if (visibility === 'private') {
        update.clonePermissions = {
          allowCloning: false,
          allowPublishing: false,
          allowCollaborators: false,
          allowOthersToClone: false,
        };
      }
    }

    if (req.body.clonePermissions !== undefined) {
      if (!can(req.user._id, 'manage_clone_permissions', existingSpace)) {
        return res.status(403).json({ error: 'Clone permissions cannot be modified for this Space' });
      }
      const effectiveVisibility = visibility !== undefined ? visibility : existingSpace.visibility;
      const cp = req.body.clonePermissions || {};
      const allowCloning = Boolean(cp.allowCloning);
      if (allowCloning && effectiveVisibility !== 'public') {
        return res.status(400).json({ error: 'Your Space must be Public to allow cloning.' });
      }
      update.clonePermissions = {
        allowCloning: effectiveVisibility === 'public' ? allowCloning : false,
        allowPublishing: effectiveVisibility === 'public' && allowCloning ? Boolean(cp.allowPublishing) : false,
        allowCollaborators: effectiveVisibility === 'public' && allowCloning ? Boolean(cp.allowCollaborators) : false,
        allowOthersToClone: effectiveVisibility === 'public' && allowCloning ? Boolean(cp.allowOthersToClone) : false,
      };
    }

    const space = await Space.findByIdAndUpdate(
      id,
      update,
      { new: true, runValidators: true }
    ).populate('owner', 'username displayName avatarUrl');

    if (readme !== undefined) {
      await logUserHistory(req.user._id, 'updated_readme', `Updated Space README`, { spaceId: id });
    } else if (visibility !== undefined) {
      await logUserHistory(req.user._id, 'updated_visibility', `Changed visibility to ${visibility}`, { spaceId: id });
    } else {
      await logUserHistory(req.user._id, 'updated_space', `Updated Space "${space.name}"`, { spaceId: id });
    }

    const spaceObj = space.toObject ? space.toObject() : space;
    if (plaintextToken) {
      spaceObj.requestLinkToken = plaintextToken;
    }

    return res.json(spaceObj);
  } catch (err) {
    console.error("updateSpace error:", err);
    return res.status(500).json({ error: "Something went wrong on our end. Try again shortly." });
  }
};

/**
 * POST /api/spaces/:spaceId/request-link
 */
export const toggleRequestLink = async (req, res) => {
  try {
    const spaceId = req.params.spaceId || req.params.id;
    const { enabled, description } = req.body;
    const space = await Space.findById(spaceId);
    if (!space) return res.status(404).json({ error: "Space not found" });

    if (!can(req.user, 'manage_space', space)) {
      return res.status(404).json({ error: "Space not found" });
    }

    if (enabled && !can(req.user, 'enable_request_link', space)) {
      return res.status(403).json({ error: "Further cloning is disabled for this cloned Space." });
    }

    let plaintextToken = null;
    const update = {
      requestLinkEnabled: Boolean(enabled),
      ...(description !== undefined ? { requestDescription: String(description).trim() } : {})
    };

    if (update.requestLinkEnabled && !space.requestLinkToken) {
      plaintextToken = crypto.randomBytes(16).toString('hex');
      update.requestLinkToken = crypto.createHash('sha256').update(plaintextToken).digest('hex');
    }

    const updated = await Space.findByIdAndUpdate(spaceId, update, { new: true });
    return res.json({
      requestLinkEnabled: updated.requestLinkEnabled,
      requestLinkToken: plaintextToken || (space.requestLinkToken ? 'active' : null),
      requestDescription: updated.requestDescription
    });
  } catch (err) {
    console.error("toggleRequestLink error:", err);
    return res.status(500).json({ error: "Failed to update request link settings." });
  }
};

/**
 * POST /api/spaces/:spaceId/request-link/regenerate
 */
export const regenerateRequestLink = async (req, res) => {
  try {
    const spaceId = req.params.spaceId || req.params.id;
    const space = await Space.findById(spaceId);
    if (!space) return res.status(404).json({ error: "Space not found" });

    if (!can(req.user, 'manage_space', space)) {
      return res.status(404).json({ error: "Space not found" });
    }

    if (!can(req.user, 'enable_request_link', space)) {
      return res.status(403).json({ error: "Further cloning is disabled for this cloned Space." });
    }

    const plaintextToken = crypto.randomBytes(16).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(plaintextToken).digest('hex');

    await Space.findByIdAndUpdate(spaceId, {
      requestLinkToken: hashedToken,
      requestLinkEnabled: true
    });

    return res.json({
      requestLinkEnabled: true,
      requestLinkToken: plaintextToken
    });
  } catch (err) {
    console.error("regenerateRequestLink error:", err);
    return res.status(500).json({ error: "Failed to regenerate request link." });
  }
};


/**
 * POST /api/spaces/:id/star
 * Toggle star on public spaces only.
 */
export const toggleStarSpace = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user._id;

    const space = await Space.findById(id);
    if (!space) {
      return res.status(404).json({ error: "Space not found" });
    }

    // Only public spaces can be starred by any logged-in user; private spaces only by owner or authorized collaborators
    if (!can(req.user, 'star', space)) {
      return res.status(403).json({ error: "You do not have permission to star this private Space." });
    }

    // Check current starred state (owners are allowed to star their own spaces)
    const isStarred = space.starredBy && space.starredBy.some(s => s.toString() === userId.toString());

    let updatedSpace;
    if (isStarred) {
      updatedSpace = await Space.findByIdAndUpdate(
        id,
        {
          $pull: { starredBy: userId },
          $inc: { starsCount: -1 }
        },
        { new: true }
      ).populate('owner', 'username displayName avatarUrl');

      // Remove from all of this user's Starred Stacks on global un-star
      await StarredStack.updateMany(
        { owner: userId },
        { $pull: { spaces: space._id } }
      );
    } else {
      updatedSpace = await Space.findByIdAndUpdate(
        id,
        {
          $addToSet: { starredBy: userId },
          $inc: { starsCount: 1 }
        },
        { new: true }
      ).populate('owner', 'username displayName avatarUrl');

      // Dispatch notification to Space owner (skip self-notification)
      if (space.owner.toString() !== userId.toString()) {
        await createInboxNotification({
          recipient: space.owner,
          sender: userId,
          type: 'notification',
          category: 'space_starred',
          data: {
            spaceId: space._id,
            spaceName: space.name,
            text: `starred your Space "${space.name}"`
          }
        });
      }
    }

    if (updatedSpace.starsCount < 0) {
      updatedSpace.starsCount = 0;
      await updatedSpace.save();
    }

    const responseObj = updatedSpace.toObject ? updatedSpace.toObject() : updatedSpace;
    responseObj.isStarred = !isStarred;
    responseObj.message = isStarred ? 'Removed from Starred' : 'Space starred';

    return res.json(responseObj);
  } catch (err) {
    console.error("toggleStarSpace error:", err);
    return res.status(500).json({ error: "Something went wrong on our end. Try again shortly." });
  }
};

/**
 * DELETE /api/spaces/:id
 * Delete space and clean up items and Cloudinary assets.
 */
export const deleteSpace = async (req, res) => {
  try {
    const { id: spaceId } = req.params;
    const owner = req.user._id;

    const space = await Space.findOne({ _id: spaceId, owner });
    if (!space) {
      return res.status(404).json({ error: "Space not found" });
    }

    const [cloudinaryItems, cloudinaryDocs] = await Promise.all([
      Item.find({
        spaceId,
        cloudinaryPublicId: { $exists: true, $ne: '' }
      }).select('cloudinaryPublicId docType type format').lean(),
      Doc.find({
        spaceId,
        cloudinaryPublicId: { $exists: true, $ne: '' }
      }).select('cloudinaryPublicId docType format').lean(),
    ]);

    await Space.findByIdAndDelete(spaceId);

    await Promise.all([
      Folder.deleteMany({ spaceId }),
      Item.deleteMany({ spaceId }),
      Doc.deleteMany({ spaceId }).catch(() => {}),
      Learning.deleteMany({ spaceId }).catch(() => {}),
      Snippet.deleteMany({ spaceId }).catch(() => {}),
      Repo.deleteMany({ spaceId }).catch(() => {}),
      Prompt.deleteMany({ spaceId }).catch(() => {}),
      History.deleteMany({ 'meta.spaceId': spaceId }).catch(() => {}),
    ]);

    // Safe Cloudinary asset cleanup with retryable failure tracking
    const assetsToClean = [
      ...cloudinaryItems.map(item => ({ publicId: item.cloudinaryPublicId, resourceType: inferResourceType(item) })),
      ...cloudinaryDocs.map(doc => ({ publicId: doc.cloudinaryPublicId, resourceType: inferResourceType(doc) })),
    ];
    if (space.thumbnailPublicId) {
      assetsToClean.push({ publicId: space.thumbnailPublicId, resourceType: 'image' });
    }

    if (assetsToClean.length > 0) {
      Promise.allSettled(
        assetsToClean.map(a => safeDeleteCloudinaryAsset(a.publicId, a.resourceType))
      ).catch(err => console.error('Cloudinary background cleanup error:', err));
    }

    return res.json({ message: "Space deleted successfully" });
  } catch (err) {
    console.error("deleteSpace error:", err);
    return res.status(500).json({ error: "Something went wrong on our end. Try again shortly." });
  }
};

/**
 * PATCH /api/spaces/:spaceId/recount
 */
export const recountSpace = async (req, res) => {
  try {
    const { spaceId } = req.params;
    const owner = req.user._id;

    const space = await Space.findOne({ _id: spaceId, owner });
    if (!space) return res.status(404).json({ error: 'Not found' });

    const [docsCount, notesCount, learningsCount, snippetsCount, reposCount, promptsCount, communitiesCount, imagesCount] =
      await Promise.all([
        Item.countDocuments({ spaceId, type: { $in: ['doc', 'image'] } }),
        Item.countDocuments({ spaceId, type: 'note' }),
        Item.countDocuments({ spaceId, type: 'learning' }),
        Item.countDocuments({ spaceId, type: 'snippet' }),
        Item.countDocuments({ spaceId, type: 'repo' }),
        Item.countDocuments({ spaceId, type: 'prompt' }),
        Item.countDocuments({ spaceId, type: 'community' }),
        Item.countDocuments({ spaceId, type: 'image' }),
      ]);

    const updated = await Space.findOneAndUpdate(
      { _id: spaceId, owner },
      {
        $set: {
          docsCount, notesCount, learningsCount, snippetsCount, reposCount, promptsCount, communitiesCount,
          updatedAt: new Date()
        }
      },
      { new: true }
    );

    return res.json({
      message: 'Counts repaired',
      counts: { docsCount, notesCount, learningsCount, snippetsCount, reposCount, promptsCount, communitiesCount }
    });
  } catch (err) {
    console.error("recountSpace error:", err);
    return res.status(500).json({ error: err.message });
  }
};

/**
 * POST /api/spaces/upload-thumbnail
 */
export const uploadSpaceThumbnail = async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: "Please select an image file to upload." });
    }

    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedMimeTypes.includes(file.mimetype)) {
      return res.status(400).json({ error: "Only image files (JPEG, PNG, WEBP, GIF) are supported." });
    }

    if (file.size > 10 * 1024 * 1024) {
      return res.status(400).json({ error: "Thumbnail file size cannot exceed 10MB." });
    }

    const rawName = file.originalname || 'thumbnail';
    const lastDot = rawName.lastIndexOf('.');
    const baseName = lastDot > 0 ? rawName.substring(0, lastDot) : rawName;
    const cleanOrigName = baseName.replace(/[^a-zA-Z0-9]/g, '_');
    const customPublicId = `thumb-${cleanOrigName}-${Date.now()}`;

    let cloudinaryResult;
    try {
      cloudinaryResult = await uploadToCloudinary(file.buffer, {
        folder: `devonestack/thumbnails/${req.user._id}`,
        public_id: customPublicId,
        resource_type: 'image',
        type: 'upload',
        access_mode: 'public',
      });
    } catch (uploadErr) {
      console.error("Cloudinary thumbnail upload failed:", uploadErr);
      return res.status(500).json({ error: "Unable to upload thumbnail. Please try again." });
    }

    return res.status(200).json({
      url: cloudinaryResult.secure_url || cloudinaryResult.url,
      publicId: cloudinaryResult.public_id,
      width: cloudinaryResult.width,
      height: cloudinaryResult.height,
      format: cloudinaryResult.format,
      bytes: cloudinaryResult.bytes,
    });
  } catch (err) {
    console.error("uploadSpaceThumbnail error:", err);
    return res.status(500).json({ error: "Unable to upload thumbnail. Please try again." });
  }
};

/**
 * GET /api/spaces/users/search?username=...&spaceId=...
 * Strictly searches by unique User ID (username) only. Never searches by email or full name.
 * When username is empty, returns previously shared-with users from spaces owned by req.user.
 */
export const searchUsersByUniqueId = async (req, res) => {
  try {
    const rawQuery = (req.query.username || '').trim().replace(/^@/, '');
    const { spaceId } = req.query;
    const currentUserId = req.user._id.toString();

    let excludedIds = new Set([currentUserId]);
    if (spaceId) {
      const space = await Space.findById(spaceId).select('owner collaborators').lean();
      if (space) {
        if (space.owner) excludedIds.add(space.owner.toString());
        (space.collaborators || []).forEach((c) => {
          if (c.user) excludedIds.add(c.user.toString());
        });
      }
    }

    if (!rawQuery) {
      const ownedSpaces = await Space.find({ owner: req.user._id })
        .select('_id collaborators')
        .populate('collaborators.user', 'username displayName avatarUrl')
        .lean();

      const ownedSpaceIds = ownedSpaces.map((sp) => sp._id.toString());

      const pastNotifications = await Notification.find({
        $or: [
          { sender: req.user._id, type: 'invitation' },
          { sender: req.user._id, 'data.spaceId': { $in: ownedSpaceIds } },
          { recipient: req.user._id, 'data.spaceId': { $in: ownedSpaceIds } },
        ],
      })
        .select('sender recipient')
        .populate('sender', 'username displayName avatarUrl')
        .populate('recipient', 'username displayName avatarUrl')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();

      const seen = new Map();
      const addCandidate = (u) => {
        if (!u || !u._id) return;
        const uid = u._id.toString();
        if (excludedIds.has(uid) || seen.has(uid)) return;
        seen.set(uid, {
          _id: u._id,
          username: u.username,
          displayName: u.displayName || u.username,
          avatarUrl: u.avatarUrl || '',
        });
      };

      for (const sp of ownedSpaces) {
        for (const c of sp.collaborators || []) {
          addCandidate(c.user);
        }
      }
      for (const n of pastNotifications) {
        if (n.recipient && n.recipient._id.toString() !== currentUserId) {
          addCandidate(n.recipient);
        }
        if (n.sender && n.sender._id.toString() !== currentUserId) {
          addCandidate(n.sender);
        }
      }
      return res.json({ users: Array.from(seen.values()).slice(0, 10) });
    }

    if (!/^[a-zA-Z0-9_.-]{1,40}$/.test(rawQuery)) {
      return res.json({ users: [], exactMatch: true, notFound: true });
    }

    const escaped = rawQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const user = await User.findOne({
      username: { $regex: `^${escaped}$`, $options: 'i' },
      _id: { $nin: Array.from(excludedIds) },
    })
      .select('username displayName avatarUrl')
      .lean();

    if (!user) {
      return res.json({ users: [], exactMatch: true, notFound: true });
    }

    return res.json({
      users: [{
        _id: user._id,
        username: user.username,
        displayName: user.displayName || user.username,
        avatarUrl: user.avatarUrl || '',
      }],
      exactMatch: true,
      notFound: false,
    });
  } catch (err) {
    console.error('searchUsersByUniqueId error:', err);
    return res.status(500).json({ error: 'Failed to search users' });
  }
};

/**
 * GET /api/spaces/:id/collaborators
 */
export const getCollaborators = async (req, res) => {
  try {
    const space = await Space.findById(req.params.id)
      .populate('owner', 'username displayName avatarUrl')
      .populate('collaborators.user', 'username displayName avatarUrl')
      .lean();

    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (!can(req.user._id, 'view', space)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    let invitations = [];
    if (can(req.user._id, 'manage_collaborators', space)) {
      const inviteDocs = await Notification.find({
        type: 'request',
        'data.kind': 'collaborator_invite',
        'data.spaceId': space._id.toString(),
        'data.status': { $in: ['pending', 'rejected'] },
      })
        .populate('recipient', 'username displayName avatarUrl')
        .sort({ createdAt: -1 })
        .lean();

      invitations = inviteDocs
        .filter((d) => d.recipient)
        .map((d) => ({
          _id: d._id,
          user: d.recipient,
          role: d.data?.role || 'view',
          status: d.data?.status || 'pending',
          createdAt: d.createdAt,
        }));
    }

    return res.json({
      owner: space.owner,
      collaborators: (space.collaborators || []).map((c) => ({
        user: c.user,
        role: c.role,
        addedAt: c.addedAt,
      })),
      invitations,
    });
  } catch (err) {
    console.error('getCollaborators error:', err);
    return res.status(500).json({ error: 'Failed to load collaborators' });
  }
};

/**
 * POST /api/spaces/:id/collaborators
 * Body: { username, role: 'edit' | 'view' }
 */
export const addCollaborator = async (req, res) => {
  try {
    const { username, role = 'view' } = req.body;
    if (!['edit', 'view'].includes(role)) {
      return res.status(400).json({ error: 'Role must be edit or view' });
    }

    const cleanUsername = (username || '').trim().replace(/^@/, '');
    if (!cleanUsername || !/^[a-zA-Z0-9_.-]{1,40}$/.test(cleanUsername)) {
      return res.status(400).json({ error: 'Valid User ID is required' });
    }

    const space = await Space.findById(req.params.id);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    if (!can(req.user._id, 'manage_collaborators', space)) {
      return res.status(403).json({ error: 'You are not allowed to manage collaborators for this Space' });
    }

    const targetUser = await User.findOne({
      username: { $regex: `^${cleanUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
    }).select('username displayName avatarUrl');

    if (!targetUser) {
      return res.status(404).json({ error: `No user found with User ID "${cleanUsername}"` });
    }

    if (targetUser._id.toString() === space.owner.toString()) {
      return res.status(400).json({ error: 'Space owner already has full access' });
    }

    const MAX_ACTIVE_CONTRIBUTORS = 5;
    if ((space.collaborators || []).length >= MAX_ACTIVE_CONTRIBUTORS) {
      return res.status(400).json({
        error: 'Your Space can have up to 5 active contributors. Remove an existing contributor to invite someone new.',
      });
    }

    const alreadyAdded = (space.collaborators || []).some(
      (c) => c.user.toString() === targetUser._id.toString()
    );
    if (alreadyAdded) {
      return res.status(400).json({ error: 'User is already a collaborator on this Space' });
    }

    const existingPending = await Notification.findOne({
      recipient: targetUser._id,
      type: 'request',
      'data.kind': 'collaborator_invite',
      'data.spaceId': space._id.toString(),
      'data.status': 'pending',
    }).lean();

    if (existingPending) {
      return res.status(400).json({ error: 'An invitation is already pending for this user' });
    }

    const ownerName = req.user.displayName || req.user.username || 'Space Owner';
    const inviteNotif = await createInboxNotification({
      recipient: targetUser._id,
      sender: req.user._id,
      type: 'request',
      category: 'general',
      data: {
        kind: 'collaborator_invite',
        spaceId: space._id.toString(),
        spaceName: space.name,
        role,
        status: 'pending',
        ownerName,
        ownerUsername: req.user.username,
        ownerAvatar: req.user.avatarUrl || '',
      },
    });

    await logUserHistory(
      req.user._id,
      'invited_collaborator',
      `Invited @${targetUser.username} as ${role} to "${space.name}"`,
      { spaceId: space._id, targetUserId: targetUser._id }
    );

    return res.status(201).json({
      pendingRequest: {
        _id: inviteNotif._id,
        user: targetUser,
        role,
        status: 'pending',
        createdAt: inviteNotif.createdAt,
      },
    });
  } catch (err) {
    console.error('addCollaborator error:', err);
    return res.status(500).json({ error: 'Failed to add collaborator' });
  }
};

/**
 * PATCH /api/spaces/:id/collaborators/:userId
 * Body: { role: 'edit' | 'view' }
 */
export const updateCollaboratorRole = async (req, res) => {
  try {
    const { role } = req.body;
    if (!['edit', 'view'].includes(role)) {
      return res.status(400).json({ error: 'Role must be edit or view' });
    }

    const space = await Space.findById(req.params.id);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    if (!can(req.user._id, 'manage_collaborators', space)) {
      return res.status(403).json({ error: 'Only the Space owner can change collaborator roles' });
    }

    const collab = (space.collaborators || []).find(
      (c) => c.user.toString() === req.params.userId
    );
    if (!collab) {
      return res.status(404).json({ error: 'Collaborator not found' });
    }

    collab.role = role;
    await space.save();

    return res.json({ message: 'Role updated', userId: req.params.userId, role });
  } catch (err) {
    console.error('updateCollaboratorRole error:', err);
    return res.status(500).json({ error: 'Failed to update collaborator role' });
  }
};

/**
 * DELETE /api/spaces/:id/collaborators/:userId
 * Owner can remove any collaborator; collaborator can remove themselves (Leave Space).
 */
export const removeCollaborator = async (req, res) => {
  try {
    const space = await Space.findById(req.params.id);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const isOwner = space.owner.toString() === req.user._id.toString();
    const isSelf = req.params.userId === req.user._id.toString();

    if (!isOwner && !isSelf) {
      return res.status(403).json({ error: 'Not authorized to remove this collaborator' });
    }

    const beforeCount = (space.collaborators || []).length;
    space.collaborators = (space.collaborators || []).filter(
      (c) => c.user.toString() !== req.params.userId
    );

    if (space.collaborators.length === beforeCount) {
      return res.status(404).json({ error: 'Collaborator not found' });
    }

    space.contributorsCount = 1 + space.collaborators.length;
    await space.save();

    if (isSelf) {
      const actorName = req.user.displayName || req.user.username || 'A collaborator';
      await createInboxNotification({
        recipient: space.owner,
        sender: req.user._id,
        type: 'notification',
        category: 'general',
        data: {
          spaceId: space._id.toString(),
          spaceName: space.name,
          actorName,
          actorUsername: req.user.username,
          actorAvatar: req.user.avatarUrl || '',
          text: `left your Space "${space.name}".`,
          message: `${actorName} left your Space "${space.name}".`,
        },
      });
    }

    return res.json({ message: isSelf ? 'Left Space' : 'Collaborator access removed' });
  } catch (err) {
    console.error('removeCollaborator error:', err);
    return res.status(500).json({ error: 'Failed to remove collaborator' });
  }
};

/**
 * DELETE /api/spaces/:id/invitations/:inviteId
 * Cancels/removes a pending or rejected collaborator invitation and deletes the receiver's notification.
 */
export const cancelCollaboratorInvitation = async (req, res) => {
  try {
    const space = await Space.findById(req.params.id);
    if (!space) return res.status(404).json({ error: 'Space not found' });

    if (!can(req.user._id, 'manage_collaborators', space)) {
      return res.status(403).json({ error: 'You are not allowed to manage collaborators for this Space' });
    }

    const deleted = await Notification.findOneAndDelete({
      _id: req.params.inviteId,
      type: 'request',
      'data.kind': 'collaborator_invite',
      'data.spaceId': space._id.toString(),
      'data.status': { $in: ['pending', 'rejected'] },
    });

    if (!deleted) {
      return res.status(404).json({ error: 'Invitation not found' });
    }

    return res.json({ message: 'Invitation cancelled' });
  } catch (err) {
    console.error('cancelCollaboratorInvitation error:', err);
    return res.status(500).json({ error: 'Failed to cancel invitation' });
  }
};

/**
 * POST /api/spaces/:id/clone
 * Clones a Public Space with an independent permission snapshot.
 */
export const cloneSpace = async (req, res) => {
  try {
    const source = await Space.findById(req.params.id)
      .populate('owner', 'username displayName')
      .lean();

    if (!source) return res.status(404).json({ error: 'Space not found' });

    if (!can(req.user._id, 'clone', source)) {
      return res.status(403).json({ error: 'Cloning is not permitted for this Space' });
    }

    const cp = source.clonePermissions || {};
    const isSourceClone = Boolean(source.clonedFrom?.spaceId);
    const canPublish = Boolean(cp.allowPublishing) && (!isSourceClone || source.cloneCapabilities?.canPublish !== false);
    const canInviteCollaborators = Boolean(cp.allowCollaborators) && (!isSourceClone || source.cloneCapabilities?.canInviteCollaborators !== false);
    const canAllowCloning = Boolean(cp.allowOthersToClone) && (!isSourceClone || source.cloneCapabilities?.canAllowCloning !== false);

    const requestedVisibility = req.body?.visibility === 'public' ? 'public' : 'private';
    const finalVisibility = canPublish ? requestedVisibility : 'private';

    const clonedSpace = await Space.create({
      owner: req.user._id,
      name: `${source.name} (Clone)`,
      description: source.description || '',
      tool: source.tool || '',
      thumbnail: source.thumbnail || '',
      visibility: finalVisibility,
      icon: source.icon || 'ri-folder-line',
      iconKey: source.iconKey || 'ri-folder-line',
      language: source.language || '',
      tags: Array.isArray(source.tags) ? [...source.tags] : [],
      template: source.template || 'blank',
      enabledModules: Array.isArray(source.enabledModules) ? [...source.enabledModules] : ['overview', 'explorer', 'notes', 'learnings', 'snippets', 'docs'],
      readme: source.readme || '',
      docsCount: source.docsCount || 0,
      notesCount: source.notesCount || 0,
      learningsCount: source.learningsCount || 0,
      snippetsCount: source.snippetsCount || 0,
      reposCount: source.reposCount || 0,
      promptsCount: source.promptsCount || 0,
      imagesCount: source.imagesCount || 0,
      collaborators: [],
      contributorsCount: 1,
      clonePermissions: {
        allowCloning: false,
        allowPublishing: false,
        allowCollaborators: false,
        allowOthersToClone: false,
      },
      cloneCapabilities: {
        canPublish,
        canInviteCollaborators,
        canAllowCloning,
      },
      clonedFrom: {
        spaceId: source._id,
        originalOwnerId: source.clonedFrom?.originalOwnerId || source.owner?._id || source.owner,
        originalOwnerName:
          source.clonedFrom?.originalOwnerName ||
          source.owner?.displayName ||
          source.owner?.username ||
          'Unknown',
        originalOwnerUsername:
          source.clonedFrom?.originalOwnerUsername ||
          source.owner?.username ||
          '',
        clonedAt: new Date(),
      },
    });

    // Clone folders preserving hierarchy
    const sourceFolders = await Folder.find({ spaceId: source._id }).lean();
    const folderIdMap = new Map();
    for (const f of sourceFolders) {
      const newFolder = await Folder.create({
        owner: req.user._id,
        spaceId: clonedSpace._id,
        name: f.name,
        parentId: null,
        color: f.color,
        icon: f.icon,
      });
      folderIdMap.set(f._id.toString(), newFolder._id);
    }
    for (const f of sourceFolders) {
      if (f.parentId && folderIdMap.has(f.parentId.toString())) {
        await Folder.findByIdAndUpdate(folderIdMap.get(f._id.toString()), {
          parentId: folderIdMap.get(f.parentId.toString()),
        });
      }
    }

    // Clone items
    const sourceItems = await Item.find({ spaceId: source._id }).lean();
    if (sourceItems.length > 0) {
      const clonedItems = sourceItems.map((it) => {
        const { _id, createdAt, updatedAt, __v, ...rest } = it;
        return {
          ...rest,
          owner: req.user._id,
          spaceId: clonedSpace._id,
          folderId: it.folderId && folderIdMap.has(it.folderId.toString())
            ? folderIdMap.get(it.folderId.toString())
            : null,
        };
      });
      await Item.insertMany(clonedItems);
    }

    // Atomically increment persistent historical clone count on the source Space
    await Space.findByIdAndUpdate(source._id, { $inc: { clonesCount: 1 } });

    // Notify the original Space owner (skip self-cloning)
    const sourceOwnerId = source.owner?._id ? source.owner._id.toString() : source.owner?.toString();
    if (sourceOwnerId && sourceOwnerId !== req.user._id.toString()) {
      const clonerName = req.user.displayName || req.user.username || 'Someone';
      await createInboxNotification({
        recipient: source.owner?._id || source.owner,
        sender: req.user._id,
        type: 'notification',
        category: 'space_cloned',
        data: {
          spaceId: source._id.toString(),
          spaceName: source.name,
          clonerName,
          clonerUsername: req.user.username,
          clonedAt: new Date().toISOString(),
          text: `cloned your Space "${source.name}".`,
          message: `${clonerName} cloned your Space "${source.name}".`,
        },
      });
    }

    await logUserHistory(
      req.user._id,
      'cloned_space',
      `Cloned Space "${source.name}"`,
      { spaceId: clonedSpace._id, sourceSpaceId: source._id }
    );

    return res.status(201).json({ space: clonedSpace });
  } catch (err) {
    console.error('cloneSpace error:', err);
    return res.status(500).json({ error: 'Failed to clone Space' });
  }
};

/**
 * POST /api/spaces/:id/request-access
 * Sends an Inbox access-request message to the Space owner.
 */
export const requestSpaceAccess = async (req, res) => {
  try {
    const space = await Space.findById(req.params.id).select('owner name visibility').lean();
    if (!space) return res.status(404).json({ error: 'Space not found' });

    const requesterName = req.user.displayName || req.user.username || 'A user';
    const requesterUsername = req.user.username ? `@${req.user.username}` : '';

    await InboxItem.create({
      owner: space.owner,
      url: `/spaces/${space._id}`,
      title: `Access request for "${space.name}" from ${requesterName} (${requesterUsername})`,
      type: 'Link',
      assignedStack: space._id,
    });

    return res.json({ message: 'Access request sent to the Space owner' });
  } catch (err) {
    console.error('requestSpaceAccess error:', err);
    return res.status(500).json({ error: 'Failed to send access request' });
  }
};
