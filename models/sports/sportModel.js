/**
 * ============================================================================
 * FILE SUMMARY: /models/sports/sportModel.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `models/sports/sportModel.js` manages server-side CRUD operations and roster
 *    calculations for campus sports programs in `store.sports`.
 *
 * 2. Responsibilities:
 *    - Lists sports enriched with current `rosterCount` and `nextFixture`.
 *    - Looks up a single sport by ID.
 *    - Creates, updates, and deletes sports in `store.sports` while keeping related
 *      matches and student enrollments consistent on deletion.
 *
 * 3. Important Functions:
 *    - `getAllSports()`: Maps `store.sports` with roster counts and next scheduled match.
 *    - `getSportById(id)`: Finds a single enriched sport object.
 *    - `createSport(payload)`: Adds a new sport record.
 *    - `updateSport(id, payload)`: Updates editable sport properties.
 *    - `deleteSport(id)`: Deletes a sport and cleans up its matches & student enrollments.
 *
 * 4. Connected Files:
 *    - `../store.js` (provides `store` and `nextId`)
 *    - `../../controllers/sports/sportController.js` (page & REST API handlers)
 *    - `../../controllers/admin/adminController.js`, `../../controllers/student/studentController.js`
 *    - `../admin/adminModel.js`, `../student/studentModel.js`
 *
 * 5. Data Flow (In & Out):
 *    - IN: Sport payloads from `sportController.js` and shared arrays from `store.js`.
 *    - OUT: Enriched sport objects/arrays returned to controllers. (Note: In live browser
 *      sessions, sports are persisted in Cloud Firestore via `src/client/realtime-db.ts`.)
 *
 * 6. Position in Overall Application Flow:
 *    Server-side Model layer for sports programs.
 *
 * 7. Simple Contribution Explanation:
 *    Acts as the server-side data manager for sports programs—calculating how many players
 *    are on each team and handling create, read, update, and delete operations.
 * ============================================================================
 */

import { store, nextId } from "../store.js";

/**
 * Returns every sport in `store.sports` enriched with its live roster count and next upcoming match.
 *
 * - Purpose: Computes derived values (`rosterCount`, `nextFixture`) so controllers and views
 *   do not have to calculate them repeatedly.
 * - When & Where Called: Called by `sportController.js`, `adminController.js`, `studentController.js`,
 *   `adminModel.js`, and internally by `getSportById()`.
 * - Parameters: None.
 * - Returns: {Array<object>} Array of enriched sport objects.
 */
export function getAllSports() {
  return store.sports.map((sport) => {
    const rosterCount = store.students.filter((s) => s.enrolledSports.includes(sport.id)).length;
    const nextFixture =
      store.matches
        .filter((m) => m.sportId === sport.id && m.status !== "Completed")
        .sort((a, b) => a.date.localeCompare(b.date))[0] || null;
    return {
      ...sport,
      rosterCount,
      nextFixture
    };
  });
}

/**
 * Finds a single enriched sport record by its ID.
 *
 * - Purpose: Supports `/api/sports/:id` lookups and post-create/update responses.
 * - When & Where Called: Called by `sportController.js`, `studentModel.js`, `createSport`, `updateSport`.
 * - Parameters:
 *   @param {string} id - Sport ID (e.g., `"spt-..."`).
 * - Returns: {object|null} Matching sport object or `null` if not found.
 */
export function getSportById(id) {
  return getAllSports().find((s) => s.id === id) || null;
}

/**
 * Creates a new sport program in `store.sports`.
 *
 * - Purpose: Implements the "Create" CRUD operation for server-side sports.
 * - When & Where Called: Called by `createSportAction` (`POST /api/sports`) in `sportController.js`.
 * - Parameters:
 *   @param {object} payload - Fields (`name`, `category`, `coach`, `venue`, `season`, `schedule`, `maxRoster`, `status`, `summary`).
 * - Returns: {object|null} Newly created and enriched sport record.
 */
export function createSport(payload) {
  const sport = {
    id: nextId("spt"),
    name: String(payload.name || "New Sport").trim(),
    category: String(payload.category || "Team Court").trim(),
    coach: String(payload.coach || "Staff Coach").trim(),
    venue: String(payload.venue || "Main Athletic Complex").trim(),
    season: String(payload.season || "2026–27").trim(),
    schedule: String(payload.schedule || "Mon & Wed · 17:00").trim(),
    maxRoster: Math.max(4, Number(payload.maxRoster) || 20),
    status: String(payload.status || "Active").trim(),
    wins: 0,
    losses: 0,
    pointsFor: 0,
    pointsAgainst: 0,
    image: null,
    summary: String(payload.summary || "Collegiate competitive program tracked on Track.").trim()
  };
  store.sports.push(sport);
  return getSportById(sport.id);
}

/**
 * Updates fields on an existing sport record in `store.sports`.
 *
 * - Purpose: Implements the "Update" CRUD operation for server-side sports.
 * - When & Where Called: Called by `updateSportAction` (`POST /api/sports/:id`) in `sportController.js`.
 * - Parameters:
 *   @param {string} id - Target sport ID.
 *   @param {object} payload - Partial object of fields to update.
 * - Returns: {object|null} Updated sport object, or `null` if not found.
 */
export function updateSport(id, payload) {
  const sport = store.sports.find((s) => s.id === id);
  if (!sport) return null;
  if (payload.name) sport.name = String(payload.name).trim();
  if (payload.category) sport.category = String(payload.category).trim();
  if (payload.coach) sport.coach = String(payload.coach).trim();
  if (payload.venue) sport.venue = String(payload.venue).trim();
  if (payload.season) sport.season = String(payload.season).trim();
  if (payload.schedule) sport.schedule = String(payload.schedule).trim();
  if (payload.status) sport.status = String(payload.status).trim();
  if (payload.maxRoster) sport.maxRoster = Math.max(4, Number(payload.maxRoster));
  if (payload.summary) sport.summary = String(payload.summary).trim();
  return getSportById(id);
}

/**
 * Deletes a sport from `store.sports` and cascades cleanup to matches and student rosters.
 *
 * - Purpose: Implements "Delete" CRUD while preventing orphaned match or student references.
 * - When & Where Called: Called by `deleteSportAction` (`DELETE /api/sports/:id`) in `sportController.js`.
 * - Parameters:
 *   @param {string} id - Sport ID to remove.
 * - Step-by-step execution:
 *   1. Locates the sport index; returns `false` if not found.
 *   2. Removes the sport from `store.sports`.
 *   3. Filters out any matches belonging to that sport.
 *   4. Removes the deleted sport ID from every student's `enrolledSports` and updates `primarySportId` if needed.
 * - Returns: {boolean} `true` if deleted, `false` otherwise.
 */
export function deleteSport(id) {
  const idx = store.sports.findIndex((s) => s.id === id);
  if (idx === -1) return false;
  store.sports.splice(idx, 1);
  store.matches = store.matches.filter((m) => m.sportId !== id);
  store.students.forEach((stu) => {
    stu.enrolledSports = stu.enrolledSports.filter((sid) => sid !== id);
    if (stu.primarySportId === id) {
      stu.primarySportId = stu.enrolledSports[0] || store.sports[0]?.id || "";
    }
  });
  return true;
}
