/**
 * ============================================================================
 * FILE SUMMARY: /routes/matches/matchRoutes.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `routes/matches/matchRoutes.js` defines REST API endpoints for creating matches,
 *    recording official match scores, and deleting matches on the Express server.
 *
 * 2. Responsibilities & URLs Handled:
 *    - `POST /api/matches` -> calls `createMatchAction` -> returns HTTP 201 JSON `{ match }`.
 *    - `POST /api/matches/:id/result` -> calls `recordResultAction` -> returns JSON `{ match }`.
 *    - `DELETE /api/matches/:id` -> calls `deleteMatchAction` -> returns JSON `{ deleted: true }`.
 *
 * 3. Important Variables:
 *    - `router`: Express `Router` for `/api/matches*` REST endpoints.
 *
 * 4. Connected Files:
 *    - `../index.js` (mounts this router into Express)
 *    - `../../controllers/matches/matchController.js` (handles match creation, scoring, deletion)
 *
 * 5. Data Flow (In & Out):
 *    - IN: HTTP `POST`/`DELETE` requests with match data or `:id` parameter.
 *    - OUT: JSON responses with the created/updated match or deletion status.
 *      (Note: In live usage, the frontend writes matches directly to Firestore via `realtime-db.ts`.)
 *
 * 6. Position in Overall Application Flow:
 *    Server-side API routing layer for matches: `routes/index.js` -> `matchRoutes.js` -> `matchController.js`.
 *
 * 7. Simple Contribution Explanation:
 *    Registers the `/api/matches` HTTP endpoints for match CRUD operations in the Express backend.
 * ============================================================================
 */

import { Router } from "express";
import {
  createMatchAction,
  recordResultAction,
  deleteMatchAction
} from "../../controllers/matches/matchController.js";

const router = Router();

// REST endpoints for match creation, score recording, and deletion.
router.post("/api/matches", createMatchAction);
router.post("/api/matches/:id/result", recordResultAction);
router.delete("/api/matches/:id", deleteMatchAction);

export default router;
