import crypto from "crypto";
import { demo, firebaseConfig } from '../../config.js';
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId || '(default)';
export const SESSION_COOKIE_NAME = demo ? 'track_demo' : 'track_session';
const SESSION_SECRET = demo ? crypto.randomBytes(32) : process.env.SESSION_SECRET;

// Google's official endpoint publishing public x509 certificates used to verify Firebase ID tokens.
const GOOGLE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

// In-memory cache for Google's public keys so we don't fetch them on every single request.
let cachedCerts = null;
let cachedCertsExpiresAt = 0;


/**
 * Decodes a Base64URL-encoded string (used in JWT tokens and signed cookies) into a Node Buffer.
 *
 * - Purpose: JWTs use `-` and `_` instead of `+` and `/`, and omit trailing `=` padding.
 * - When & Where Called: Called internally by `verifyFirebaseIdToken` and `verifySessionToken`.
 * - Parameters:
 *   @param {string} str - Base64URL-encoded string.
 * - Returns: {Buffer} Decoded raw bytes.
 */
function base64UrlDecode(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, "base64");
}

/**
 * Encodes a Buffer or string into URL-safe Base64URL format without padding.
 *
 * - Purpose: Formats signed session payloads and HMAC signatures safely for HTTP cookies.
 * - When & Where Called: Called internally by `signSessionToken` and `verifySessionToken`.
 * - Parameters:
 *   @param {Buffer|string} buf - Data to encode.
 * - Returns: {string} Base64URL-encoded string.
 */
function base64UrlEncode(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Fetches and caches Google's public x509 signing certificates used to verify Firebase ID tokens.
 *
 * - Purpose: Allows our Express backend to verify Firebase JWT signatures without `firebase-admin`.
 * - When & Where Called: Called internally by `verifyFirebaseIdToken`.
 * - Parameters: None.
 * - Interactions: Makes an HTTPS `fetch()` request to Google's public certificate metadata endpoint.
 * - Async / Error Handling: Uses `async`/`await`. Throws an `Error` if Google's endpoint returns a non-OK status.
 * - Step-by-step execution:
 *   1. Checks if `cachedCerts` exists and has not expired yet; returns cached certs immediately if valid.
 *   2. Otherwise fetches fresh certificates from `GOOGLE_CERTS_URL`.
 *   3. Reads the HTTP `cache-control: max-age=...` header to compute when the cache should expire.
 *   4. Saves and returns the dictionary of `{ keyId: pemCertificate }`.
 * - Returns: {Promise<Record<string, string>>} Map of Key IDs (`kid`) to PEM public certificates.
 */
async function getGooglePublicCerts() {
  const now = Date.now();
  if (cachedCerts && now < cachedCertsExpiresAt) {
    return cachedCerts;
  }

  const response = await fetch(GOOGLE_CERTS_URL);
  if (!response.ok) {
    throw new Error("Unable to retrieve Google public signing keys.");
  }

  const cacheControl = response.headers.get("cache-control") || "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSeconds = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;

  cachedCerts = await response.json();
  cachedCertsExpiresAt = now + Math.max(60, maxAgeSeconds) * 1000;
  return cachedCerts;
}

/**
 * Verifies a Firebase Authentication ID token (JWT) sent from the browser.
 *
 * - Purpose: Proves that the token is genuinely issued by Firebase for this project, has not
 *   been altered, has not expired, and belongs to a verified email account.
 * - When & Where Called: Called by `attachAuthSession` (when a `Bearer` header is used) and
 *   `createSession` in `controllers/auth/authController.js` during `POST /api/auth/session`.
 * - Parameters:
 *   @param {string} idToken - Raw JWT string returned by `user.getIdToken()` in the browser.
 * - Interactions: Calls `getGooglePublicCerts()` and uses Node's built-in `crypto` RSA-SHA256 verifier.
 * - Async / Error Handling: Uses `async`/`await` because fetching Google certificates is asynchronous.
 *   Throws descriptive `Error` messages whenever any check fails (caught by controller to return 401).
 * - Step-by-step execution:
 *   1. Validates `idToken` is a non-empty string with 3 dot-separated JWT parts (`header.payload.signature`).
 *   2. Decodes and parses the JSON header and payload.
 *   3. Checks the signing algorithm is `RS256` and a `kid` (Key ID) is present.
 *   4. Fetches Google's public PEM certificate matching `header.kid`.
 *   5. Verifies the RSA-SHA256 cryptographic signature over `headerB64.payloadB64`.
 *   6. Validates claims: `aud` (audience = projectId), `iss` (issuer = securetoken.google.com/projectId),
 *      `sub` (valid Firebase UID), `exp` (not expired), and `email_verified === true`.
 *   7. Returns a clean normalized user profile object.
 * - Returns: {Promise<{ uid: string, email: string, emailVerified: boolean, displayName: string, photoURL: string }>}
 */
export async function verifyFirebaseIdToken(idToken) {
  if (demo) {
    if (!['demo-student','demo-admin'].includes(idToken)) throw Error('Unknown demo account');
    const role = idToken.slice(5);
    return {uid:idToken,email:role+'@example.test',emailVerified:true,displayName:'Demo '+role,photoURL:''};
  }
  if (!idToken || typeof idToken !== "string") {
    throw new Error("Missing Firebase ID token.");
  }

  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed ID token.");
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString("utf8"));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString("utf8"));
  } catch {
    throw new Error("Invalid ID token encoding.");
  }

  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported ID token algorithm.");
  }

  const certs = await getGooglePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error("Unknown ID token signing key.");
  }

  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signature = base64UrlDecode(signatureB64);
  const validSig = verifier.verify(certPem, signature);
  if (!validSig) {
    throw new Error("Invalid ID token signature.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error("ID token audience mismatch.");
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error("ID token issuer mismatch.");
  }
  if (!payload.sub || typeof payload.sub !== "string" || payload.sub.length > 128) {
    throw new Error("ID token subject is invalid.");
  }
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("ID token has expired.");
  }
  if (payload.email_verified !== true || !payload.email) {
    throw new Error("Please verify your email address before signing in.");
  }

  return {
    uid: payload.sub,
    email: String(payload.email),
    emailVerified: true,
    displayName: String(payload.name || payload.email.split("@")[0]).slice(0, 100),
    photoURL: typeof payload.picture === "string" ? payload.picture.slice(0, 500) : ""
  };
}

