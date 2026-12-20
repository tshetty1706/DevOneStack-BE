import mongoose from "mongoose";

const CommunityPostSchema = new mongoose.Schema(
  {
    authorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ["discussion", "question", "space"],
      default: "discussion",
      index: true,
    },
    title: {
      type: String,
      default: "",
      trim: true,
      maxlength: 200,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },
    tags: {
      type: [String],
      default: [],
      index: true,
    },
    mentions: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      default: [],
    },
    sharedSpaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Space",
      default: null,
      index: true,
    },
    upvoteCount: { type: Number, default: 0, min: 0 },
    downvoteCount: { type: Number, default: 0, min: 0 },
    replyCount: { type: Number, default: 0, min: 0 },
    saveCount: { type: Number, default: 0, min: 0 },
    isEdited: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null, index: true },
  },
  { timestamps: true }
);

CommunityPostSchema.index({ deletedAt: 1, createdAt: -1 });
CommunityPostSchema.index({ deletedAt: 1, type: 1, createdAt: -1 });
CommunityPostSchema.index({ deletedAt: 1, tags: 1, createdAt: -1 });
CommunityPostSchema.index({ authorId: 1, deletedAt: 1, createdAt: -1 });

export default mongoose.model("CommunityPost", CommunityPostSchema);
