/**
 * ============================================================================
 * FILE SUMMARY: /controllers/admin/adminController.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `controllers/admin/adminController.js` is the Express controller responsible for
 *    rendering every Admin Operations Console page (EJS views under `/views/admin/*`).
 *
 * 2. Responsibilities:
 *    - Prepares initial page metadata (`pageTitle`, `activeNav`, `workspace`, `breadcrumbs`)
 *      and initial server model values (`sports`, `students`, `fixtures`, `results`).
 *    - Extracts URL query parameters (`?setup=1`, `?next=...`) and route parameters (`:id`)
 *      safely before passing them to EJS templates.
 *    - Renders the Admin Dashboard, Admin Profile, Event Details, Postings Directory,
 *      Event Applicants Directory, and Sports & Events pages.
 *
 * 3. Important Functions:
 *    - `renderAdminDashboard(req, res)`: Renders `views/admin/dashboard.ejs` (`GET /admin`).
 *    - `renderAdminProfile(req, res)`: Renders `views/admin/profile.ejs` (`GET /admin/profile`).
 *    - `renderAdminEventDetails(req, res)`: Renders `views/admin/event-details.ejs` (`GET /admin/events/:id`).
 *    - `renderManagePostings(req, res)`: Renders `views/admin/postings.ejs` (`GET /admin/postings`).
 *    - `renderManageStudents(req, res)`: Renders `views/admin/students.ejs` (`GET /admin/students`).
 *    - `renderManageSportsMatches(req, res)`: Renders `views/admin/sports-matches.ejs` (`GET /admin/sports-matches`).
 *
 * 4. Connected Files:
 *    - `../../routes/admin/adminRoutes.js` (maps `/admin*` URLs to these controller functions)
 *    - `../../models/admin/adminModel.js`, `../../models/sports/sportModel.js`,
 *      `../../models/student/studentModel.js`, `../../models/matches/matchModel.js`
 *    - `../../views/admin/*.ejs` (templates rendered by `res.render(...)`)
 *    - `../../src/client/auth.ts` & `../../src/client/live-render.ts` (once the HTML loads in
 *      the browser, client scripts guard the admin workspace and hydrate live Firestore data)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Express `req` (with `req.params`, `req.query`, `req.authUser`) and `res`.
 *    - OUT: Sends rendered HTML (`res.render`) back to the user's browser.
 *
 * 6. Position in Overall Application Flow:
 *    Controller layer in MVC: `routes/admin/adminRoutes.js` -> `adminController.js` -> `views/admin/*.ejs`.
 *
 * 7. Simple Contribution Explanation:
 *    Acts as the bridge between admin URLs and admin HTML templates—picking the right EJS
 *    view, setting breadcrumbs/navigation highlights, and passing initial context data.
 * ============================================================================
 */

import { getDashboardStats } from "../../models/admin/adminModel.js";
import { getAllSports } from "../../models/sports/sportModel.js";
import { getAllStudents } from "../../models/student/studentModel.js";

/**
 * Renders the main Admin Operations Console dashboard page.
 *
 * - Purpose: Serves the HTML shell for `/admin`, where KPI cards, analytics charts,
 *   and status-grouped event/match cards are hydrated live from Firestore by `live-render.ts`.
 * - When & Where Called: Mapped to `GET /admin` in `routes/admin/adminRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req - Express request object.
 *   @param {import("express").Response} res - Express response object used to render HTML.
 * - Interactions: Calls `getAllSports()` and renders `views/admin/dashboard.ejs`.
 * - Returns: {void} Sends HTML response via `res.render()`.
 */
export function renderAdminDashboard(req, res) {
  const sports = getAllSports();

  res.render("admin/dashboard", {
    pageTitle: "Events · Admin — Track",
    activeNav: "admin-dashboard",
    workspace: "admin",
    breadcrumbs: ["Admin", "Dashboard"],
    sports,
    posts: []
  });
}

