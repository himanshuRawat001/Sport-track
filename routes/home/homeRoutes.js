/**
 * ============================================================================
 * FILE SUMMARY: /routes/home/homeRoutes.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `routes/home/homeRoutes.js` defines the root homepage route (`GET /`).
 *
 * 2. Responsibilities & URLs Handled:
 *    - `GET /` -> calls `renderHome` -> renders `views/home/index.ejs` public landing page.
 *
 * 3. Important Variables:
 *    - `router`: Express `Router` for the public homepage.
 *
 * 4. Connected Files:
 *    - `../index.js` (mounts `homeRoutes` on Express)
 *    - `../../controllers/home/homeController.js` (provides `renderHome`)
 *
 * 5. Data Flow (In & Out):
 *    - IN: HTTP `GET /` request when any visitor opens the website root URL.
 *    - OUT: Rendered HTML landing page returned to the browser.
 *
 * 6. Position in Overall Application Flow:
 *    Routing layer for the homepage: `routes/index.js` -> `homeRoutes.js` -> `homeController.js`.
 *
 * 7. Simple Contribution Explanation:
 *    Connects the main website address (`/`) to the homepage controller.
 * ============================================================================
 */

import { Router } from "express";
import { renderHome } from "../../controllers/home/homeController.js";

const router = Router();

// Root landing page route.
router.get("/", renderHome);

export default router;
