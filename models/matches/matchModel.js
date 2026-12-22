/**
 * ============================================================================
 * FILE SUMMARY: /models/matches/matchModel.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `models/matches/matchModel.js` manages server-side in-memory match fixtures
 *    and official match results for the Express MVC layer.
 *
 * 2. Responsibilities:
 *    - Enriches raw match records with sport name and category from `store.sports`.
 *    - Separates matches into upcoming `fixtures` and `Completed` `results`.
 *    - Supports CRUD operations (`createMatch`, `recordMatchResult`, `deleteMatch`)
 *      against the server-side `store.matches` array.
 *
 * 3. Important Functions:
 *    - `getAllMatches()`: Joins `store.matches` with `store.sports` metadata.
 *    - `getFixtures()`: Returns non-completed matches sorted earliest-first.
 *    - `getResults()`: Returns completed matches sorted newest-first.
 *    - `createMatch(payload)`: Creates a new scheduled match in `store.matches`.
 *    - `recordMatchResult(matchId, payload)`: Saves scores/MVP and awards team/student stats.
 *    - `deleteMatch(id)`: Removes a match from `store.matches`.
 *
 * 4. Connected Files:
 *    - `../store.js` (provides `store` and `nextId`)
 *    - `../../controllers/matches/matchController.js` (REST API handlers calling create/result/delete)
 *    - `../../controllers/admin/adminController.js` (calls `getFixtures`, `getResults`)
 *    - `../../controllers/student/studentController.js` (calls `getFixtures`, `getResults`)
 *    - `../admin/adminModel.js` (calls `getFixtures`, `getResults`)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Match payloads from `matchController.js` and arrays from `store.js`.
 *    - OUT: Enriched match lists and updated match records returned to controllers.
 *      (Note: In live browser usage, matches are stored/synced in Cloud Firestore via
 *      `src/client/realtime-db.ts`.)
 *
 * 6. Position in Overall Application Flow:
 *    Server-side Model layer for matches inside the Express MVC structure.
 *
 * 7. Simple Contribution Explanation:
 *    Handles creating fixtures, recording final scores, and sorting upcoming vs. finished
 *    matches in the server's in-memory MVC store.
 * ============================================================================
 */

import { store, nextId } from "../store.js";

/**
 * Retrieves all in-memory matches enriched with their linked sport's name and category.
 *
 * - Purpose: Combines each match record with human-readable sport metadata for display.
 * - When & Where Called: Used internally by `getFixtures()`, `getResults()`, `createMatch()`,
 *   and `recordMatchResult()`.
 * - Parameters: None.
 * - Interactions: Reads `store.matches` and `store.sports` from `models/store.js`.
 * - Returns: {Array<object>} Array of match objects with `sportName` and `sportCategory`.
 */
export function getAllMatches() {
  const sportMap = Object.fromEntries(store.sports.map((s) => [s.id, s]));
  return store.matches.map((match) => ({
    ...match,
    sportName: sportMap[match.sportId]?.name || "General Athletics",
    sportCategory: sportMap[match.sportId]?.category || "Athletics"
  }));
}

/**
 * Returns upcoming/scheduled matches sorted chronologically by date.
 *
 * - Purpose: Separates unfinished fixtures from completed matches.
 * - When & Where Called: Called by `adminController.js`, `studentController.js`, and `adminModel.js`.
 * - Parameters: None.
 * - Returns: {Array<object>} Matches whose `status !== "Completed"`, sorted ascending by `date`.
 */
