import express from "express";
import {
  getSpaces,
  getSpace,
  createSpace,
  updateSpace,
  deleteSpace,
  recountSpace,
  toggleStarSpace,
  uploadSpaceThumbnail,
  searchUsersByUniqueId,
  getCollaborators,
  addCollaborator,
  updateCollaboratorRole,
  removeCollaborator,
  cancelCollaboratorInvitation,
  cloneSpace,
  requestSpaceAccess,
} from "../controllers/space.controller.js";
import protectRoute, { optionalProtectRoute } from "../middleware/protectRoute.js";
import upload from "../config/multer.js";

const router = express.Router();

router.get("/", protectRoute, getSpaces);
router.get("/users/search", protectRoute, searchUsersByUniqueId);
router.post("/upload-thumbnail", protectRoute, upload.single("thumbnail"), uploadSpaceThumbnail);
router.patch("/:spaceId/recount", protectRoute, recountSpace);

router.get("/:id", optionalProtectRoute, getSpace);
router.post("/", protectRoute, createSpace);
router.patch("/:id", protectRoute, updateSpace);
router.post("/:id/star", protectRoute, toggleStarSpace);
router.delete("/:id", protectRoute, deleteSpace);

router.get("/:id/collaborators", protectRoute, getCollaborators);
router.post("/:id/collaborators", protectRoute, addCollaborator);
router.patch("/:id/collaborators/:userId", protectRoute, updateCollaboratorRole);
router.delete("/:id/collaborators/:userId", protectRoute, removeCollaborator);
router.delete("/:id/invitations/:inviteId", protectRoute, cancelCollaboratorInvitation);
router.post("/:id/clone", protectRoute, cloneSpace);
router.post("/:id/request-access", protectRoute, requestSpaceAccess);

export default router;

