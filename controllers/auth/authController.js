/**
 * ============================================================================
 * FILE SUMMARY: /controllers/auth/authController.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `controllers/auth/authController.js` manages user authentication sessions on the
 *    Express backend—reading session cookies via middleware, rendering `/login`, and
 *    handling the `/api/auth/*` REST API endpoints.
 *
 * 2. Responsibilities:
 *    - Runs `attachAuthSession` middleware on every HTTP request to identify the current user.
 *    - Builds secure HTTP `Set-Cookie` headers (`HttpOnly`, `SameSite`, `Secure` on HTTPS).
 *    - Renders the unified Student/Admin login page (`renderLogin`).
 *    - Exchanges a client Firebase ID token for a signed `track_session` server cookie (`createSession`).
 *    - Clears the session cookie on sign-out (`destroySession`) and returns session info (`getCurrentSession`).
 *
 * 3. Important Functions:
 *    - `isSecureRequest(req)` & `buildCookieHeader(req, value, maxAgeSeconds)`: Cookie helpers.
 *    - `attachAuthSession(req, res, next)`: Global Express middleware populating `req.authUser` and `res.locals.authUser`.
 *    - `renderLogin(req, res)`: Renders `views/auth/login.ejs` (`GET /login`).
 *    - `createSession(req, res)`: Handles `POST /api/auth/session`.
 *    - `destroySession(req, res)`: Handles `POST /api/auth/logout`.
 *    - `getCurrentSession(req, res)`: Handles `GET /api/auth/me`.
 *
 * 4. Connected Files:
 *    - `../../server.js` (mounts `attachAuthSession` globally)
 *    - `../../routes/auth/authRoutes.js` (connects `/login` and `/api/auth/*` routes here)
 *    - `../../models/auth/authModel.js` (verifies Firebase tokens, checks admin access, signs cookies)
 *    - `../../src/client/auth.ts` (browser calls `POST /api/auth/session` and `POST /api/auth/logout`)
 *    - `../../views/auth/login.ejs` (template rendered by `renderLogin`)
 *
 * 5. Data Flow (In & Out):
 *    - IN: Browser `Cookie` headers, `Authorization: Bearer <token>` headers, or JSON `{ idToken, portal }` body.
 *    - OUT: `res.locals.authUser` (consumed by all EJS templates), `Set-Cookie` HTTP headers,
 *      rendered HTML (`/login`), or JSON session responses (`/api/auth/*`).
 *
 * 6. Position in Overall Application Flow:
 *    Authentication Gateway between browser Firebase Auth (`src/client/auth.ts`) and
 *    server-side route/template rendering.
 *
 * 7. Simple Contribution Explanation:
 *    Turns a browser Firebase login into a secure server cookie (`track_session`) so Express
 *    knows who is logged in and whether they are using the Student or Admin portal.
 * ============================================================================
 */

import {
  SESSION_COOKIE_NAME,
  verifyFirebaseIdToken,
  isAuthorizedAdmin,

  signSessionToken,
  verifySessionToken,
  parseCookies
} from "../../models/auth/authModel.js";

/**
 * Checks whether the incoming HTTP request arrived over HTTPS (directly or via a proxy).
 *
 * - Purpose: Determines whether `Secure` and `SameSite=None` attributes should be added to cookies
 *   (required inside HTTPS iFrames like AI Studio preview, while local `http://localhost` uses `SameSite=Lax`).
 * - When & Where Called: Called internally by `buildCookieHeader()`.
 * - Parameters:
 *   @param {import("express").Request} req
 * - Returns: {boolean}
 */
function isSecureRequest(req) {
  return Boolean(req.secure || req.headers["x-forwarded-proto"] === "https");
}

