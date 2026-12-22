/**
 * ============================================================================
 * FILE SUMMARY: /controllers/student/studentController.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `controllers/student/studentController.js` renders the Student Workspace pages
 *    (`/student`, `/student/profile`, `/student/onboarding`) and handles legacy student
 *    REST API endpoints (`/api/enroll`, `/api/students*`).
 *
 * 2. Responsibilities:
 *    - Resolves the active student from URL query, session cookie, or request headers.
 *    - Redirects admin users away from `/student*` routes to `/admin`.
 *    - Sanitizes `?next=` redirect URLs so users stay safely inside the app.
 *    - Builds preset sport options for the Student Athlete Profile sports picker.
 *    - Handles student enrollment, CRUD, and training log API actions.
 *
 * 3. Important Functions:
 *    - `resolveActiveStudent(req)`: Finds the matching student record from `studentModel.js`.
 *    - `renderDashboard(req, res)`: Renders `views/student/dashboard.ejs` (`GET /student`).
 *    - `sanitizeNextStudentUrl(rawNext)`: Validates safe internal redirect paths.
 *    - `buildSportOptions(allSports)`: Combines DB sports with common college sports presets.
 *    - `renderProfile(req, res)`: Renders `views/student/profile.ejs` (`GET /student/profile`).
 *    - `renderOnboarding(req, res)`: Redirects `/student/onboarding` -> `/student/profile?setup=1`.
 *    - `enrollSport`, `createStudentAction`, `updateStudentAction`, `deleteStudentAction`, `addLogAction`: REST API handlers.
 *
 * 4. Connected Files:
 *    - `../../routes/student/studentRoutes.js` (maps `/student*` and `/api/students*` routes here)
 *    - `../../models/student/studentModel.js`, `../../models/sports/sportModel.js`, `../../models/matches/matchModel.js`
 *    - `../sports/sportController.js` (calls `resolveActiveStudent`)
 *    - `../../views/student/dashboard.ejs` & `../../views/student/profile.ejs`
 *
 * 5. Data Flow (In & Out):
 *    - IN: `req.authUser`, `req.query`, `req.params`, `req.body`.
 *    - OUT: Rendered EJS HTML pages, redirects (`/admin` or `/student/profile?setup=1`), or JSON responses.
 *      (Note: In live usage, student profile data, private practice logs, event enrollments, and
 *      leaderboards are loaded and saved directly in Cloud Firestore via `src/client/auth.ts`,
 *      `src/client/realtime-db.ts`, and `src/client/live-render.ts`.)
 *
 * 6. Position in Overall Application Flow:
 *    Controller layer for the Student Portal.
 *
 * 7. Simple Contribution Explanation:
 *    Serves the Student Dashboard and Athlete Profile pages, keeps admins routed to `/admin`,
 *    and prepares the sports list and safe redirect links for student onboarding.
 * ============================================================================
 */

import {
  getAllStudents,
  getStudentById,
  toggleEnrollment,
  updateStudentProfile,
  addPerformanceLog,
  createStudent,
  deleteStudent
} from "../../models/student/studentModel.js";
import { getAllSports } from "../../models/sports/sportModel.js";
import { getFixtures, getResults } from "../../models/matches/matchModel.js";

/**
 * Resolves which server-side student record corresponds to the current HTTP request.
 *
 * - Purpose: Checks query strings, the authenticated session cookie (`linkedStudentId`),
 *   and custom headers in priority order to look up a student in `studentModel.js`.
 * - When & Where Called: Called by `renderDashboard()`, `renderProfile()`, and
 *   `renderExploreSports()` in `sportController.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 * - Returns: {object|null} Student object from `getStudentById()`, or `null`.
 */
export function resolveActiveStudent(req) {
  const id =
    req.query.studentId ||
    req.query.id ||
    req.authUser?.linkedStudentId ||
    req.headers["x-student-id"] ||
    "";
  return getStudentById(id);
}

