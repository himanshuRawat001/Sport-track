/**
 * ============================================================================
 * FILE SUMMARY: /models/store.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `models/store.js` defines the server-side in-memory data store and helper
 *    constants used by the Express MVC models.
 *
 * 2. Responsibilities:
 *    - Exports `HERO_IMAGE`, the image path displayed on the home page hero banner.
 *    - Exports `store`, an in-memory JavaScript object with arrays for `sports`,
 *      `students`, and `matches`.
 *    - Exports `nextId(prefix)` to generate unique ID strings for legacy server records.
 *
 * 3. Important Variables & Functions:
 *    - `HERO_IMAGE`: Path string pointing to the editorial track photograph in `/src/assets/images/`.
 *    - `store`: In-memory arrays (`sports`, `students`, `matches`). Note: In the live
 *      application, real persistent data lives in Cloud Firestore (managed in `src/client/realtime-db.ts`),
 *      while this server-side `store` remains empty unless legacy `/api/sports`, `/api/students`,
 *      or `/api/matches` server endpoints are called.
 *    - `nextId(prefix)`: Generates short unique IDs (e.g., `"spt-m5k9z2-a1b2"`).
 *
 * 4. Connected Files:
 *    - `./models/sports/sportModel.js` (reads/writes `store.sports`)
 *    - `./models/student/studentModel.js` (reads/writes `store.students`)
 *    - `./models/matches/matchModel.js` (reads/writes `store.matches`)
 *    - `./controllers/home/homeController.js` (imports `HERO_IMAGE`)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Model functions read and mutate the arrays inside `store`.
 *    - OUT: Provides shared data references and unique IDs back to the models and home controller.
 *
 * 6. Position in Overall Application Flow:
 *    Server-side Model foundation layer. Sits underneath the MVC model files and supplies
 *    the hero image constant to `homeController.js`.
 *
 * 7. Simple Contribution Explanation:
 *    Supplies the homepage hero image path and acts as the server's temporary in-memory
 *    storage bucket for the Express MVC model layer (while live persistence uses Firestore).
 * ============================================================================
 */

// Public URL path for the main running-track photograph shown in the homepage hero section.
export const HERO_IMAGE = "/src/assets/images/editorial_hero_track_1795417153000.jpg";

// In-memory store object used by server-side MVC models (`sportModel`, `studentModel`, `matchModel`).
// Because these arrays live in server RAM (and start empty), live app data is stored and synced
// directly in Cloud Firestore via `src/client/realtime-db.ts`.
export const store = {
  sports: [],
  students: [],
  matches: []
};

/**
 * Generates a unique identifier string for in-memory server records.
 *
 * - Purpose: Creates readable, collision-resistant IDs without needing an external UUID library.
 * - When & Where Called: Called by `createSport`, `createMatch`, `createStudent`, and
 *   `addPerformanceLog` inside the `models/*` files whenever a server-side record is created.
 * - Parameters:
 *   @param {string} prefix - Short category tag such as `"spt"`, `"mat"`, `"stu"`, or `"log"`.
 * - Returns: {string} Formatted ID combining the prefix, base-36 timestamp, and 4 random characters.
 * - Side Effects / Interactions: Does not touch any database or API; uses `Date.now()` and `Math.random()`.
 */
export function nextId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
