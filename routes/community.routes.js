import express from "express";
import protectRoute, { optionalProtectRoute } from "../middleware/protectRoute.js";
import {
  getPosts,
  createPost,
  getPostById,
  updatePost,
  deletePost,
  votePost,
  removeVote,
  savePost,
  unsavePost,
  getReplies,
  createReply,
  updateReply,
  deleteReply,
  voteReply,
  removeReplyVote,
  getSavedPosts,
  getVotedPosts,
  getMyPosts,
  getMyReplies,
  getPopularSpaces,
  getTrendingTopics,
  getMentionSuggestions,
  getPublicUserProfile,
} from "../controllers/community.controller.js";

const router = express.Router();

// Discovery
router.get("/popular-spaces", optionalProtectRoute, getPopularSpaces);
router.get("/trending-topics", optionalProtectRoute, getTrendingTopics);
router.get("/mentions/suggestions", protectRoute, getMentionSuggestions);
router.get("/users/:username", optionalProtectRoute, getPublicUserProfile);

// Personal lists
router.get("/saved", protectRoute, getSavedPosts);
router.get("/voted-posts", protectRoute, getVotedPosts);
router.get("/my-posts", protectRoute, getMyPosts);
router.get("/my-replies", protectRoute, getMyReplies);

// Posts
router.get("/posts", optionalProtectRoute, getPosts);
router.post("/posts", protectRoute, createPost);
router.get("/posts/:postId", optionalProtectRoute, getPostById);
router.patch("/posts/:postId", protectRoute, updatePost);
router.delete("/posts/:postId", protectRoute, deletePost);

// Votes & Saves
router.put("/posts/:postId/vote", protectRoute, votePost);
router.delete("/posts/:postId/vote", protectRoute, removeVote);
router.put("/posts/:postId/save", protectRoute, savePost);
router.delete("/posts/:postId/save", protectRoute, unsavePost);

// Replies
router.get("/posts/:postId/replies", optionalProtectRoute, getReplies);
router.post("/posts/:postId/replies", protectRoute, createReply);
router.patch("/replies/:replyId", protectRoute, updateReply);
router.delete("/replies/:replyId", protectRoute, deleteReply);
router.put("/replies/:replyId/vote", protectRoute, voteReply);
router.delete("/replies/:replyId/vote", protectRoute, removeReplyVote);

export default router;
