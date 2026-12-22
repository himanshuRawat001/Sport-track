/**
 * ============================================================================
 * FILE SUMMARY: /routes/student/studentRoutes.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `routes/student/studentRoutes.js` defines the Student Portal page URLs and
 *    student-related REST API endpoints.
 *
 * 2. Responsibilities & URLs Handled:
 *    - `GET /student` -> calls `renderDashboard` -> renders `views/student/dashboard.ejs`.
 *    - `GET /student/profile` -> calls `renderProfile` -> renders `views/student/profile.ejs`.
 *    - `GET /student/onboarding` -> calls `renderOnboarding` -> redirects to `/student/profile?setup=1`.
 *    - `POST /api/enroll` -> calls `enrollSport` -> toggles sport enrollment in JSON.
 *    - `POST /api/students` -> calls `createStudentAction` -> returns HTTP 201 JSON `{ student }`.
 *    - `POST /api/students/:id` -> calls `updateStudentAction` -> returns JSON `{ student }`.
 *    - `DELETE /api/students/:id` -> calls `deleteStudentAction` -> returns JSON `{ deleted: true }`.
 *    - `POST /api/students/:id/logs` -> calls `addLogAction` -> returns HTTP 201 JSON `{ log, student }`.
 *
 * 3. Important Variables:
 *    - `router`: Express `Router` for `/student*`, `/api/enroll`, and `/api/students*`.
 *
 * 4. Connected Files:
 *    - `../index.js` (mounts this router into Express)
 *    - `../../controllers/student/studentController.js` (handles every route defined here)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Student page requests and JSON payloads for enrollment, profile updates, and logs.
 *    - OUT: Rendered student portal HTML pages, redirects, or JSON responses.
 *
 * 6. Position in Overall Application Flow:
 *    Routing layer for the Student Portal: `routes/index.js` -> `studentRoutes.js` -> `studentController.js`.
 *
 * 7. Simple Contribution Explanation:
 *    Wires up all `/student/...` URLs and student API actions to their functions in `studentController.js`.
 * ============================================================================
 */

import { Router } from "express";
import {
  renderDashboard,
  renderProfile,
  renderOnboarding,
  enrollSport,
  createStudentAction,
  updateStudentAction,
  deleteStudentAction,
  addLogAction
} from "../../controllers/student/studentController.js";

const router = Router();

// Student portal HTML pages (dashboard, athlete profile, and legacy onboarding redirect).
router.get("/student", renderDashboard);
router.get("/student/profile", renderProfile);
router.get("/student/onboarding", renderOnboarding);

// Server-side REST API routes for sport enrollment, student CRUD, and practice logs.
router.post("/api/enroll", enrollSport);
router.post("/api/students", createStudentAction);
router.post("/api/students/:id", updateStudentAction);
router.delete("/api/students/:id", deleteStudentAction);
router.post("/api/students/:id/logs", addLogAction);

export default router;