/**
 * Renders the main Student Magazine Dashboard (`/student`).
 *
 * - Purpose: Sends the student dashboard HTML shell; live events, matchday fixtures,
 *   leaderboard, performance points, and private practice logs are hydrated by Firestore on load.
 * - When & Where Called: Mapped to `GET /student` in `routes/student/studentRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Step-by-step execution:
 *   1. If the logged-in session belongs to an `"admin"`, redirects immediately to `/admin`.
 *   2. Gathers initial server context (`activeStudent`, `enrolledSportDetails`, fixtures, results).
 *   3. Renders `views/student/dashboard.ejs`.
 * - Returns: {void}
 */
export function renderDashboard(req, res) {
  if (req.authUser && req.authUser.role === "admin") {
    return res.redirect("/admin");
  }
  const activeStudent = resolveActiveStudent(req);
  const allStudents = getAllStudents();
  const allSports = getAllSports();
  const enrolledIds = activeStudent?.enrolledSports || [];
  const enrolledSportDetails = allSports.filter((s) => enrolledIds.includes(s.id));
  const personalFixtures = getFixtures().filter((m) => enrolledIds.includes(m.sportId));
  const recentResults = getResults()
    .filter((m) => enrolledIds.includes(m.sportId))
    .slice(0, 4);

  res.render("student/dashboard", {
    pageTitle: activeStudent ? `Student Dashboard · ${activeStudent.name} — Track` : "Student Dashboard — Track",
    activeNav: "student-dashboard",
    workspace: "student",
    breadcrumbs: ["Student", "Dashboard"],
    activeStudent,
    allStudents,
    enrolledSportDetails,
    personalFixtures,
    recentResults,
    posts: []
  });
}

/**
 * Validates and sanitizes the `?next=` redirect URL for student onboarding/profile flows.
 *
 * - Purpose: Prevents open-redirect vulnerabilities by allowing only safe internal paths
 *   (`/`, `/student*`, or `/sports*`).
 * - When & Where Called: Called internally by `renderProfile()` and `renderOnboarding()`.
 * - Parameters:
 *   @param {unknown} rawNext - Query parameter value from `req.query.next`.
 * - Returns: {string} Safe relative path defaulting to `"/student"`.
 */
function sanitizeNextStudentUrl(rawNext) {
  if (typeof rawNext !== "string") return "/student";
  const trimmed = rawNext.trim();
  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    (trimmed === "/" || trimmed.startsWith("/student") || trimmed.startsWith("/sports"))
  ) {
    return trimmed;
  }
  return "/student";
}

/**
 * Builds a deduplicated list of sport names for the "Sports You Play" selector on `/student/profile`.
 *
 * - Purpose: Combines any server-known sport names with common campus sports presets.
 * - When & Where Called: Called by `renderProfile()` before rendering `views/student/profile.ejs`.
 * - Parameters:
 *   @param {Array<{ name: string }>} allSports - Existing sports list.
 * - Returns: {string[]} Unique array of sport names.
 */
function buildSportOptions(allSports) {
  const presetSports = [
    ...allSports.map((s) => s.name),
    "Basketball",
    "Soccer",
    "Track & Field",
    "Swimming",
    "Cricket",
    "Volleyball",
    "Badminton",
    "Tennis",
    "Table Tennis",
    "Football",
    "Athletics",
    "Kabaddi"
  ];
  return Array.from(new Set(presetSports));
}

/**
 * Renders the Student Athlete Profile & Onboarding Setup page (`/student/profile`).
 *
 * - Purpose: Serves the personal details form (college, course, duration, age, height,
 *   weight, sports played, bio) and activity summary sidebar.
 * - When & Where Called: Mapped to `GET /student/profile` in `routes/student/studentRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {void}
 */
export function renderProfile(req, res) {
  if (req.authUser && req.authUser.role === "admin") {
    return res.redirect("/admin");
  }
  const activeStudent = resolveActiveStudent(req);
  const allStudents = getAllStudents();
  const allSports = getAllSports();
  const enrolledIds = activeStudent?.enrolledSports || [];
  const enrolledSportDetails = allSports.filter((s) => enrolledIds.includes(s.id));
  const isSetupMode = req.query.setup === "1";
  const nextUrl = sanitizeNextStudentUrl(req.query.next);

  res.render("student/profile", {
    pageTitle: "My Profile — Track",
    activeNav: "student-profile",
    workspace: "student",
    breadcrumbs: ["Student", "My Profile"],
    activeStudent,
    allStudents,
    allSports,
    enrolledSportDetails,
    sportOptions: buildSportOptions(allSports),
    isSetupMode,
    nextUrl
  });
}

