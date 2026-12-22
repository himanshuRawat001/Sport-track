import {
  getSportById,
  createSport,
  updateSport,
  deleteSport
} from "../../models/sports/sportModel.js";
import { getAllStudents } from "../../models/student/studentModel.js";
export function renderExploreSports(req, res) {
  res.render("sports/explore", {
    pageTitle: "Sports & Events — Track",
    activeNav: "sports",
    workspace: "public",
  });
}

/**
 * Returns JSON details and enrolled roster list for a single sport (`GET /api/sports/:id`).
 *
 * - Purpose: Supplies single-sport details and the students enrolled in that sport.
 * - When & Where Called: Mapped to `GET /api/sports/:id` in `routes/sports/sportRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req - Reads `req.params.id`.
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} HTTP 404 if not found, else `{ sport, roster }`.
 */
export function getSportDetails(req, res) {
  const sport = getSportById(req.params.id);
  if (!sport) return res.status(404).json({ error: "Sport not found." });
  const roster = getAllStudents().filter((s) => s.enrolledSports.includes(sport.id));
  return res.json({ sport, roster });
}

/**
 * Creates a new sport program via `POST /api/sports`.
 *
 * - Purpose: Validates that `name` is present and creates a sport in `sportModel.js`.
 * - When & Where Called: Mapped to `POST /api/sports` in `routes/sports/sportRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} HTTP 400 if name missing, else HTTP 201 `{ sport }`.
 */
export function createSportAction(req, res) {
  if (!req.body.name || !String(req.body.name).trim()) {
    return res.status(400).json({ error: "Sport name is required." });
  }
  const sport = createSport(req.body);
  return res.status(201).json({ sport });
}

/**
 * Updates an existing sport program via `POST /api/sports/:id`.
 *
 * - Purpose: Forwards partial updates to `updateSport()`.
 * - When & Where Called: Mapped to `POST /api/sports/:id` in `routes/sports/sportRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} HTTP 404 if missing, else `{ sport }`.
 */
export function updateSportAction(req, res) {
  const sport = updateSport(req.params.id, req.body);
  if (!sport) return res.status(404).json({ error: "Sport not found." });
  return res.json({ sport });
}

/**
 * Deletes a sport program via `DELETE /api/sports/:id`.
 *
 * - Purpose: Removes a sport and returns `{ deleted: true }` or 404.
 * - When & Where Called: Mapped to `DELETE /api/sports/:id` in `routes/sports/sportRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response}
 */
export function deleteSportAction(req, res) {
  const removed = deleteSport(req.params.id);
  if (!removed) return res.status(404).json({ error: "Sport not found." });
  return res.json({ deleted: true });
}