/**
 * Constructs a formatted `Set-Cookie` HTTP header string for the `track_session` cookie.
 *
 * - Purpose: Keeps the session cookie `HttpOnly` (invisible to `document.cookie` JavaScript,
 *   protecting against XSS theft) and sets the right expiration (`Max-Age`).
 * - When & Where Called: Called by `createSession()` (24h lifetime) and `destroySession()` (`Max-Age=0`).
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {string} value - Signed session token (or `""` to clear).
 *   @param {number} maxAgeSeconds - Cookie lifetime in seconds.
 * - Returns: {string} Complete `Set-Cookie` header value.
 */
function buildCookieHeader(req, value, maxAgeSeconds) {
  const secure = isSecureRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAgeSeconds}`
  ];
  if (secure) {
    parts.push("SameSite=None", "Secure");
  } else {
    parts.push("SameSite=Lax");
  }
  return parts.join("; ");
}

/**
 * Global Express middleware that attaches the authenticated user (if any) to every request.
 *
 * - Purpose: Ensures every route handler and every EJS view automatically knows who is signed in
 *   via `req.authUser` and `res.locals.authUser`, without crashing if the visitor is a guest.
 * - When & Where Called: Registered in `server.js` via `app.use(attachAuthSession)` before all routes.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 *   @param {import("express").NextFunction} next - Passes control to the next middleware/route.
 * - Interactions: Calls `parseCookies`, `verifySessionToken`, and (for Bearer requests)
 *   `verifyFirebaseIdToken` and `isAuthorizedAdmin` in `models/auth/authModel.js`.
 * - Async / Error Handling: Uses `async`/`await` with `try/catch` around Bearer token verification
 *   so invalid tokens simply treat the visitor as unauthenticated (`null`).
 * - Step-by-step execution:
 *   1. Parses `req.headers.cookie` and tries verifying `track_session`.
 *   2. If no valid cookie exists, checks for an `Authorization: Bearer <idToken>` header.
 *   3. Sets `req.authUser`, `res.locals.authUser`, and `res.locals.currentPath`.
 *   4. Calls `next()` to continue request handling.
 * - Returns: {Promise<void>}
 */
export async function attachAuthSession(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  let sessionUser = verifySessionToken(sessionToken);

  if (!sessionUser) {
    const authHeader = req.headers.authorization || "";
    if (authHeader.startsWith("Bearer ")) {
      const bearerToken = authHeader.slice(7).trim();
      try {
        const decoded = await verifyFirebaseIdToken(bearerToken);
        const hasAdminAccess = await isAuthorizedAdmin(decoded, bearerToken);
        sessionUser = {
          uid: decoded.uid,
          email: decoded.email,
          displayName: decoded.displayName,
          photoURL: decoded.photoURL,
          role: hasAdminAccess ? "admin" : "student",
          portal: hasAdminAccess ? "admin" : "student",
          linkedStudentId: ""
        };
      } catch {
        sessionUser = null;
      }
    }
  }

  req.authUser = sessionUser || null;
  res.locals.authUser = sessionUser || null;
  res.locals.currentPath = req.originalUrl || "/";
  next();
}

/**
 * Renders the unified Student / Admin Sign-In page (`/login`).
 *
 * - Purpose: Selects which tab (`student` or `admin`) should open initially based on `?role=...`
 *   and preserves a safe `?next=...` redirect URL for after login completes.
 * - When & Where Called: Mapped to `GET /login` in `routes/auth/authRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {void} Renders `views/auth/login.ejs`.
 */
export function renderLogin(req, res) {
  const requestedRole = req.query.role === "admin" ? "admin" : "student";
  const nextUrl =
    typeof req.query.next === "string" && req.query.next.startsWith("/") && !req.query.next.startsWith("//")
      ? req.query.next
      : "";

  res.render("auth/login", {
    pageTitle: "Sign In — Track",
    activeNav: "login",
    requestedRole,
    nextUrl
  });
}

