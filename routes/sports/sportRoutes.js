/**
 * ============================================================================
 * FILE SUMMARY: /routes/sports/sportRoutes.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `routes/sports/sportRoutes.js` maps the public Sports Directory page (`/sports`)
 *    and the server-side `/api/sports*` REST API endpoints.
 *
 * 2. Responsibilities & URLs Handled:
 *    - `GET /sports` -> calls `renderExploreSports` -> renders `views/sports/explore.ejs` HTML page.
 *    - `GET /api/sports/:id` -> calls `getSportDetails` -> returns JSON `{ sport, roster }`.
 *    - `POST /api/sports` -> calls `createSportAction` -> returns HTTP 201 JSON `{ sport }`.
 *    - `POST /api/sports/:id` -> calls `updateSportAction` -> returns JSON `{ sport }`.
 *    - `DELETE /api/sports/:id` -> calls `deleteSportAction` -> returns JSON `{ deleted: true }`.
 *
 * 3. Important Variables:
 *    - `router`: Express `Router` for sports pages and APIs.
 *
 * 4. Connected Files:
 *    - `../index.js` (mounts this router into Express)
 *    - `../../controllers/sports/sportController.js` (executes each route handler)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Browser `GET /sports` page requests and REST API requests for `/api/sports*`.
 *    - OUT: Rendered Sports Directory HTML or JSON sport/roster responses.
 *
 * 6. Position in Overall Application Flow:
 *    Routing layer for Sports: `routes/index.js` -> `sportRoutes.js` -> `sportController.js`.
 *
 * 7. Simple Contribution Explanation:
 *    Connects the `/sports` directory URL and sports management API endpoints to `sportController.js`.
 * ============================================================================
 */

import { Router } from "express";
import {
  renderExploreSports,
  getSportDetails,
  createSportAction,
  updateSportAction,
  deleteSportAction
} from "../../controllers/sports/sportController.js";

const router = Router();

// Public HTML directory page of all college sports programs.
router.get("/sports", renderExploreSports);

// Server-side REST API routes for inspecting, creating, updating, and deleting sports.
router.get("/api/sports/:id", getSportDetails);
router.post("/api/sports", createSportAction);
router.post("/api/sports/:id", updateSportAction);
router.delete("/api/sports/:id", deleteSportAction);

export default router;