/**
 * Renders the Administrator Profile & first-time onboarding setup page.
 *
 * - Purpose: Lets admins complete or edit their official record (name, designation,
 *   department, role, office room, contact number).
 * - When & Where Called: Mapped to `GET /admin/profile` in `routes/admin/adminRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req - Reads `?setup=1` and `?next=...` query parameters.
 *   @param {import("express").Response} res - Express response object.
 * - Step-by-step execution:
 *   1. Checks `req.query.setup === "1"` to toggle the onboarding welcome banner.
 *   2. Validates `req.query.next` starts with `"/admin"` (preventing open-redirect URLs like `//evil.com`).
 *   3. Renders `views/admin/profile.ejs`.
 * - Returns: {void}
 */
export function renderAdminProfile(req, res) {
  const isSetupMode = req.query.setup === "1";
  const rawNext = typeof req.query.next === "string" ? req.query.next.trim() : "/admin";
  const nextUrl = rawNext.startsWith("/admin") && !rawNext.startsWith("//") ? rawNext : "/admin";

  res.render("admin/profile", {
    pageTitle: "Admin Profile — Track",
    activeNav: "admin-profile",
    workspace: "admin",
    breadcrumbs: ["Admin", "Profile"],
    isSetupMode,
    nextUrl
  });
}

/**
 * Renders the dedicated Event Details & Roster Management page for a specific event.
 *
 * - Purpose: Passes the URL `:id` parameter (`eventId`) to `views/admin/event-details.ejs`
 *   so client-side `live-render.ts` can load that event's teams, participants, and scoring panel.
 * - When & Where Called: Mapped to `GET /admin/events/:id` in `routes/admin/adminRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req - Reads `req.params.id` from the URL path.
 *   @param {import("express").Response} res - Express response object.
 * - Returns: {void}
 */
export function renderAdminEventDetails(req, res) {
  const sports = getAllSports();
  const eventId = String(req.params.id || "").trim();

  res.render("admin/event-details", {
    pageTitle: "Event Details · Admin — Track",
    activeNav: "admin-dashboard",
    workspace: "admin",
    breadcrumbs: ["Admin", "Events", "Event Details"],
    eventId,
    sports
  });
}

/**
 * Renders the Admin "All Events" table/directory page.
 *
 * - Purpose: Displays a filterable list of all posted events with quick edit/delete/detail actions.
 * - When & Where Called: Mapped to `GET /admin/postings` in `routes/admin/adminRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {void}
 */
export function renderManagePostings(req, res) {
  const sports = getAllSports();

  res.render("admin/postings", {
    pageTitle: "Events · Admin — Track",
    activeNav: "admin-postings",
    workspace: "admin",
    breadcrumbs: ["Admin", "Events"],
    sports,
    posts: []
  });
}

/**
 * Renders the Admin Event Applicants Directory page.
 *
 * - Purpose: Provides the table shell where students who enrolled in events are listed
 *   with searchable/filterable applicant details.
 * - When & Where Called: Mapped to `GET /admin/students` in `routes/admin/adminRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {void}
 */
export function renderManageStudents(req, res) {
  const students = getAllStudents();
  const sports = getAllSports();

  res.render("admin/students", {
    pageTitle: "Students · Admin — Track",
    activeNav: "admin-students",
    workspace: "admin",
    breadcrumbs: ["Admin", "Students"],
    students,
    sports
  });
}

/**
 * Renders the Admin Sports & Events management page.
 *
 * - Purpose: Serves event and match publishing forms and the live score tables.
 * - When & Where Called: Mapped to `GET /admin/sports-matches` in `routes/admin/adminRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {void}
 */
export function renderManageSportsMatches(req, res) {
  res.render("admin/sports-matches", {
    pageTitle: "Sports & Events · Admin — Track",
    activeNav: "admin-sports-matches",
    workspace: "admin",
    breadcrumbs: ["Admin", "Sports & Events"]
  });
}
