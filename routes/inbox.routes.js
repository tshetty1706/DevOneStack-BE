import express from "express";
import {
  getInboxItems,
  getUnreadCounts,
  markTabAsRead
} from "../controllers/inbox.controller.js";
import protectRoute from "../middleware/protectRoute.js";

const router = express.Router();

router.use(protectRoute);

router.get("/unread-count", getUnreadCounts);
router.get("/", getInboxItems);
router.get("/items", getInboxItems);
router.post("/mark-read", markTabAsRead);

export default router;
