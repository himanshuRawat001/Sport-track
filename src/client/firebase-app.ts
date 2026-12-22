import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { getFirestore, doc, getDocFromServer } from "firebase/firestore";
declare const TRACK_WEB_CONFIG: Record<string,string>;
const firebaseConfig = TRACK_WEB_CONFIG;

// Create the singleton Firebase App instance for the browser session.
const app = initializeApp(firebaseConfig);

// Connect to the specific named Cloud Firestore database (`configured database`)
// configured for this project instead of the default "(default)" database.
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

// Initialize Firebase Authentication so the app can sign students/admins in and track auth state.
export const auth = getAuth(app);

// Configure Google OAuth popup provider; `select_account` ensures users can choose which Google account to use.
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });


// Regular expressions matching `isValidId` / `isValidShortId` in `firestore.rules`:
// only alphanumeric characters, underscores, and hyphens are permitted in document IDs.
export const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
export const OPTIONAL_ID_PATTERN = /^[a-zA-Z0-9_-]*$/;

/**
 * Enumerates Firestore CRUD operations for structured diagnostic error reporting.
 */
export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write"
}

/**
 * Shape of the structured error payload logged and thrown by `handleFirestoreError`.
 */
export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

/**
 * Purpose: Wraps a failed Firestore operation with current authentication state and throws a JSON-serialized Error.
 * When/Where Called: Called in `catch` blocks inside `src/client/realtime-db.ts` whenever a Firestore read/write fails.
 * Parameters:
 *   - `error`: The caught error object or message from the Firestore SDK.
 *   - `operationType`: Which operation failed (`CREATE`, `UPDATE`, `DELETE`, `LIST`, `GET`, or `WRITE`).
 *   - `path`: The Firestore document/collection path involved (e.g., `"posts/post-123"`).
 * Returns: Never returns normally (`never`); always throws an `Error`.
 * Interactions: Reads `auth.currentUser` from Firebase Auth and logs to `console.error`.
 * Step-by-step:
 *   1. Extracts error message text and current signed-in user metadata (UID, email, verification flag, providers).
 *   2. Logs the full `FirestoreErrorInfo` JSON object to the browser console for debugging security rules.
 *   3. Throws a new `Error` containing the serialized JSON so upstream callers (e.g., `app.js` -> `formatError`) can react.
 */
export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const code = (error as {code?:string})?.code || "request-failed";
  throw new Error("Database " + operationType + " failed (" + code + ").");
}

/**
 * Purpose: Performs a lightweight server fetch on startup to confirm Firestore connectivity.
 * When/Where Called: Executed immediately (fire-and-forget) when this module loads in the browser.
 * Parameters: None.
 * Returns: Promise<void>.
 * Async/Await & Error Handling: Uses `async`/`await` with `getDocFromServer` to bypass local cache;
 * catches offline errors and logs a helpful configuration hint without crashing the app.
 */
async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
    }
  }
}
void testConnection();

/**
 * Purpose: Validates and trims a required Firestore document ID against length and character rules.
 * When/Where Called: Called directly or via `sanitizeShortId()` before reading/writing Firestore paths in `realtime-db.ts` and `auth.ts`.
 * Parameters:
 *   - `value`: Raw identifier string.
 *   - `maxLength`: Maximum allowed character length (defaults to 128, matching `isValidId` in `firestore.rules`).
 * Returns: Trimmed, validated ID string. Throws an `Error` if empty or containing disallowed characters.
 */
export function sanitizeId(value: string, maxLength = 128): string {
  const trimmed = value.trim().slice(0, maxLength);
  if (!trimmed || !ID_PATTERN.test(trimmed)) {
    throw new Error("Invalid identifier format.");
  }
  return trimmed;
}

/**
 * Purpose: Convenience wrapper around `sanitizeId` enforcing the 64-character short-ID limit (`isValidShortId` in `firestore.rules`).
 * Parameters: `value` — raw ID string.
 * Returns: Validated ID string (1–64 safe characters).
 */
export function sanitizeShortId(value: string): string {
  return sanitizeId(value, 64);
}

/**
 * Purpose: Cleans an optional ID field (such as `linkedStudentId` or `teamId`) without throwing if blank/invalid.
 * Parameters:
 *   - `value`: Optional raw string.
 *   - `maxLength`: Maximum allowed length (default 64).
 * Returns: Trimmed safe ID string, or `""` if missing or invalid.
 */
export function sanitizeOptionalId(value: string | undefined, maxLength = 64): string {
  const trimmed = (value || "").trim().slice(0, maxLength);
  if (!OPTIONAL_ID_PATTERN.test(trimmed)) {
    return "";
  }
  return trimmed;
}

/**
 * Purpose: Safely converts unknown input into a trimmed string bounded to `maxLength` characters.
 * When/Where Called: Used throughout `realtime-db.ts` and `auth.ts` so payloads never violate `firestore.rules` string length caps.
 * Parameters:
 *   - `value`: Raw input (usually from a form or Auth profile).
 *   - `maxLength`: Maximum string length permitted by Firestore rules.
 *   - `fallback`: Default string used when `value` is not a string.
 * Returns: Trimmed string slice within `maxLength`.
 */
export function sanitizeText(value: unknown, maxLength: number, fallback = ""): string {
  const str = typeof value === "string" ? value.trim() : fallback;
  return str.slice(0, maxLength);
}

/**
 * Purpose: Generates a unique, URL/Firestore-safe short document ID for newly created events, teams, logs, matches, or sports.
 * When/Where Called: Called by `realtime-db.ts` mutation functions (e.g., `createPost`, `scheduleMatch`).
 * Parameters: `prefix` — short category label such as `"post"`, `"team"`, `"spt"`, `"mat"`, or `"log"`.
 * Returns: String formatted like `"post-m4k9x2-ab3d"` guaranteed to match `^[a-zA-Z0-9_-]+$` and <= 64 chars.
 */
export function generateShortId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 10) || "doc";
  // Base-36 timestamp + 4 random chars avoids collisions while keeping IDs compact and readable.
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${cleanPrefix}-${stamp}-${rand}`.slice(0, 64);
}
