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

    const [notificationsCount, requestsCount, invitationsCount] = await Promise.all([
      Notification.countDocuments({ recipient: userId, type: 'notification', read: false }),
      Notification.countDocuments({ recipient: userId, type: 'request', read: false, 'data.status': 'pending' }),
      Notification.countDocuments({ recipient: userId, type: 'invitation', read: false }),
    ]);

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

    const tabTypeMap = {
      requests: 'request',
      invitations: 'invitation',
      notifications: 'notification',
    };
    const notifType = tabTypeMap[tab] || 'notification';
    const filter = { recipient: userId, type: notifType };
    if (notifType === 'request') {
      filter['data.status'] = 'pending';
    }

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
    } else {
      const tabTypeMap = {
        requests: 'request',
        invitations: 'invitation',
        notifications: 'notification',
      };
      const notifType = tabTypeMap[tab] || 'notification';
      await Notification.updateMany({ recipient: userId, type: notifType, read: false }, { $set: { read: true } });
    }

    return res.json({ message: "Marked as read." });
  } catch (err) {
    console.error("markTabAsRead error:", err);
    return res.status(500).json({ error: "Failed to mark as read." });
  }
};

/**
 * POST /api/inbox/requests/:id/respond
 * Body: { action: 'accept' | 'reject' }
 */
export const respondToRequest = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;
    const { action } = req.body;

    if (!['accept', 'reject'].includes(action)) {
      return res.status(400).json({ error: "Action must be 'accept' or 'reject'." });
    }

    const newStatus = action === 'accept' ? 'accepted' : 'rejected';

    // Atomically transition from pending -> accepted/rejected so concurrent clicks cannot duplicate
    const requestNotif = await Notification.findOneAndUpdate(
      { _id: id, recipient: userId, type: 'request', 'data.status': 'pending' },
      {
        $set: {
          'data.status': newStatus,
          'data.respondedAt': new Date(),
          read: true,
        },
      },
      { new: true }
    );

    if (!requestNotif) {
      return res.status(404).json({ error: "Pending request not found or already responded." });
    }

    const spaceId = requestNotif.data?.spaceId;
    const spaceName = requestNotif.data?.spaceName || 'Space';
    const role = requestNotif.data?.role === 'edit' ? 'edit' : 'view';

    if (action === 'accept' && spaceId) {
      const space = await Space.findById(spaceId);
      if (space) {
        const alreadyCollab = (space.collaborators || []).some(
          (c) => c.user.toString() === userId.toString()
        );
        if (!alreadyCollab) {
          const MAX_ACTIVE_CONTRIBUTORS = 5;
          if ((space.collaborators || []).length >= MAX_ACTIVE_CONTRIBUTORS) {
            return res.status(400).json({
              error: 'This Space has reached the maximum of 5 active contributors.',
            });
          }
          const updated = await Space.findOneAndUpdate(
            {
              _id: spaceId,
              'collaborators.user': { $ne: userId },
              'collaborators.4': { $exists: false },
            },
            {
              $push: {
                collaborators: {
                  user: userId,
                  role,
                  addedAt: new Date(),
                  addedBy: requestNotif.sender,
                },
              },
              $inc: { contributorsCount: 1 },
            },
            { new: true }
          );
          if (!updated) {
            return res.status(400).json({
              error: 'This Space has reached the maximum of 5 active contributors.',
            });
          }
        }
      }
    }

    // Send outcome notification to the Space owner
    if (requestNotif.sender) {
      const actorName = req.user.displayName || req.user.username || 'A user';
      const roleLabel = role === 'edit' ? 'Edit' : 'View';
      await createInboxNotification({
        recipient: requestNotif.sender,
        sender: userId,
        type: 'notification',
        category: action === 'accept' ? 'request_accepted' : 'request_rejected',
        data: {
          spaceId,
          spaceName,
          role,
          actorName,
          actorUsername: req.user.username,
          actorAvatar: req.user.avatarUrl || '',
          text: action === 'accept'
            ? `accepted your invitation to collaborate on ${spaceName} with ${roleLabel} access.`
            : `rejected your invitation to collaborate on ${spaceName}.`,
          message: action === 'accept'
            ? `${actorName} accepted your invitation to collaborate on ${spaceName} with ${roleLabel} access.`
            : `${actorName} rejected your invitation to collaborate on ${spaceName}.`,
        },
      });
    }

    return res.json({ status: newStatus, spaceId });
  } catch (err) {
    console.error("respondToRequest error:", err);
    return res.status(500).json({ error: "Failed to respond to request." });
  }
};
