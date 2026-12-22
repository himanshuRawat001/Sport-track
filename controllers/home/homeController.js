/**
 * ============================================================================
 * FILE SUMMARY: /controllers/home/homeController.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `controllers/home/homeController.js` handles rendering the public landing page
 *    (`GET /`) of the Track web application.
 *
 * 2. Responsibilities:
 *    - Passes the page title, active navigation key, hero photograph path, and initial
 *      empty placeholders (`posts: []`, `featuredEvent: null`) to `views/home/index.ejs`.
 *
 * 3. Important Functions:
 *    - `renderHome(req, res)`: Renders `views/home/index.ejs`.
 *
 * 4. Connected Files:
 *    - `../../routes/home/homeRoutes.js` (maps `GET /` to `renderHome`)
 *    - `../../models/store.js` (provides `HERO_IMAGE`)
 *    - `../../views/home/index.ejs` (template rendered to HTML)
 *    - `../../src/client/live-render.ts` (hydrates the live KPI counters, featured story,
 *      and campus event cards from Cloud Firestore once the page opens in the browser)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Express `req` and `res`, plus `HERO_IMAGE` from `models/store.js`.
 *    - OUT: Sends the rendered homepage HTML to the browser.
 *
 * 6. Position in Overall Application Flow:
 *    Controller layer for the public homepage: `homeRoutes.js` -> `homeController.js` -> `home/index.ejs`.
 *
 * 7. Simple Contribution Explanation:
 *    Serves the public magazine-style landing page with its hero image so visitors can
 *    browse live campus sports events right away.
 * ============================================================================
 */

import { HERO_IMAGE } from "../../models/store.js";

/**
 * Renders the public landing page (`/`).
 *
 * - Purpose: Sends the server-rendered homepage shell with the hero banner image.
 *   Live event cards and KPI stats are populated immediately on the client from Firestore.
 * - When & Where Called: Mapped to `GET /` in `routes/home/homeRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Interactions: Reads `HERO_IMAGE` from `models/store.js` and renders `views/home/index.ejs`.
 * - Returns: {void}
 */
export function renderHome(req, res) {
  res.render("home/index", {
    pageTitle: "Track — College Sports Events",
    activeNav: "home",
    heroImage: HERO_IMAGE,
    posts: [],
    featuredEvent: null
  });
}
