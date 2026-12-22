/**
 * ============================================================================
 * FILE SUMMARY: /server.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `server.js` is the main entry point for the Node.js / Express backend
 *    server of the "Track" College Sports Management & Performance Tracking app.
 *
 * 2. Responsibilities:
 *    - Creates and configures the Express web application (`app`).
 *    - Sets up the EJS (Embedded JavaScript) template engine to render HTML pages.
 *    - Serves static files (CSS, bundled browser JS, images) from `/public` and `/src/assets`.
 *    - Registers global middleware for JSON/form parsing, cache-busting asset versions,
 *      and reading the user's authentication session cookie on every request.
 *    - Connects all application routes via `registerRoutes(app)`.
 *    - Starts listening for HTTP traffic on port 3000 (or `process.env.PORT`).
 *
 * 3. Important Variables & Functions Used:
 *    - `app`: The main Express application instance.
 *    - `PORT`: Port number read from the `PORT` environment variable (defaults to `3000`).
 *    - `ASSET_VERSION`: Timestamp string created at server boot for cache-busting CSS/JS links.
 *    - `attachAuthSession`: Global middleware imported from `controllers/auth/authController.js`.
 *    - `registerRoutes`: Route-mounting function imported from `routes/index.js`.
 *
 * 4. Connected Files:
 *    - `./routes/index.js` (mounts all page and API route modules)
 *    - `./controllers/auth/authController.js` (provides `attachAuthSession` middleware)
 *    - `./views/*.ejs` (EJS HTML templates rendered by Express)
 *    - `./public/*` & `./src/assets/*` (static files served directly to browsers)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Incoming HTTP requests from a user's browser (page visits, form posts, fetch API calls).
 *    - PROCESS: Requests pass sequentially through Express middleware (JSON parser -> static
 *      file server -> `assetVersion` attachment -> `attachAuthSession` cookie check -> matched route).
 *    - OUT: Rendered HTML pages (via EJS), static assets (CSS/JS/images), or JSON responses.
 *
 * 6. Position in Overall Application Flow:
 *    Layer 1 (Entry Point). Every HTTP request to the website enters `server.js` first before
 *    moving to `routes/index.js` -> controllers -> views/models.
 *
 * 7. Simple Contribution Explanation:
 *    Think of `server.js` as the front door and reception desk of the backend: it opens the
 *    server port, prepares shared tools (like cookie reading and template rendering), and hands
 *    every visitor request off to the right route handler.
 * ============================================================================
 */

import 'dotenv/config';
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { registerRoutes } from "./routes/index.js";
import { attachAuthSession } from "./controllers/auth/authController.js";

// In ES Modules (`"type": "module"` in package.json), `__filename` and `__dirname`
// do not exist automatically like in older CommonJS Node.js files.
// `import.meta.url` gives this file's URL, and `fileURLToPath` converts it to a normal path.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Create the Express application instance that will handle HTTP requests and responses.
const app = express();

// Environment Variables: `process.env.PORT` lets the hosting platform choose a port.
// If `PORT` is not set in the environment, fall back to port 3000.
const PORT = Number(process.env.PORT) || 3000;

// Tell Express it sits behind a reverse proxy (common in cloud hosting) so `req.secure`
// and HTTPS detection work accurately when setting secure session cookies.
app.set("trust proxy", 1);

// Configure EJS Rendering:
// Tells Express to use `.ejs` files when a controller calls `res.render("viewName", data)`.
app.set("view engine", "ejs");
// Points Express to the `/views` folder where all `.ejs` page templates and partials live.
app.set("views", path.join(__dirname, "views"));

// Generate one version string when the server starts (e.g., "1733664000000").
// EJS templates append `?v=<%= assetVersion %>` to CSS/JS URLs so browsers load fresh files after restarts.
const ASSET_VERSION = String(Date.now());

// Middleware: Functions that run in order on incoming requests BEFORE routes handle them.

// Parses incoming JSON request bodies (for example, `POST /api/auth/session` sending `{ idToken }`)
// and stores the parsed object in `req.body`.
app.use(express.json());

// Parses URL-encoded HTML form submissions and places form fields into `req.body`.
app.use(express.urlencoded({ extended: true }));

// Serves static files from `/public` directly (e.g., `/css/styles.css`, `/js/firebase-auth.js`, `/js/app.js`).
app.use(express.static(path.join(__dirname, "public")));

// Serves uploaded/generated editorial images from `/src/assets` when requested under `/src/assets/...`.
app.use("/src/assets", express.static(path.join(__dirname, "src/assets")));

// Custom Middleware: Injects `assetVersion` into `res.locals` so every EJS template can read `<%= assetVersion %>`.
// `next()` passes control to the next middleware in the chain.
app.use((req, res, next) => {
  res.locals.assetVersion = ASSET_VERSION;
  next();
});

// Authentication Middleware: Runs on every request to read the `track_session` cookie (or Bearer token),
// verify it, and attach the logged-in user object to `req.authUser` and `res.locals.authUser`.
app.use(attachAuthSession);

// Attach all page routes (`/`, `/login`, `/sports`, `/student/*`, `/admin/*`) and `/api/*` endpoints.
// Legacy memory-only API routes are not used by the live pages.
app.use('/api', (req,res,next) => req.path.startsWith('/auth/') ? next() : res.sendStatus(404));
registerRoutes(app);

// Start the HTTP server on `127.0.0.1` (local connections only).
// Once ready, Node invokes the callback function and logs the startup URL.
app.listen(PORT, "127.0.0.1", () => {
  console.log(`Track MVC server listening on http://127.0.0.1:${PORT}`);
});
