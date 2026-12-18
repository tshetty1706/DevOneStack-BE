import Notification from "../models/Notification.js";
import Space from "../models/Space.js";
import User from "../models/User.js";
import { createInboxNotification } from "../utils/notificationService.js";

/**
 * GET /api/inbox/unread-count
 * Returns unread counts across all three tabs.
 */
export const getUnreadCounts = async (req, res) => {
  try {
    const userId = req.user._id;

    const notificationsCount = await Notification.countDocuments({ recipient: userId, type: 'notification', read: false });
    const requestsCount = 0;
    const invitationsCount = 0;

    const total = requestsCount + invitationsCount + notificationsCount;

    return res.json({
      requests: requestsCount,
      requestsCount,
      invitations: invitationsCount,
      invitationsCount,
      notifications: notificationsCount,
      notificationsCount,
      total,
      totalUnread: total
    });
  } catch (err) {
    console.error("getUnreadCounts error:", err);
    return res.status(500).json({ error: "Failed to get unread counts." });
  }
};

/**
 * GET /api/inbox
 * Paginated query for specific tab ('requests' | 'invitations' | 'notifications').
 */
export const getInboxItems = async (req, res) => {
  try {
    const userId = req.user._id;
    const { tab = 'requests', page = 1, limit = 20, type = 'received' } = req.query;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    if (tab === 'requests' || tab === 'invitations') {
      return res.json({ items: [], total: 0, page: pageNum, totalPages: 1 });
    }

    // Default: 'notifications' tab
    const filter = { recipient: userId, type: 'notification' };
    const [notifications, total] = await Promise.all([
      Notification.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .populate('sender', 'username displayName avatarUrl role')
        .lean(),
      Notification.countDocuments(filter)
    ]);

    return res.json({ items: notifications, total, page: pageNum, totalPages: Math.ceil(total / limitNum) || 1 });
  } catch (err) {
    console.error("getInboxItems error:", err);
    return res.status(500).json({ error: "Failed to load inbox items." });
  }
};

/**
 * POST /api/inbox/mark-read
 */
export const markTabAsRead = async (req, res) => {
  try {
    const userId = req.user._id;
    const { tab = 'notifications', id } = req.body;

    if (id) {
      await Notification.updateOne({ _id: id, recipient: userId }, { $set: { read: true } });
    } else if (tab === 'notifications') {
      await Notification.updateMany({ recipient: userId, type: 'notification', read: false }, { $set: { read: true } });
    }

    return res.json({ message: "Marked as read." });
  } catch (err) {
    console.error("markTabAsRead error:", err);
    return res.status(500).json({ error: "Failed to mark as read." });
  }
};
