import mongoose from "mongoose";

const PostVoteSchema = new mongoose.Schema(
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
    value: {
      type: Number,
      enum: [1, -1],
      required: true,
    },
  },
  { timestamps: true }
);

PostVoteSchema.index({ postId: 1, userId: 1 }, { unique: true });

export default mongoose.model("PostVote", PostVoteSchema);
