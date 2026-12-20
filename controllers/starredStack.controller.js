import StarredStack from "../models/StarredStack.js";
import Space from "../models/Space.js";
import User from "../models/User.js";

const ALLOWED_ICONS = new Set([
  "star",
  "code",
  "layout",
  "briefcase",
  "book",
  "folder",
  "rocket",
  "database",
  "shield",
  "layers",
]);

const SPACE_SELECT =
  "name description tags visibility owner collaborators thumbnail thumbnailUrl thumbnailDark thumbnailLight tool starsCount viewsCount forksCount contributorsCount updatedAt createdAt starredBy";

function canViewSpace(space, userId) {
  if (!space) return false;
  if (space.visibility === "public") return true;
  const uid = userId.toString();
  const ownerId = space.owner?._id ? space.owner._id.toString() : space.owner?.toString();
  if (ownerId && ownerId === uid) return true;
  if (Array.isArray(space.collaborators)) {
    return space.collaborators.some((c) => {
      const cid = c.user?._id ? c.user._id.toString() : c.user?.toString();
      return cid === uid;
    });
  }
  return false;
}

async function ensureDefaultStackOnce(userId) {
  const user = await User.findById(userId).select("starredStackInitialized").lean();
  if (!user || user.starredStackInitialized) return;

  const updated = await User.findOneAndUpdate(
    { _id: userId, starredStackInitialized: { $ne: true } },
    { $set: { starredStackInitialized: true } },
    { new: true }
  );
  if (!updated) return;

  const existingCount = await StarredStack.countDocuments({ owner: userId });
  if (existingCount === 0) {
    await StarredStack.create({
      owner: userId,
      name: "Default Stack",
      description: "Your starred spaces",
      icon: "star",
      isDefault: true,
      order: 0,
      spaces: [],
    });
  }
}

/**
 * GET /api/starred-stacks
 * Returns user's stacks (with authorized spaces) and unassigned starred spaces.
 */
export const getStacks = async (req, res) => {
  try {
    const userId = req.user._id;
    await ensureDefaultStackOnce(userId);

    const [stacks, starredSpaces] = await Promise.all([
      StarredStack.find({ owner: userId })
        .sort({ isDefault: -1, order: 1, createdAt: 1 })
        .populate({
          path: "spaces",
          select: SPACE_SELECT,
          populate: { path: "owner", select: "username displayName avatarUrl" },
        })
        .lean(),
      Space.find({
        starredBy: userId,
        $or: [
          { visibility: "public" },
          { owner: userId },
          { "collaborators.user": userId },
        ],
      })
        .select(SPACE_SELECT)
        .populate("owner", "username displayName avatarUrl")
        .sort({ updatedAt: -1 })
        .lean(),
    ]);

    const assignedIds = new Set();
    const formattedStacks = stacks.map((stack) => {
      const seen = new Set();
      const visibleSpaces = [];
      for (const sp of stack.spaces || []) {
        if (!sp || !sp._id) continue;
        const sid = sp._id.toString();
        if (seen.has(sid)) continue;
        if (!canViewSpace(sp, userId)) continue;
        seen.add(sid);
        assignedIds.add(sid);
        visibleSpaces.push(sp);
      }
      return {
        ...stack,
        spaces: visibleSpaces,
        spacesCount: visibleSpaces.length,
      };
    });

    const visibleStarred = starredSpaces.filter((sp) => canViewSpace(sp, userId));
    const unassignedSpaces = visibleStarred.filter(
      (sp) => !assignedIds.has(sp._id.toString())
    );

    return res.json({
      stacks: formattedStacks,
      unassignedSpaces,
      allStarredSpaces: visibleStarred,
    });
  } catch (err) {
    console.error("getStacks error:", err);
    return res.status(500).json({ error: "Failed to load starred stacks." });
  }
};

/**
 * POST /api/starred-stacks
 */
export const createStack = async (req, res) => {
  try {
    const userId = req.user._id;
    const name = (req.body.name || "").trim();
    const description = (req.body.description || "").trim().slice(0, 160);
    const icon = ALLOWED_ICONS.has(req.body.icon) ? req.body.icon : "star";

    if (!name || name.length > 60) {
      return res.status(400).json({ error: "Stack name must be between 1 and 60 characters." });
    }

    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const dup = await StarredStack.findOne({
      owner: userId,
      name: { $regex: `^${escaped}$`, $options: "i" },
    }).lean();
    if (dup) {
      return res.status(409).json({ error: "A stack with this name already exists." });
    }

    const count = await StarredStack.countDocuments({ owner: userId });
    const stack = await StarredStack.create({
      owner: userId,
      name,
      description,
      icon,
      isDefault: false,
      order: count,
      spaces: [],
    });

    return res.status(201).json({ ...stack.toObject(), spacesCount: 0 });
  } catch (err) {
    console.error("createStack error:", err);
    return res.status(500).json({ error: "Failed to create stack." });
  }
};

