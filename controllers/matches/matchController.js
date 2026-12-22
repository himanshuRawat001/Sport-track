/**
 * ============================================================================
 * FILE SUMMARY: /controllers/matches/matchController.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `controllers/matches/matchController.js` handles the REST API endpoints for
 *    creating matches, recording scores, and deleting matches on the Express server.
 *
 * 2. Responsibilities:
 *    - Validates incoming JSON/form inputs for match creation.
 *    - Delegates match mutations to `models/matches/matchModel.js`.
 *    - Returns appropriate HTTP status codes (`201 Created`, `200 OK`, `400 Bad Request`, `404 Not Found`).
 *
 * 3. Important Functions:
 *    - `createMatchAction(req, res)`: Handles `POST /api/matches`.
 *    - `recordResultAction(req, res)`: Handles `POST /api/matches/:id/result`.
 *    - `deleteMatchAction(req, res)`: Handles `DELETE /api/matches/:id`.
 *
 * 4. Connected Files:
 *    - `../../routes/matches/matchRoutes.js` (connects `/api/matches*` routes to these handlers)
 *    - `../../models/matches/matchModel.js` (performs in-memory match CRUD operations)
 *
 * 5. Data Flow (In & Out):
 *    - IN: HTTP `req.body` (match payload) and `req.params.id` (match ID).
 *    - OUT: JSON responses containing `{ match }`, `{ deleted: true }`, or `{ error }`.
 *      (Note: In the live browser app, match creation/scoring is executed directly against
 *      Cloud Firestore via `window.TrackDB` in `src/client/realtime-db.ts`.)
 *
 * 6. Position in Overall Application Flow:
 *    Server-side REST API Controller layer for matches.
 *
 * 7. Simple Contribution Explanation:
 *    Acts as the HTTP API handler for matches in the Express MVC structure—checking inputs,
 *    calling `matchModel.js`, and sending JSON responses back.
 * ============================================================================
 */

import {
  createMatch,
  recordMatchResult,
  deleteMatch
} from "../../models/matches/matchModel.js";

/**
 * Validates and creates a new match fixture via the Express API.
 *
 * - Purpose: Handles `POST /api/matches` by ensuring an opponent team was provided,
 *   then adding the match to the server model.
 * - When & Where Called: Triggered on `POST /api/matches` via `routes/matches/matchRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req - Expects `req.body.awayTeam` and optional match fields.
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} HTTP 400 on validation error, or HTTP 201 with `{ match }`.
 */
export function createMatchAction(req, res) {
  if (!req.body.awayTeam || !String(req.body.awayTeam).trim()) {
    return res.status(400).json({ error: "Opponent team is required." });
  }
  const match = createMatch(req.body);
  return res.status(201).json({ match });
}

/**
 * Records final home/away scores and MVP for an existing server-side match.
 *
 * - Purpose: Handles `POST /api/matches/:id/result`.
 * - When & Where Called: Triggered via `routes/matches/matchRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req - Reads `req.params.id` and `req.body`.
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} HTTP 404 if match not found, else HTTP 200 `{ match }`.
 */
export function recordResultAction(req, res) {
  const match = recordMatchResult(req.params.id, req.body);
  if (!match) return res.status(404).json({ error: "Match not found." });
  return res.json({ match });
}

/**
 * Deletes an existing server-side match by ID.
 *
 * - Purpose: Handles `DELETE /api/matches/:id`.
 * - When & Where Called: Triggered via `routes/matches/matchRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req - Reads `req.params.id`.
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} HTTP 404 if missing, else JSON `{ deleted: true }`.
 */
export function deleteMatchAction(req, res) {
  const removed = deleteMatch(req.params.id);
  if (!removed) return res.status(404).json({ error: "Match not found." });
  return res.json({ deleted: true });
}
