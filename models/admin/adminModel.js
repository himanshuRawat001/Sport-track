/**
 * ============================================================================
 * FILE SUMMARY: /models/admin/adminModel.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `models/admin/adminModel.js` computes summary statistics for the admin
 *    dashboard from the server-side in-memory MVC models.
 *
 * 2. Responsibilities:
 *    - Aggregates sport counts, student counts, upcoming fixtures, completed match
 *      results, and average win percentage.
 *
 * 3. Important Functions:
 *    - `getDashboardStats()`: Calculates and returns an object of operational counts.
 *
 * 4. Connected Files:
 *    - `../sports/sportModel.js` (provides `getAllSports()`)
 *    - `../student/studentModel.js` (provides `getAllStudents()`)
 *    - `../matches/matchModel.js` (provides `getFixtures()` and `getResults()`)
 *    - `../../controllers/admin/adminController.js` (imports `getDashboardStats`)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Pulls arrays from `sportModel`, `studentModel`, and `matchModel`.
 *    - OUT: Returns a single summary statistics object. (Note: In the live browser UI,
 *      admin KPI cards are updated dynamically from Cloud Firestore by `src/client/live-render.ts`.)
 *
 * 6. Position in Overall Application Flow:
 *    Server-side Model aggregation layer for admin statistics.
 *
 * 7. Simple Contribution Explanation:
 *    Acts as a calculator for admin metrics inside the server-side MVC layer, turning
 *    raw sports, student, and match lists into quick summary numbers.
 * ============================================================================
 */

import { getAllSports } from "../sports/sportModel.js";
import { getAllStudents } from "../student/studentModel.js";
import { getFixtures, getResults } from "../matches/matchModel.js";

/**
 * Computes summary statistics from the in-memory sports, students, and matches lists.
 *
 * - Purpose: Produces overall counts (active sports, total sports, students, fixtures,
 *   results, and average win percentage) for server-side admin views.
 * - When & Where Called: Imported by `controllers/admin/adminController.js` as part of the
 *   server-side MVC structure (live browser dashboard counts are hydrated from Firestore).
 * - Parameters: None.
 * - Interactions: Calls `getAllSports()`, `getAllStudents()`, `getFixtures()`, and `getResults()`.
 * - Step-by-step execution:
 *   1. Fetches all sports, students, upcoming fixtures, and completed match results.
 *   2. Uses `.reduce()` to sum total wins and total games played across all sports.
 *   3. Calculates rounded win percentage (guarding against division by zero).
 *   4. Returns the computed counts in a plain summary object.
 * - Returns: {{ activeSportsCount: number, totalSportsCount: number, totalStudentsCount: number, upcomingFixturesCount: number, completedResultsCount: number, avgWinPct: number }}
 */
export function getDashboardStats() {
  const sports = getAllSports();
  const students = getAllStudents();
  const fixtures = getFixtures();
  const results = getResults();
  const totalWins = sports.reduce((acc, s) => acc + s.wins, 0);
  const totalGames = sports.reduce((acc, s) => acc + s.wins + s.losses, 0);
  const avgWinPct = totalGames > 0 ? Math.round((totalWins / totalGames) * 100) : 0;
  return {
    activeSportsCount: sports.filter((s) => s.status === "Active").length,
    totalSportsCount: sports.length,
    totalStudentsCount: students.length,
    upcomingFixturesCount: fixtures.length,
    completedResultsCount: results.length,
    avgWinPct
  };
}