export function getFixtures() {
  return getAllMatches()
    .filter((m) => m.status !== "Completed")
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Returns completed matches with recorded scores, newest first.
 *
 * - Purpose: Provides recent official results for dashboards and tables.
 * - When & Where Called: Called by `adminController.js`, `studentController.js`, and `adminModel.js`.
 * - Parameters: None.
 * - Returns: {Array<object>} Matches with `status === "Completed"`, sorted descending by `date`.
 */
export function getResults() {
  return getAllMatches()
    .filter((m) => m.status === "Completed")
    .sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Creates a new match fixture inside the in-memory `store.matches` array.
 *
 * - Purpose: Implements the "Create" part of CRUD for server-side matches.
 * - When & Where Called: Called by `createMatchAction` in `controllers/matches/matchController.js`
 *   when `POST /api/matches` is called.
 * - Parameters:
 *   @param {object} payload - Form/JSON fields (`sportId`, `homeTeam`, `awayTeam`, `date`, `time`, `venue`, `round`, `status`, `notes`).
 * - Step-by-step execution:
 *   1. Validates `sportId` against `store.sports`.
 *   2. Normalizes text fields and initializes scores (`homeScore`, `awayScore`, `mvp`) to `null`.
 *   3. Prepends the new match to `store.matches` via `.unshift()`.
 * - Returns: {object|undefined} The enriched match object just created.
 */
export function createMatch(payload) {
  const sportId = store.sports.some((s) => s.id === payload.sportId)
    ? payload.sportId
    : store.sports[0]?.id || "";
  const homeTeam = String(payload.homeTeam || "Home Team").trim();
  const awayTeam = String(payload.awayTeam || "Opponent").trim();
  const match = {
    id: nextId("mat"),
    sportId,
    title: String(payload.title || `${homeTeam} vs. ${awayTeam}`).trim(),
    homeTeam,
    awayTeam,
    date: String(payload.date || "").trim(),
    time: String(payload.time || "18:00").trim(),
    venue: String(payload.venue || "").trim(),
    round: String(payload.round || "Match").trim(),
    status: String(payload.status || "Scheduled").trim(),
    homeScore: null,
    awayScore: null,
    mvp: null,
    notes: String(payload.notes || "").trim()
  };
  store.matches.unshift(match);
  return getAllMatches().find((m) => m.id === match.id);
}

/**
 * Records final scores and MVP for an existing match and updates team/student stats.
 *
 * - Purpose: Marks a match `"Completed"` and credits sport wins/losses and enrolled student points.
 * - When & Where Called: Called by `recordResultAction` (`POST /api/matches/:id/result`) in `matchController.js`.
 * - Parameters:
 *   @param {string} matchId - Target match ID.
 *   @param {object} payload - `{ homeScore, awayScore, mvp, notes }`.
 * - Step-by-step execution:
 *   1. Finds the match in `store.matches`; returns `null` if missing.
 *   2. Clamps numeric scores to >= 0, sets `mvp`, and marks `status = "Completed"`.
 *   3. Only if it was NOT already completed (`!wasCompleted`), updates the linked sport's
 *      win/loss totals and awards +18 points (win) or +6 points (loss) to enrolled students.
 * - Returns: {object|null} Updated enriched match object, or `null` if not found.
 */
export function recordMatchResult(matchId, payload) {
  const match = store.matches.find((m) => m.id === matchId);
  if (!match) return null;
  const wasCompleted = match.status === "Completed";
  const homeScore = Math.max(0, Number(payload.homeScore) || 0);
  const awayScore = Math.max(0, Number(payload.awayScore) || 0);
  match.homeScore = homeScore;
  match.awayScore = awayScore;
  match.mvp = String(payload.mvp || "Team Effort").trim();
  if (payload.notes) match.notes = String(payload.notes).trim();
  match.status = "Completed";

  if (!wasCompleted) {
    const sport = store.sports.find((s) => s.id === match.sportId);
    if (sport) {
      sport.pointsFor += homeScore;
      sport.pointsAgainst += awayScore;
      if (homeScore >= awayScore) sport.wins += 1;
      else sport.losses += 1;
    }
    store.students
      .filter((stu) => stu.enrolledSports.includes(match.sportId))
      .forEach((stu) => {
        stu.matchesPlayed += 1;
        if (homeScore >= awayScore) {
          stu.wins += 1;
          stu.points += 18;
        } else {
          stu.points += 6;
        }
      });
  }

  return getAllMatches().find((m) => m.id === match.id);
}

/**
 * Removes a match from `store.matches`.
 *
 * - Purpose: Implements the "Delete" operation for server-side matches.
 * - When & Where Called: Called by `deleteMatchAction` (`DELETE /api/matches/:id`) in `matchController.js`.
 * - Parameters:
 *   @param {string} id - ID of the match to delete.
 * - Returns: {boolean} `true` if found and removed, `false` otherwise.
 */
export function deleteMatch(id) {
  const idx = store.matches.findIndex((m) => m.id === id);
  if (idx === -1) return false;
  store.matches.splice(idx, 1);
  return true;
}
