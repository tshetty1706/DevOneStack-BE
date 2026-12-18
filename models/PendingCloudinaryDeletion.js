import mongoose from "mongoose";

const PendingCloudinaryDeletionSchema = new mongoose.Schema(
  {
    publicId: { type: String, required: true, unique: true, index: true },
    resourceType: { type: String, enum: ["image", "raw", "video"], default: "image" },
    deliveryType: { type: String, default: "upload" },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: "" },
    nextRetryAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);

export default mongoose.model("PendingCloudinaryDeletion", PendingCloudinaryDeletionSchema);
