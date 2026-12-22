/**
 * ============================================================================
 * FILE SUMMARY: /routes/auth/authRoutes.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `routes/auth/authRoutes.js` maps the login page route and authentication
 *    REST API endpoints to `controllers/auth/authController.js`.
 *
 * 2. Responsibilities & URLs Handled:
 *    - `GET /login` -> calls `renderLogin` -> renders `views/auth/login.ejs` HTML page.
 *    - `POST /api/auth/session` -> calls `createSession` -> verifies Firebase `idToken`,
 *      sets signed `track_session` HttpOnly cookie, and returns JSON `{ authenticated, user, redirectUrl }`.
 *    - `POST /api/auth/logout` -> calls `destroySession` -> clears `track_session` cookie and returns JSON.
 *    - `GET /api/auth/me` -> calls `getCurrentSession` -> returns JSON with current session user or `null`.
 *
 * 3. Important Variables:
 *    - `router`: Express `Router` instance for auth pages and API endpoints.
 *
 * 4. Connected Files:
 *    - `../index.js` (mounts this router into Express)
 *    - `../../controllers/auth/authController.js` (handles each route)
 *    - `../../src/client/auth.ts` (sends `fetch()` calls to `/api/auth/session` and `/api/auth/logout`)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Browser visit to `/login` or JSON `fetch()` requests to `/api/auth/*`.
 *    - OUT: Login HTML page, `Set-Cookie` HTTP headers, or JSON authentication status.
 *
 * 6. Position in Overall Application Flow:
 *    Routing layer for Authentication: `routes/index.js` -> `authRoutes.js` -> `authController.js`.
 *
 * 7. Simple Contribution Explanation:
 *    Defines the URLs for visiting the login screen and for creating, checking, or ending
 *    a user's server login session.
 * ============================================================================
 */

import { Router } from "express";
import {
  renderLogin,
  createSession,
  destroySession,
  getCurrentSession
} from "../../controllers/auth/authController.js";

const router = Router();

// HTML page for Student and Admin login/sign-up.
router.get("/login", renderLogin);

// REST API endpoints called by `src/client/auth.ts` to synchronize Firebase login with the server cookie.
router.post("/api/auth/session", createSession);
router.post("/api/auth/logout", destroySession);
router.get("/api/auth/me", getCurrentSession);

export default router;
