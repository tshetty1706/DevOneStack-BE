import express from "express";
import protectRoute from "../middleware/protectRoute.js";
import {
  getStacks,
  createStack,
  updateStack,
  deleteStack,
  assignSpaceToStacks,
  removeSpaceFromStack,
} from "../controllers/starredStack.controller.js";

const router = express.Router();

router.use(protectRoute);

router.get("/", getStacks);
router.post("/", createStack);
router.post("/assign", assignSpaceToStacks);
router.patch("/:id", updateStack);
router.delete("/:id", deleteStack);
router.delete("/:id/spaces/:spaceId", removeSpaceFromStack);

export default router;
