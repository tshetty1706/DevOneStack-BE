import mongoose from "mongoose";

const ReplyVoteSchema = new mongoose.Schema(
  {
    replyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CommunityReply",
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

ReplyVoteSchema.index({ replyId: 1, userId: 1 }, { unique: true });

export default mongoose.model("ReplyVote", ReplyVoteSchema);
