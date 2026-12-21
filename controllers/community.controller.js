import mongoose from "mongoose";
import CommunityPost from "../models/CommunityPost.js";
import PostVote from "../models/PostVote.js";
import SavedPost from "../models/SavedPost.js";
import CommunityReply from "../models/CommunityReply.js";
import ReplyVote from "../models/ReplyVote.js";
import Space from "../models/Space.js";
import User from "../models/User.js";
import Follow from "../models/Follow.js";
import { createInboxNotification } from "../utils/notificationService.js";

const POPULARITY_VIEW_WEIGHT = 0.4;
const POPULARITY_STAR_WEIGHT = 0.6;
const TRENDING_WINDOW_DAYS = 30;

function sanitizeTags(tags) {
  if (!tags) return [];
  const arr = Array.isArray(tags) ? tags : String(tags).split(",");
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const t = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/^#+/, "")
      .replace(/[^a-z0-9-_]/g, "")
      .slice(0, 32);
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
    if (out.length >= 10) break;
  }
  return out;
}

async function resolveMentions(content, explicitMentions = []) {
  const usernames = new Set();
  const regex = /@([a-zA-Z0-9_.-]{1,40})/g;
  let match;
  while ((match = regex.exec(content || "")) !== null) {
    usernames.add(match[1].toLowerCase());
  }
  for (const m of Array.isArray(explicitMentions) ? explicitMentions : []) {
    if (typeof m === "string" && m.trim()) {
      usernames.add(m.trim().replace(/^@/, "").toLowerCase());
    }
  }
  if (usernames.size === 0) return [];
  const users = await User.find({
    username: { $in: Array.from(usernames).map((u) => new RegExp(`^${u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i")) },
  })
    .select("_id username")
    .lean();
  const seenIds = new Set();
  const ids = [];
  for (const u of users) {
    const id = u._id.toString();
    if (!seenIds.has(id)) {
      seenIds.add(id);
      ids.push(u._id);
    }
  }
  return ids;
}

async function enrichPosts(posts, userId) {
  if (!posts.length) return [];
  const postIds = posts.map((p) => p._id);
  const voteMap = new Map();
  const savedSet = new Set();

  if (userId) {
    const [votes, saved] = await Promise.all([
      PostVote.find({ postId: { $in: postIds }, userId }).select("postId value").lean(),
      SavedPost.find({ postId: { $in: postIds }, userId }).select("postId").lean(),
    ]);
    for (const v of votes) voteMap.set(v.postId.toString(), v.value);
    for (const s of saved) savedSet.add(s.postId.toString());
  }

  return posts.map((p) => {
    const idStr = p._id.toString();
    // Never expose private shared spaces
    const sharedSpace =
      p.sharedSpaceId && p.sharedSpaceId.visibility === "public"
        ? p.sharedSpaceId
        : null;
    return {
      ...p,
      sharedSpaceId: sharedSpace,
      userVote: voteMap.get(idStr) || 0,
      isSaved: savedSet.has(idStr),
    };
  });
}

export const getPosts = async (req, res) => {
  try {
    const { type, tag, page = 1, limit = 15 } = req.query;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10) || 15));

    const filter = { deletedAt: null };
    if (type && ["discussion", "question", "space"].includes(type)) {
      filter.type = type;
    }
    if (tag) {
      filter.tags = String(tag).trim().toLowerCase().replace(/^#+/, "");
    }

    const [posts, total] = await Promise.all([
      CommunityPost.find(filter)
        .sort({ createdAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .populate("authorId", "username displayName avatarUrl")
        .populate("mentions", "username displayName")
        .populate({
          path: "sharedSpaceId",
          select: "name description thumbnail icon iconKey tags visibility viewsCount starsCount starredBy owner",
          populate: { path: "owner", select: "username displayName avatarUrl" },
        })
        .lean(),
      CommunityPost.countDocuments(filter),
    ]);

    const enriched = await enrichPosts(posts, req.user?._id);
    return res.json({
      posts: enriched,
      page: pageNum,
      limit: limitNum,
      total,
      hasMore: pageNum * limitNum < total,
    });
  } catch (err) {
    console.error("getPosts error:", err);
    return res.status(500).json({ error: "Failed to load community posts" });
  }
};

export const createPost = async (req, res) => {
  try {
    const { type = "discussion", title = "", content = "", tags = [], mentions = [], sharedSpaceId = null } = req.body;
    if (!["discussion", "question", "space"].includes(type)) {
      return res.status(400).json({ error: "Invalid post type" });
    }
    const trimmedTitle = String(title || "").trim();
    const trimmedContent = String(content || "").trim();

    if ((type === "question" || type === "space") && !trimmedTitle) {
      return res.status(400).json({ error: "Title is required for questions and Space shares." });
    }
    if (!trimmedContent) {
      return res.status(400).json({ error: "Post content is required." });
    }

    let validSpaceId = null;
    if (sharedSpaceId) {
      if (!mongoose.Types.ObjectId.isValid(sharedSpaceId)) {
        return res.status(400).json({ error: "Invalid Space ID" });
      }
      const space = await Space.findById(sharedSpaceId).select("owner visibility name").lean();
      if (!space) return res.status(404).json({ error: "Space not found" });
      if (space.owner.toString() !== req.user._id.toString()) {
        return res.status(403).json({ error: "You can only share your own Public Spaces." });
      }
      if (space.visibility !== "public") {
        return res.status(400).json({ error: "Only Public Spaces can be shared in Community." });
      }
      validSpaceId = space._id;
    }

    if (type === "space" && !validSpaceId) {
      return res.status(400).json({ error: "Please select a Public Space to share." });
    }

    const cleanTags = sanitizeTags(tags);
    const mentionIds = await resolveMentions(trimmedContent, mentions);

    const post = await CommunityPost.create({
      authorId: req.user._id,
      type,
      title: trimmedTitle,
      content: trimmedContent,
      tags: cleanTags,
      mentions: mentionIds,
      sharedSpaceId: validSpaceId,
    });

    // Notify mentioned users (non-blocking)
    const authorName = req.user.displayName || req.user.username;
    Promise.allSettled(
      mentionIds
        .filter((uid) => uid.toString() !== req.user._id.toString())
        .map((uid) =>
          createInboxNotification({
            recipient: uid,
            sender: req.user._id,
            type: "notification",
            category: "mention",
            data: {
              postId: post._id.toString(),
              text: `mentioned you in a Community post.`,
              message: `${authorName} mentioned you in a Community post.`,
            },
          })
        )
    ).catch(() => {});

    const populated = await CommunityPost.findById(post._id)
      .populate("authorId", "username displayName avatarUrl")
      .populate("mentions", "username displayName")
      .populate({
        path: "sharedSpaceId",
        select: "name description thumbnail icon iconKey tags visibility viewsCount starsCount starredBy owner",
        populate: { path: "owner", select: "username displayName avatarUrl" },
      })
      .lean();

    const [enriched] = await enrichPosts([populated], req.user._id);
    return res.status(201).json({ post: enriched });
  } catch (err) {
    console.error("createPost error:", err);
    return res.status(500).json({ error: "Failed to create post" });
  }
};

export const getPostById = async (req, res) => {
  try {
    const { postId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(postId)) {
      return res.status(404).json({ error: "Post not found" });
    }
    const post = await CommunityPost.findOne({ _id: postId, deletedAt: null })
      .populate("authorId", "username displayName avatarUrl")
      .populate("mentions", "username displayName")
      .populate({
        path: "sharedSpaceId",
        select: "name description thumbnail icon iconKey tags visibility viewsCount starsCount starredBy owner",
        populate: { path: "owner", select: "username displayName avatarUrl" },
      })
      .lean();

    if (!post) return res.status(404).json({ error: "Post not found" });
    const [enriched] = await enrichPosts([post], req.user?._id);
    return res.json({ post: enriched });
  } catch (err) {
    console.error("getPostById error:", err);
    return res.status(500).json({ error: "Failed to load post" });
  }
};

export const updatePost = async (req, res) => {
  try {
    const { postId } = req.params;
    const post = await CommunityPost.findOne({ _id: postId, deletedAt: null });
    if (!post) return res.status(404).json({ error: "Post not found" });
    if (post.authorId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: "You can only edit your own posts" });
    }

    const { title, content, tags } = req.body;
    if (title !== undefined) post.title = String(title).trim();
    if (content !== undefined) {
      const trimmed = String(content).trim();
      if (!trimmed) return res.status(400).json({ error: "Content cannot be empty" });
      post.content = trimmed;
      post.mentions = await resolveMentions(trimmed);
    }
    if (tags !== undefined) post.tags = sanitizeTags(tags);
    post.isEdited = true;
    await post.save();

    const populated = await CommunityPost.findById(post._id)
      .populate("authorId", "username displayName avatarUrl")
      .populate("mentions", "username displayName")
      .populate({
        path: "sharedSpaceId",
        select: "name description thumbnail icon iconKey tags visibility viewsCount starsCount starredBy owner",
        populate: { path: "owner", select: "username displayName avatarUrl" },
      })
      .lean();
    const [enriched] = await enrichPosts([populated], req.user._id);
    return res.json({ post: enriched });
  } catch (err) {
    console.error("updatePost error:", err);
    return res.status(500).json({ error: "Failed to update post" });
  }
};

export const deletePost = async (req, res) => {
  try {
    const { postId } = req.params;
    const post = await CommunityPost.findOne({ _id: postId, deletedAt: null });
    if (!post) return res.status(404).json({ error: "Post not found" });
    if (post.authorId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: "You can only delete your own posts" });
    }
    post.deletedAt = new Date();
    await post.save();
    return res.json({ message: "Post deleted" });
  } catch (err) {
    console.error("deletePost error:", err);
    return res.status(500).json({ error: "Failed to delete post" });
  }
};

export const votePost = async (req, res) => {
  try {
    const { postId } = req.params;
    const value = Number(req.body?.value);
    if (![1, -1].includes(value)) {
      return res.status(400).json({ error: "Vote value must be 1 or -1" });
    }
    const post = await CommunityPost.findOne({ _id: postId, deletedAt: null }).select("authorId upvoteCount downvoteCount").lean();
    if (!post) return res.status(404).json({ error: "Post not found" });

    const existing = await PostVote.findOne({ postId, userId: req.user._id });
    let inc = {};
    if (existing) {
      if (existing.value === value) {
        return res.json({
          userVote: value,
          upvoteCount: post.upvoteCount,
          downvoteCount: post.downvoteCount,
        });
      }
      existing.value = value;
      await existing.save();
      inc = value === 1 ? { upvoteCount: 1, downvoteCount: -1 } : { upvoteCount: -1, downvoteCount: 1 };
    } else {
      await PostVote.create({ postId, userId: req.user._id, value });
      inc = value === 1 ? { upvoteCount: 1 } : { downvoteCount: 1 };
    }

    const updated = await CommunityPost.findByIdAndUpdate(
      postId,
      { $inc: inc },
      { new: true }
    ).select("upvoteCount downvoteCount authorId");

    if (post.authorId.toString() !== req.user._id.toString()) {
      const voterName = req.user.displayName || req.user.username;
      const voteLabel = value === 1 ? "upvoted" : "downvoted";
      createInboxNotification({
        recipient: post.authorId,
        sender: req.user._id,
        type: "notification",
        category: "post_vote",
        data: {
          postId: postId.toString(),
          voteType: value === 1 ? "upvote" : "downvote",
          text: `${voteLabel} your Community post.`,
          message: `${voterName} ${voteLabel} your Community post.`,
        },
      }).catch(() => {});
    }

    return res.json({
      userVote: value,
      upvoteCount: Math.max(0, updated.upvoteCount),
      downvoteCount: Math.max(0, updated.downvoteCount),
    });
  } catch (err) {
    console.error("votePost error:", err);
    return res.status(500).json({ error: "Failed to vote on post" });
  }
};

export const removeVote = async (req, res) => {
  try {
    const { postId } = req.params;
    const deleted = await PostVote.findOneAndDelete({ postId, userId: req.user._id });
    if (!deleted) {
      const post = await CommunityPost.findById(postId).select("upvoteCount downvoteCount").lean();
      return res.json({
        userVote: 0,
        upvoteCount: post?.upvoteCount || 0,
        downvoteCount: post?.downvoteCount || 0,
      });
    }
    const inc = deleted.value === 1 ? { upvoteCount: -1 } : { downvoteCount: -1 };
    const updated = await CommunityPost.findByIdAndUpdate(postId, { $inc: inc }, { new: true }).select("upvoteCount downvoteCount");
    return res.json({
      userVote: 0,
      upvoteCount: Math.max(0, updated?.upvoteCount || 0),
      downvoteCount: Math.max(0, updated?.downvoteCount || 0),
    });
  } catch (err) {
    console.error("removeVote error:", err);
    return res.status(500).json({ error: "Failed to remove vote" });
  }
};

export const savePost = async (req, res) => {
  try {
    const { postId } = req.params;
    const post = await CommunityPost.findOne({ _id: postId, deletedAt: null }).select("_id saveCount").lean();
    if (!post) return res.status(404).json({ error: "Post not found" });

    const existing = await SavedPost.findOne({ postId, userId: req.user._id });
    if (!existing) {
      await SavedPost.create({ postId, userId: req.user._id });
      const updated = await CommunityPost.findByIdAndUpdate(postId, { $inc: { saveCount: 1 } }, { new: true }).select("saveCount");
      return res.json({ isSaved: true, saveCount: updated.saveCount });
    }
    return res.json({ isSaved: true, saveCount: post.saveCount });
  } catch (err) {
    console.error("savePost error:", err);
    return res.status(500).json({ error: "Failed to save post" });
  }
};

export const unsavePost = async (req, res) => {
  try {
    const { postId } = req.params;
    const deleted = await SavedPost.findOneAndDelete({ postId, userId: req.user._id });
    let saveCount = 0;
    if (deleted) {
      const updated = await CommunityPost.findByIdAndUpdate(postId, { $inc: { saveCount: -1 } }, { new: true }).select("saveCount");
      saveCount = Math.max(0, updated?.saveCount || 0);
    } else {
      const post = await CommunityPost.findById(postId).select("saveCount").lean();
      saveCount = post?.saveCount || 0;
    }
    return res.json({ isSaved: false, saveCount });
  } catch (err) {
    console.error("unsavePost error:", err);
    return res.status(500).json({ error: "Failed to unsave post" });
  }
};

export const getReplies = async (req, res) => {
  try {
    const { postId } = req.params;
    const rawReplies = await CommunityReply.find({ postId })
      .sort({ createdAt: 1 })
      .populate("authorId", "username displayName avatarUrl")
      .populate("mentions", "username displayName")
      .lean();

    const voteMap = new Map();
    if (req.user?._id && rawReplies.length > 0) {
      const replyIds = rawReplies.map((r) => r._id);
      const votes = await ReplyVote.find({ replyId: { $in: replyIds }, userId: req.user._id })
        .select("replyId value")
        .lean();
      for (const v of votes) voteMap.set(v.replyId.toString(), v.value);
    }

    const replies = rawReplies.map((r) => {
      const isDeleted = Boolean(r.deletedAt);
      return {
        ...r,
        isDeleted,
        content: isDeleted ? "" : r.content,
        authorId: isDeleted ? null : r.authorId,
        userVote: voteMap.get(r._id.toString()) || 0,
      };
    });

    const activeCount = replies.filter((r) => !r.isDeleted).length;
    return res.json({ replies, total: activeCount });
  } catch (err) {
    console.error("getReplies error:", err);
    return res.status(500).json({ error: "Failed to load replies" });
  }
};

export const createReply = async (req, res) => {
  try {
    const { postId } = req.params;
    const content = String(req.body?.content || "").trim();
    const rawParentId = req.body?.parentReplyId || null;
    if (!content) return res.status(400).json({ error: "Reply content is required" });

    const post = await CommunityPost.findOne({ _id: postId, deletedAt: null }).select("authorId").lean();
    if (!post) return res.status(404).json({ error: "Post not found" });

    let parentReplyId = null;
    if (rawParentId && mongoose.Types.ObjectId.isValid(rawParentId)) {
      const parent = await CommunityReply.findOne({ _id: rawParentId, postId }).select("_id deletedAt").lean();
      if (!parent) {
        return res.status(404).json({ error: "Parent reply not found in this post" });
      }
      if (parent.deletedAt) {
        return res.status(400).json({ error: "Cannot reply to a deleted reply." });
      }
      parentReplyId = parent._id;
    }

    const mentionIds = await resolveMentions(content, req.body?.mentions);
    const reply = await CommunityReply.create({
      postId,
      parentReplyId,
      authorId: req.user._id,
      content,
      mentions: mentionIds,
    });
    await CommunityPost.findByIdAndUpdate(postId, { $inc: { replyCount: 1 } });

    const actorName = req.user.displayName || req.user.username;
    if (post.authorId.toString() !== req.user._id.toString()) {
      createInboxNotification({
        recipient: post.authorId,
        sender: req.user._id,
        type: "notification",
        category: "post_reply",
        data: {
          postId: postId.toString(),
          replyId: reply._id.toString(),
          text: `replied to your Community post.`,
          message: `${actorName} replied to your Community post.`,
        },
      }).catch(() => {});
    }
    Promise.allSettled(
      mentionIds
        .filter((uid) => uid.toString() !== req.user._id.toString() && uid.toString() !== post.authorId.toString())
        .map((uid) =>
          createInboxNotification({
            recipient: uid,
            sender: req.user._id,
            type: "notification",
            category: "mention",
            data: {
              postId: postId.toString(),
              replyId: reply._id.toString(),
              text: `mentioned you in a reply.`,
              message: `${actorName} mentioned you in a reply.`,
            },
          })
        )
    ).catch(() => {});

    const populated = await CommunityReply.findById(reply._id)
      .populate("authorId", "username displayName avatarUrl")
      .populate("mentions", "username displayName")
      .lean();
    return res.status(201).json({ reply: { ...populated, isDeleted: false, userVote: 0 } });
  } catch (err) {
    console.error("createReply error:", err);
    return res.status(500).json({ error: "Failed to post reply" });
  }
};

export const voteReply = async (req, res) => {
  try {
    const { replyId } = req.params;
    const value = Number(req.body?.value);
    if (![1, -1].includes(value)) {
      return res.status(400).json({ error: "Vote value must be 1 or -1" });
    }
    const reply = await CommunityReply.findOne({ _id: replyId, deletedAt: null })
      .select("upvoteCount downvoteCount")
      .lean();
    if (!reply) return res.status(404).json({ error: "Reply not found" });

    const existing = await ReplyVote.findOne({ replyId, userId: req.user._id });
    let inc = {};
    if (existing) {
      if (existing.value === value) {
        return res.json({
          userVote: value,
          upvoteCount: reply.upvoteCount || 0,
          downvoteCount: reply.downvoteCount || 0,
        });
      }
      existing.value = value;
      await existing.save();
      inc = value === 1 ? { upvoteCount: 1, downvoteCount: -1 } : { upvoteCount: -1, downvoteCount: 1 };
    } else {
      await ReplyVote.create({ replyId, userId: req.user._id, value });
      inc = value === 1 ? { upvoteCount: 1 } : { downvoteCount: 1 };
    }

    const updated = await CommunityReply.findByIdAndUpdate(replyId, { $inc: inc }, { new: true })
      .select("upvoteCount downvoteCount");
    return res.json({
      userVote: value,
      upvoteCount: Math.max(0, updated.upvoteCount || 0),
      downvoteCount: Math.max(0, updated.downvoteCount || 0),
    });
  } catch (err) {
    console.error("voteReply error:", err);
    return res.status(500).json({ error: "Failed to vote on reply" });
  }
};

export const removeReplyVote = async (req, res) => {
  try {
    const { replyId } = req.params;
    const deleted = await ReplyVote.findOneAndDelete({ replyId, userId: req.user._id });
    if (!deleted) {
      const reply = await CommunityReply.findById(replyId).select("upvoteCount downvoteCount").lean();
      return res.json({
        userVote: 0,
        upvoteCount: reply?.upvoteCount || 0,
        downvoteCount: reply?.downvoteCount || 0,
      });
    }
    const inc = deleted.value === 1 ? { upvoteCount: -1 } : { downvoteCount: -1 };
    const updated = await CommunityReply.findByIdAndUpdate(replyId, { $inc: inc }, { new: true })
      .select("upvoteCount downvoteCount");
    return res.json({
      userVote: 0,
      upvoteCount: Math.max(0, updated?.upvoteCount || 0),
      downvoteCount: Math.max(0, updated?.downvoteCount || 0),
    });
  } catch (err) {
    console.error("removeReplyVote error:", err);
    return res.status(500).json({ error: "Failed to remove vote" });
  }
};

export const updateReply = async (req, res) => {
  try {
    const reply = await CommunityReply.findOne({ _id: req.params.replyId, deletedAt: null });
    if (!reply) return res.status(404).json({ error: "Reply not found" });
    if (reply.authorId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: "You can only edit your own replies" });
    }
    const content = String(req.body?.content || "").trim();
    if (!content) return res.status(400).json({ error: "Content cannot be empty" });
    reply.content = content;
    reply.mentions = await resolveMentions(content);
    reply.isEdited = true;
    await reply.save();
    const populated = await CommunityReply.findById(reply._id)
      .populate("authorId", "username displayName avatarUrl")
      .populate("mentions", "username displayName")
      .lean();
    return res.json({ reply: populated });
  } catch (err) {
    console.error("updateReply error:", err);
    return res.status(500).json({ error: "Failed to update reply" });
  }
};

export const deleteReply = async (req, res) => {
  try {
    const reply = await CommunityReply.findOne({ _id: req.params.replyId, deletedAt: null });
    if (!reply) return res.status(404).json({ error: "Reply not found" });
    if (reply.authorId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: "You can only delete your own replies" });
    }
    reply.deletedAt = new Date();
    await reply.save();
    await CommunityPost.findByIdAndUpdate(reply.postId, { $inc: { replyCount: -1 } });
    return res.json({ message: "Reply deleted" });
  } catch (err) {
    console.error("deleteReply error:", err);
    return res.status(500).json({ error: "Failed to delete reply" });
  }
};

export const getSavedPosts = async (req, res) => {
  try {
    const saved = await SavedPost.find({ userId: req.user._id }).sort({ createdAt: -1 }).select("postId").lean();
    const ids = saved.map((s) => s.postId);
    const posts = await CommunityPost.find({ _id: { $in: ids }, deletedAt: null })
      .sort({ createdAt: -1 })
      .populate("authorId", "username displayName avatarUrl")
      .populate({
        path: "sharedSpaceId",
        select: "name description thumbnail icon iconKey tags visibility viewsCount starsCount starredBy owner",
        populate: { path: "owner", select: "username displayName avatarUrl" },
      })
      .lean();
    const enriched = await enrichPosts(posts, req.user._id);
    return res.json({ posts: enriched });
  } catch (err) {
    console.error("getSavedPosts error:", err);
    return res.status(500).json({ error: "Failed to load saved posts" });
  }
};

export const getVotedPosts = async (req, res) => {
  try {
    const filter = req.query.filter || "all"; // all | upvoted | downvoted
    const voteQuery = { userId: req.user._id };
    if (filter === "upvoted") voteQuery.value = 1;
    else if (filter === "downvoted") voteQuery.value = -1;

    const votes = await PostVote.find(voteQuery).sort({ updatedAt: -1 }).select("postId").lean();
    const ids = votes.map((v) => v.postId);
    const posts = await CommunityPost.find({ _id: { $in: ids }, deletedAt: null })
      .sort({ createdAt: -1 })
      .populate("authorId", "username displayName avatarUrl")
      .populate({
        path: "sharedSpaceId",
        select: "name description thumbnail icon iconKey tags visibility viewsCount starsCount starredBy owner",
        populate: { path: "owner", select: "username displayName avatarUrl" },
      })
      .lean();
    const enriched = await enrichPosts(posts, req.user._id);
    return res.json({ posts: enriched });
  } catch (err) {
    console.error("getVotedPosts error:", err);
    return res.status(500).json({ error: "Failed to load voted posts" });
  }
};

export const getMyPosts = async (req, res) => {
  try {
    const { type } = req.query;
    const filter = { authorId: req.user._id, deletedAt: null };
    if (type && ["discussion", "question", "space"].includes(type)) filter.type = type;
    const posts = await CommunityPost.find(filter)
      .sort({ createdAt: -1 })
      .populate("authorId", "username displayName avatarUrl")
      .populate({
        path: "sharedSpaceId",
        select: "name description thumbnail icon iconKey tags visibility viewsCount starsCount starredBy owner",
        populate: { path: "owner", select: "username displayName avatarUrl" },
      })
      .lean();
    const enriched = await enrichPosts(posts, req.user._id);
    return res.json({ posts: enriched });
  } catch (err) {
    console.error("getMyPosts error:", err);
    return res.status(500).json({ error: "Failed to load your posts" });
  }
};

export const getMyReplies = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));

    const replies = await CommunityReply.find({
      authorId: req.user._id,
      deletedAt: null,
    })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("authorId", "username displayName avatarUrl")
      .populate({
        path: "postId",
        select: "title type authorId deletedAt",
        populate: { path: "authorId", select: "username displayName" },
      })
      .populate({
        path: "parentReplyId",
        select: "authorId deletedAt",
        populate: { path: "authorId", select: "username displayName" },
      })
      .lean();

    const activeReplies = replies.filter((r) => r.postId && !r.postId.deletedAt);
    return res.json({ replies: activeReplies, page, limit });
  } catch (err) {
    console.error("getMyReplies error:", err);
    return res.status(500).json({ error: "Failed to load your replies" });
  }
};

export const getPopularSpaces = async (req, res) => {
  try {
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const spaces = await Space.aggregate([
      { $match: { visibility: "public" } },
      {
        $addFields: {
          popularityScore: {
            $add: [
              { $multiply: [{ $ifNull: ["$viewsCount", 0] }, POPULARITY_VIEW_WEIGHT] },
              { $multiply: [{ $ifNull: ["$starsCount", 0] }, POPULARITY_STAR_WEIGHT] },
            ],
          },
        },
      },
      { $sort: { popularityScore: -1, starsCount: -1, viewsCount: -1 } },
      { $limit: limit },
      {
        $project: {
          name: 1,
          description: 1,
          thumbnail: 1,
          icon: 1,
          iconKey: 1,
          viewsCount: 1,
          starsCount: 1,
          starredBy: 1,
          owner: 1,
          tags: 1,
          popularityScore: 1,
        },
      },
    ]);
    return res.json({ spaces });
  } catch (err) {
    console.error("getPopularSpaces error:", err);
    return res.status(500).json({ error: "Failed to load popular spaces" });
  }
};

export const getTrendingTopics = async (req, res) => {
  try {
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const since = new Date(Date.now() - TRENDING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const topics = await CommunityPost.aggregate([
      { $match: { deletedAt: null, createdAt: { $gte: since }, tags: { $exists: true, $ne: [] } } },
      { $unwind: "$tags" },
      { $group: { _id: "$tags", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: limit },
      { $project: { _id: 0, tag: "$_id", count: 1 } },
    ]);
    return res.json({ topics });
  } catch (err) {
    console.error("getTrendingTopics error:", err);
    return res.status(500).json({ error: "Failed to load trending topics" });
  }
};

export const getMentionSuggestions = async (req, res) => {
  try {
    const q = String(req.query.q || "").trim().replace(/^@/, "");
    const postId = req.query.postId;

    // 1. Users followed by current user
    const follows = await Follow.find({ follower: req.user._id }).select("following").lean();
    const candidateIdSet = new Set(follows.map((f) => f.following.toString()));

    // 2. Original Community post author (deduplicated)
    if (postId && mongoose.Types.ObjectId.isValid(postId)) {
      const post = await CommunityPost.findOne({ _id: postId, deletedAt: null }).select("authorId").lean();
      if (post?.authorId) candidateIdSet.add(post.authorId.toString());
    }

    const candidateIds = Array.from(candidateIdSet);
    let results = [];

    if (candidateIds.length > 0) {
      const filter = { _id: { $in: candidateIds } };
      if (q) {
        filter.username = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
      }
      results = await User.find(filter).select("username displayName avatarUrl").limit(8).lean();
    }

    // 3. For users outside followed + post author: exact case-insensitive username match only
    if (q) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const exactUser = await User.findOne({
        username: { $regex: `^${escaped}$`, $options: "i" },
      })
        .select("username displayName avatarUrl")
        .lean();
      if (exactUser && !results.some((u) => u._id.toString() === exactUser._id.toString())) {
        results.push(exactUser);
      }
    }

    return res.json({ users: results.slice(0, 8) });
  } catch (err) {
    console.error("getMentionSuggestions error:", err);
    return res.status(500).json({ error: "Failed to load mention suggestions" });
  }
};

export const getPublicUserProfile = async (req, res) => {
  try {
    const raw = String(req.params.username || "").trim().replace(/^@/, "");
    if (!raw) return res.status(404).json({ error: "User not found" });
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const user = await User.findOne({
      username: { $regex: `^${escaped}$`, $options: "i" },
    })
      .select("username displayName avatarUrl bio createdAt")
      .lean();
    if (!user) return res.status(404).json({ error: "User not found" });

    const spaces = await Space.find({ owner: user._id, visibility: "public" })
      .sort({ updatedAt: -1 })
      .select("name description thumbnail icon iconKey tags viewsCount starsCount clonesCount visibility updatedAt")
      .lean();

    return res.json({ user, spaces });
  } catch (err) {
    console.error("getPublicUserProfile error:", err);
    return res.status(500).json({ error: "Failed to load profile" });
  }
};
