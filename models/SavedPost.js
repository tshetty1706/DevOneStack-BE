import mongoose from "mongoose";

const SavedPostSchema = new mongoose.Schema(
  {
    postId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CommunityPost",
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

SavedPostSchema.index({ postId: 1, userId: 1 }, { unique: true });

export default mongoose.model("SavedPost", SavedPostSchema);
