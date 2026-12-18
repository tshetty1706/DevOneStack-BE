import History from "../models/History.js";
import Space from "../models/Space.js";
import { can } from "../utils/authorization.js";

export const getHistory = async (req, res) => {
  try {
    const { spaceId, limit, scope = 'mine' } = req.query;
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);

    const filter = {};
    if (spaceId) {
      const space = await Space.findById(spaceId);
      if (!space) return res.json([]);

      if (scope === 'collaborators') {
        if (!can(req.user, 'manage_space', space)) {
          return res.json([]);
        }
        filter['meta.spaceId'] = spaceId;
        filter.owner = { $ne: space.owner };
      } else {
        if (!can(req.user, 'edit_items', space)) {
          return res.json([]);
        }
        filter['meta.spaceId'] = spaceId;
        filter.owner = req.user._id;
      }
    } else {
      filter.owner = req.user._id;
    }

    const history = await History.find(filter)
      .populate('owner', 'username displayName avatarUrl')
      .sort({ createdAt: -1 })
      .limit(limitNum)
      .lean();

    return res.json(history);
  } catch (err) {
    console.error("getHistory error:", err);
    return res.status(500).json({ error: "Something went wrong on our end." });
  }
};
