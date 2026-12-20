import mongoose from "mongoose";

const starredStackSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    description: {
      type: String,
      default: "",
      trim: true,
      maxlength: 160,
    },
    icon: {
      type: String,
      default: "star",
      trim: true,
      maxlength: 32,
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
    order: {
      type: Number,
      default: 0,
    },
    spaces: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Space",
      },
    ],
  },
  { timestamps: true }
);

starredStackSchema.index({ owner: 1, order: 1, createdAt: 1 });
starredStackSchema.index({ owner: 1, name: 1 });

export default mongoose.model("StarredStack", starredStackSchema);