/**
 * Checks Cloud Firestore via REST API to see if an `/admins/{uid}` document exists for this user.
 *
 * - Purpose: Confirms whether a Firebase user was registered in the Firestore `admins` collection.
 * - When & Where Called: Called internally by `isAuthorizedAdmin` when `idToken` is available.
 * - Parameters:
 *   @param {string} uid - Firebase user ID.
 *   @param {string} idToken - User's Firebase ID token, sent as `Authorization: Bearer` so Firestore
 *     Security Rules authorize the read as that user.
 * - Interactions: Sends a `GET` request to Google's Firestore REST API for `/documents/admins/{uid}`.
 * - Async / Error Handling: Uses `async`/`await` with `try/catch`; returns `false` if the network
 *   call fails or the document does not exist (`!res.ok`).
 * - Returns: {Promise<boolean>} `true` if `/admins/{uid}` exists and is readable, else `false`.
 */
async function checkFirestoreAdminGrant(uid, idToken) {
  if (!uid || !idToken || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) return false;
  try {
    const dbName = encodeURIComponent(FIRESTORE_DATABASE_ID);
    const apiKeyParam = firebaseConfig.apiKey
      ? `?key=${encodeURIComponent(firebaseConfig.apiKey)}`
      : "";
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID
    )}/databases/${dbName}/documents/admins/${encodeURIComponent(uid)}${apiKeyParam}`;
    const res = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${idToken}` }
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function isAuthorizedAdmin(decodedToken, idToken = '') {
  if (!decodedToken?.emailVerified) return false;
  if (demo) return decodedToken.uid === 'demo-admin';
  return checkFirestoreAdminGrant(decodedToken.uid,idToken);
}

/**
 * Creates a tamper-proof signed session token string to store in an HTTP cookie.
 *
 * - Purpose: Signs user session data (`uid`, `email`, `role`, `portal`, etc.) with HMAC-SHA256
 *   so the browser cannot fake `role: "admin"` by editing its cookies.
 * - When & Where Called: Called by `createSession` in `controllers/auth/authController.js`.
 * - Parameters:
 *   @param {object} sessionData - User profile and portal/role metadata.
 * - Step-by-step execution:
 *   1. Adds an `exp` (expiration) timestamp 24 hours in the future.
 *   2. Encodes the JSON payload as Base64URL.
 *   3. Computes an HMAC-SHA256 signature using `SESSION_SECRET`.
 *   4. Joins them as `<encodedPayload>.<signature>`.
 * - Returns: {string} Signed session token.
 */
export function signSessionToken(sessionData) {
  const payload = {
    ...sessionData,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 // 24 hours
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const hmac = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(encodedPayload)
    .digest();
  const signature = base64UrlEncode(hmac);
  return `${encodedPayload}.${signature}`;
}

/**
 * Validates a `track_session` cookie token and extracts the stored user session object.
 *
 * - Purpose: Verifies the HMAC-SHA256 signature and expiration time of the session cookie on
 *   every incoming HTTP request.
 * - When & Where Called: Called by `attachAuthSession` in `controllers/auth/authController.js`.
 * - Parameters:
 *   @param {string} token - Raw cookie value from `req.headers.cookie`.
 * - Step-by-step execution:
 *   1. Splits `<encodedPayload>.<signature>`.
 *   2. Recomputes the expected HMAC-SHA256 signature using `SESSION_SECRET`.
 *   3. Compares signatures with `crypto.timingSafeEqual` (prevents timing attacks).
 *   4. Decodes JSON payload and checks `exp` is still in the future.
 * - Returns: {object|null} The verified session user object, or `null` if invalid/expired.
 */
export function verifySessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [encodedPayload, signature] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac("sha256", SESSION_SECRET).update(encodedPayload).digest()
  );

  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const data = JSON.parse(base64UrlDecode(encodedPayload).toString("utf8"));
    if (!data || typeof data.exp !== "number" || data.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

/**
 * Parses the raw HTTP `Cookie` header string into a key-value dictionary object.
 *
 * - Purpose: Express does not include a cookie parser by default; this lightweight function
 *   reads `req.headers.cookie` without needing an extra `cookie-parser` npm dependency.
 * - When & Where Called: Called by `attachAuthSession` in `controllers/auth/authController.js`.
 * - Parameters:
 *   @param {string|undefined} cookieHeader - Raw `req.headers.cookie` string (e.g., `"a=1; track_session=..."`).
 * - Returns: {Record<string, string>} Object mapping decoded cookie names to values.
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return cookies;
  cookieHeader.split(";").forEach((pair) => {
    const idx = pair.indexOf("=");
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      cookies[key] = decodeURIComponent(val);
    }
  });
  return cookies;
}
