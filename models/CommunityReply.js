import mongoose from "mongoose";

const CommunityReplySchema = new mongoose.Schema(
  {
    postId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CommunityPost",
      required: true,
      index: true,
    },
    parentReplyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CommunityReply",
      default: null,
      index: true,
    },
    authorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    mentions: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      default: [],
    },
    upvoteCount: { type: Number, default: 0, min: 0 },
    downvoteCount: { type: Number, default: 0, min: 0 },
    isEdited: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null, index: true },
  },
  { timestamps: true }
);

CommunityReplySchema.index({ postId: 1, createdAt: 1 });
CommunityReplySchema.index({ postId: 1, parentReplyId: 1, createdAt: 1 });
CommunityReplySchema.index({ authorId: 1, deletedAt: 1, createdAt: -1 });

export default mongoose.model("CommunityReply", CommunityReplySchema);
