/**
 * ============================================================================
 * FILE SUMMARY: /routes/admin/adminRoutes.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `routes/admin/adminRoutes.js` defines all HTTP GET page routes for the
 *    Admin Operations Console (`/admin*`).
 *
 * 2. Responsibilities & URLs Handled:
 *    - `GET /admin` -> calls `renderAdminDashboard` -> renders `views/admin/dashboard.ejs`
 *    - `GET /admin/profile` -> calls `renderAdminProfile` -> renders `views/admin/profile.ejs`
 *    - `GET /admin/events/:id` -> calls `renderAdminEventDetails` -> renders `views/admin/event-details.ejs`
 *    - `GET /admin/postings` -> calls `renderManagePostings` -> renders `views/admin/postings.ejs`
 *    - `GET /admin/students` -> calls `renderManageStudents` -> renders `views/admin/students.ejs`
 *    - `GET /admin/sports-matches` -> calls `renderManageSportsMatches` -> renders `views/admin/sports-matches.ejs`
 *
 * 3. Important Variables:
 *    - `router`: Express `Router` instance grouping all admin page endpoints.
 *
 * 4. Connected Files:
 *    - `../index.js` (mounts this router into Express)
 *    - `../../controllers/admin/adminController.js` (provides all 6 page render functions)
 *
 * 5. Data Flow (In & Out):
 *    - IN: HTTP `GET /admin*` requests (including dynamic `:id` path parameter on `/admin/events/:id`).
 *    - OUT: Rendered admin HTML pages returned to the browser (where client-side `auth.ts`
 *      verifies admin access and `live-render.ts` fills in live Firestore data).
 *
 * 6. Position in Overall Application Flow:
 *    Routing layer for the Admin portal: `routes/index.js` -> `adminRoutes.js` -> `adminController.js`.
 *
 * 7. Simple Contribution Explanation:
 *    Maps every `/admin/...` browser URL to the right admin controller function that builds the page.
 * ============================================================================
 */

import { Router } from "express";
import {
  renderAdminDashboard,
  renderAdminProfile,
  renderAdminEventDetails,
  renderManagePostings,
  renderManageStudents,
  renderManageSportsMatches
} from "../../controllers/admin/adminController.js";

// Create an isolated Express Router for Admin pages.
const router = Router();

// Admin Dashboard, Profile, Event Details (with dynamic `:id` URL parameter), and Management pages.
router.get("/admin", renderAdminDashboard);
router.get("/admin/profile", renderAdminProfile);
router.get("/admin/events/:id", renderAdminEventDetails);
router.get("/admin/postings", renderManagePostings);
router.get("/admin/students", renderManageStudents);
router.get("/admin/sports-matches", renderManageSportsMatches);

export default router;