/**
 * Redirects legacy `/student/onboarding` visits to `/student/profile?setup=1`.
 *
 * - Purpose: Keeps old onboarding URLs working seamlessly after onboarding was unified into `/student/profile`.
 * - When & Where Called: Mapped to `GET /student/onboarding` in `routes/student/studentRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {void}
 */
export function renderOnboarding(req, res) {
  if (req.authUser && req.authUser.role === "admin") {
    return res.redirect("/admin");
  }
  const nextUrl = sanitizeNextStudentUrl(req.query.next);
  res.redirect(`/student/profile?setup=1&next=${encodeURIComponent(nextUrl)}`);
}

/**
 * Toggles a student's enrollment in a sport program via `POST /api/enroll`.
 *
 * - Purpose: Requires an authenticated session (`req.authUser`), then delegates to `toggleEnrollment()`.
 * - When & Where Called: Mapped to `POST /api/enroll` in `routes/student/studentRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} 401 if unauthenticated, 404 if missing, 400 if roster full, or 200 JSON.
 */
export function enrollSport(req, res) {
  if (!req.authUser) {
    return res.status(401).json({ error: "Please sign in as a student to join a sport." });
  }
  const { studentId, sportId } = req.body;
  const targetStudentId = studentId || req.authUser.linkedStudentId || "";
  const result = toggleEnrollment(targetStudentId, sportId);
  if (!result) return res.status(404).json({ error: "Student or sport not found." });
  if (result.error) return res.status(400).json({ error: result.error });
  return res.json(result);
}

/**
 * Creates a new student record in the server store (`POST /api/students`).
 *
 * - Purpose: Validates name and calls `createStudent()`.
 * - When & Where Called: Mapped to `POST /api/students` in `routes/student/studentRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} HTTP 201 `{ student }` or 400 `{ error }`.
 */
export function createStudentAction(req, res) {
  if (!req.body.name || !String(req.body.name).trim()) {
    return res.status(400).json({ error: "Student name is required." });
  }
  const student = createStudent(req.body);
  return res.status(201).json({ student });
}

/**
 * Updates a server-side student profile (`POST /api/students/:id`).
 *
 * - Purpose: Calls `updateStudentProfile()` and returns the updated student or 404.
 * - When & Where Called: Mapped to `POST /api/students/:id` in `routes/student/studentRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response}
 */
export function updateStudentAction(req, res) {
  const updated = updateStudentProfile(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: "Student not found." });
  return res.json({ student: updated });
}

/**
 * Deletes a server-side student record (`DELETE /api/students/:id`).
 *
 * - Purpose: Calls `deleteStudent()` and returns `{ deleted: true }` or 404.
 * - When & Where Called: Mapped to `DELETE /api/students/:id` in `routes/student/studentRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response}
 */
export function deleteStudentAction(req, res) {
  const removed = deleteStudent(req.params.id);
  if (!removed) return res.status(404).json({ error: "Student not found." });
  return res.json({ deleted: true });
}

/**
 * Adds a training log entry to a server-side student record (`POST /api/students/:id/logs`).
 *
 * - Purpose: Validates `req.body.value` and calls `addPerformanceLog()`.
 * - When & Where Called: Mapped to `POST /api/students/:id/logs` in `routes/student/studentRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} HTTP 201 `{ log, student }`, 400, or 404.
 */
export function addLogAction(req, res) {
  if (!req.body.value || !String(req.body.value).trim()) {
    return res.status(400).json({ error: "Please enter a result or score." });
  }
  const result = addPerformanceLog(req.params.id, req.body);
  if (!result) return res.status(404).json({ error: "Student not found." });
  return res.status(201).json(result);
}
