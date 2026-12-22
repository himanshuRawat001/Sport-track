/**
 * ============================================================================
 * FILE SUMMARY: /routes/index.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `routes/index.js` is the central route registry that mounts all modular Express
 *    route files onto the main `app` instance.
 *
 * 2. Responsibilities:
 *    - Imports each feature router (`homeRoutes`, `authRoutes`, `studentRoutes`,
 *      `sportRoutes`, `matchRoutes`, `adminRoutes`).
 *    - Attaches all of them to the Express application via `registerRoutes(app)`.
 *
 * 3. Important Functions & URLs Handled:
 *    - `registerRoutes(app)`: Mounts routers covering:
 *      - `/` (`homeRoutes`)
 *      - `/login`, `/api/auth/*` (`authRoutes`)
 *      - `/student*`, `/api/enroll`, `/api/students*` (`studentRoutes`)
 *      - `/sports`, `/api/sports*` (`sportRoutes`)
 *      - `/api/matches*` (`matchRoutes`)
 *      - `/admin*` (`adminRoutes`)
 *
 * 4. Connected Files:
 *    - `../server.js` (calls `registerRoutes(app)` during startup)
 *    - `./home/homeRoutes.js`, `./auth/authRoutes.js`, `./student/studentRoutes.js`,
 *      `./sports/sportRoutes.js`, `./matches/matchRoutes.js`, `./admin/adminRoutes.js`
 *
 * 5. Data Flow (In & Out):
 *    - IN: Express `app` passed from `server.js`, and incoming HTTP requests routed through it.
 *    - OUT: Dispatches matching HTTP requests to the appropriate sub-router and controller.
 *
 * 6. Position in Overall Application Flow:
 *    Central Routing Switchboard: sits immediately after middleware in `server.js` and
 *    before individual feature routers/controllers.
 *
 * 7. Simple Contribution Explanation:
 *    Connects every feature's route file to the main server in one place so `server.js`
 *    stays clean and organized.
 * ============================================================================
 */

import homeRoutes from "./home/homeRoutes.js";
import authRoutes from "./auth/authRoutes.js";
import studentRoutes from "./student/studentRoutes.js";
import sportRoutes from "./sports/sportRoutes.js";
import matchRoutes from "./matches/matchRoutes.js";
import adminRoutes from "./admin/adminRoutes.js";

/**
 * Registers all application page routers and REST API routers on the Express app.
 *
 * - Purpose: Attaches every Express `Router` module so incoming URLs resolve to their controllers.
 * - When & Where Called: Called once during startup in `server.js`.
 * - Parameters:
 *   @param {import("express").Express} app - The main Express application instance.
 * - Returns: {void}
 */
export function registerRoutes(app) {
  app.use(homeRoutes);
  app.use(authRoutes);
  app.use(studentRoutes);
  app.use(sportRoutes);
  app.use(matchRoutes);
  app.use(adminRoutes);
}