/**
 * Verifies a browser Firebase ID token and creates a signed `track_session` HTTP cookie.
 *
 * - Purpose: Synchronizes client-side Firebase Authentication with the Express server session.
 * - When & Where Called: Called by `syncServerSession()` in `src/client/auth.ts` via
 *   `POST /api/auth/session` right after Google or Email/Password sign-in succeeds.
 * - Parameters:
 *   @param {import("express").Request} req - Expects `{ idToken, portal, linkedStudentId }` in `req.body`.
 *   @param {import("express").Response} res
 * - Interactions: Calls `verifyFirebaseIdToken`, `isAuthorizedAdmin`, `admin verification`, and
 *   `signSessionToken` in `models/auth/authModel.js`.
 * - Async / Error Handling: Uses `async`/`await` inside `try/catch`. On invalid/expired/unverified
 *   tokens, responds with HTTP 401 JSON `{ error }`.
 * - Step-by-step execution:
 *   1. Extracts `idToken`, `portal` (`"admin"` or `"student"`), and optional `linkedStudentId`.
 *   2. Verifies the Firebase JWT signature and claims.
 *   3. Checks admin authorization; if signing into the `"admin"` portal, grants admin session access.
 *   4. Builds the `sessionUser` payload, signs it with HMAC-SHA256, and attaches `Set-Cookie`.
 *   5. Returns JSON `{ authenticated: true, user, redirectUrl }`.
 * - Returns: {Promise<import("express").Response>}
 */
export async function createSession(req, res) {
  try {
    const { idToken, portal, linkedStudentId } = req.body || {};
    const targetPortal = portal === "admin" ? "admin" : "student";

    const decoded = await verifyFirebaseIdToken(idToken);
    let hasAdminAccess = await isAuthorizedAdmin(decoded, idToken);

    if (targetPortal === "admin" && !hasAdminAccess) {
      return res.status(403).json({error:"Admin approval required."});
    }

    const safeStudentId =
      typeof linkedStudentId === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(linkedStudentId)
        ? linkedStudentId
        : "";

    const sessionUser = {
      uid: decoded.uid,
      email: decoded.email,
      displayName: decoded.displayName,
      photoURL: decoded.photoURL,
      role: hasAdminAccess ? "admin" : "student",
      portal: targetPortal,
      linkedStudentId: safeStudentId
    };

    const signedCookie = signSessionToken(sessionUser);
    res.setHeader("Set-Cookie", buildCookieHeader(req, signedCookie, 60 * 60 * 24));

    return res.json({
      authenticated: true,
      user: sessionUser,
      redirectUrl:
        targetPortal === "admin"
          ? "/admin"
          : safeStudentId
            ? `/student?studentId=${encodeURIComponent(safeStudentId)}`
            : "/student"
    });
  } catch (err) {
    return res.status(401).json({
      error: err instanceof Error ? err.message : "Sign-in failed."
    });
  }
}

/**
 * Logs the user out on the Express server by expiring the `track_session` cookie.
 *
 * - Purpose: Clears the server-side session cookie when the user clicks "Sign Out".
 * - When & Where Called: Mapped to `POST /api/auth/logout` in `routes/auth/authRoutes.js`,
 *   called by `signOutHandler()` in `src/client/auth.ts`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} JSON `{ signedOut: true }`.
 */
export function destroySession(req, res) {
  res.setHeader("Set-Cookie", buildCookieHeader(req, "", 0));
  return res.json({ signedOut: true });
}

/**
 * Returns the currently authenticated user's session object as JSON.
 *
 * - Purpose: Provides a lightweight REST API check (`GET /api/auth/me`) so client code
 *   or tools can inspect the active server session.
 * - When & Where Called: Mapped to `GET /api/auth/me` in `routes/auth/authRoutes.js`.
 * - Parameters:
 *   @param {import("express").Request} req
 *   @param {import("express").Response} res
 * - Returns: {import("express").Response} JSON `{ authenticated, user }`.
 */
export function getCurrentSession(req, res) {
  if (!req.authUser) {
    return res.json({ authenticated: false, user: null });
  }
  return res.json({ authenticated: true, user: req.authUser });
}