/**
 * PATCH /api/starred-stacks/:id
 */
export const updateStack = async (req, res) => {
  try {
    const userId = req.user._id;
    const stack = await StarredStack.findOne({ _id: req.params.id, owner: userId });
    if (!stack) {
      return res.status(404).json({ error: "Stack not found." });
    }

    if (req.body.name !== undefined) {
      const name = String(req.body.name).trim();
      if (!name || name.length > 60) {
        return res.status(400).json({ error: "Stack name must be between 1 and 60 characters." });
      }
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const dup = await StarredStack.findOne({
        owner: userId,
        _id: { $ne: stack._id },
        name: { $regex: `^${escaped}$`, $options: "i" },
      }).lean();
      if (dup) {
        return res.status(409).json({ error: "A stack with this name already exists." });
      }
      stack.name = name;
    }

    if (req.body.description !== undefined) {
      stack.description = String(req.body.description).trim().slice(0, 160);
    }

    if (req.body.icon !== undefined && ALLOWED_ICONS.has(req.body.icon)) {
      stack.icon = req.body.icon;
    }

    await stack.save();
    return res.json(stack);
  } catch (err) {
    console.error("updateStack error:", err);
    return res.status(500).json({ error: "Failed to update stack." });
  }
};

/**
 * DELETE /api/starred-stacks/:id
 * Deletes stack only; does NOT un-star Spaces globally.
 */
export const deleteStack = async (req, res) => {
  try {
    const userId = req.user._id;
    const deleted = await StarredStack.findOneAndDelete({
      _id: req.params.id,
      owner: userId,
    });
    if (!deleted) {
      return res.status(404).json({ error: "Stack not found." });
    }
    return res.json({ message: "Stack deleted." });
  } catch (err) {
    console.error("deleteStack error:", err);
    return res.status(500).json({ error: "Failed to delete stack." });
  }
};

/**
 * POST /api/starred-stacks/assign
 * Body: { spaceId, stackIds: string[] }
 * Assigns a Space to multiple stacks simultaneously (and ensures it is globally starred).
 */
export const assignSpaceToStacks = async (req, res) => {
  try {
    const userId = req.user._id;
    const { spaceId, stackIds = [] } = req.body;

    if (!spaceId) {
      return res.status(400).json({ error: "spaceId is required." });
    }

    const space = await Space.findById(spaceId);
    if (!space || !canViewSpace(space, userId)) {
      return res.status(404).json({ error: "Space not found or access denied." });
    }

    // Ensure the Space is globally starred
    const isStarred =
      space.starredBy && space.starredBy.some((s) => s.toString() === userId.toString());
    if (!isStarred) {
      await Space.findByIdAndUpdate(spaceId, {
        $addToSet: { starredBy: userId },
        $inc: { starsCount: 1 },
      });
    }

    const selectedSet = new Set(Array.isArray(stackIds) ? stackIds.map(String) : []);
    const userStacks = await StarredStack.find({ owner: userId }).select("_id").lean();
    const userStackIds = userStacks.map((s) => s._id.toString());

    const toAdd = userStackIds.filter((id) => selectedSet.has(id));
    const toRemove = userStackIds.filter((id) => !selectedSet.has(id));

    await Promise.all([
      toAdd.length > 0
        ? StarredStack.updateMany(
            { _id: { $in: toAdd }, owner: userId },
            { $addToSet: { spaces: space._id } }
          )
        : Promise.resolve(),
      toRemove.length > 0
        ? StarredStack.updateMany(
            { _id: { $in: toRemove }, owner: userId },
            { $pull: { spaces: space._id } }
          )
        : Promise.resolve(),
    ]);

    return res.json({ message: "Stack assignments updated.", stackIds: toAdd });
  } catch (err) {
    console.error("assignSpaceToStacks error:", err);
    return res.status(500).json({ error: "Failed to update stack assignments." });
  }
};

/**
 * DELETE /api/starred-stacks/:id/spaces/:spaceId
 * Removes a Space from a single stack without un-starring it globally.
 */
export const removeSpaceFromStack = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id, spaceId } = req.params;

    const updated = await StarredStack.findOneAndUpdate(
      { _id: id, owner: userId },
      { $pull: { spaces: spaceId } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ error: "Stack not found." });
    }
    return res.json({ message: "Removed from stack." });
  } catch (err) {
    console.error("removeSpaceFromStack error:", err);
    return res.status(500).json({ error: "Failed to remove space from stack." });
  }
};
