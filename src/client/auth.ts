declare const TRACK_DEMO: boolean;
import {
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  sendEmailVerification,
  signOut,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  type User
} from "firebase/auth";
import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  serverTimestamp
} from "firebase/firestore";
import {
  db,
  auth,
  googleProvider,

  OPTIONAL_ID_PATTERN,
  OperationType,
  handleFirestoreError,
  sanitizeId
} from "./firebase-app";
import {
  startRealtimeSubscriptions,
  syncAdminRealtimeContext,
  clearUserScopedSubscriptions,
  subscribeLiveState
} from "./realtime-db";
import { renderLivePage } from "./live-render";

interface UserProfileDoc {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  role: "student" | "admin";
  linkedStudentId?: string;
  college?: string;
  course?: string;
  duration?: string;
  weight?: string;
  height?: string;
  age?: number;
  sportsPlayed?: string[];
  bio?: string;
  profileCompleted?: boolean;
  designation?: string;
  department?: string;
  adminRole?: string;
  officeLocation?: string;
  contactNumber?: string;
  adminProfileCompleted?: boolean;
}

type PortalRole = "student" | "admin";
type AuthMode = "signin" | "signup";
type AuthMethod = "email" | "google";

interface PendingAuthContext {
  portal: PortalRole;
  linkedStudentId: string;
  nextUrl: string;
  authMethod: AuthMethod;
}

// Key used in `sessionStorage` to remember which portal tab (`student` or `admin`)
// a newly registered user was trying to enter while waiting for email verification.
const PENDING_VERIFY_STORAGE_KEY = "track_pending_verification_ctx";

/**
 * Purpose: Persists pending email-verification portal context in memory and `sessionStorage`.
 * When/Where Called: Called by `openVerifyEmailPanel()` when a user needs to verify their email,
 * and cleared (`null`) once `finalizeAuthenticatedPortal()` succeeds.
 */
function savePendingVerificationContext(ctx: PendingAuthContext | null): void {
  pendingVerificationContext = ctx;
  try {
    if (ctx) {
      sessionStorage.setItem(PENDING_VERIFY_STORAGE_KEY, JSON.stringify(ctx));
    } else {
      sessionStorage.removeItem(PENDING_VERIFY_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted storage
  }
}

/**
 * Purpose: Restores previously saved email-verification context if the user refreshes `/login`.
 */
function loadPendingVerificationContext(): PendingAuthContext | null {
  if (pendingVerificationContext) return pendingVerificationContext;
  try {
    const raw = sessionStorage.getItem(PENDING_VERIFY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingAuthContext>;
    if (parsed && (parsed.portal === "admin" || parsed.portal === "student")) {
      pendingVerificationContext = {
        portal: parsed.portal,
        linkedStudentId: typeof parsed.linkedStudentId === "string" ? parsed.linkedStudentId : "",
        nextUrl: typeof parsed.nextUrl === "string" ? parsed.nextUrl : "",
        authMethod: parsed.authMethod === "google" ? "google" : "email"
      };
      return pendingVerificationContext;
    }
  } catch {
    // Ignore malformed storage
  }
  return null;
}

let pendingVerificationContext: PendingAuthContext | null = null;
// Mutex flag preventing double-clicks from launching concurrent login/signup requests.
let isAuthRequestInFlight = false;
let onboardingHydrateCallback: ((profile: UserProfileDoc, user: User) => void) | null = null;
let adminProfileHydrateCallback: ((profile: UserProfileDoc, user: User) => void) | null = null;
const REMEMBER_EMAIL_STORAGE_PREFIX = "track_remembered_email_";

/**
 * Purpose: Reads the user's last remembered email for a portal (`student` or `admin`) from `localStorage`.
 */
function getRememberedEmail(portal: PortalRole): string {
  try {
    return (localStorage.getItem(`${REMEMBER_EMAIL_STORAGE_PREFIX}${portal}`) || "").trim();
  } catch {
    return "";
  }
}

/**
 * Purpose: Saves or clears the remembered email in `localStorage` based on the "Remember me" checkbox.
 */
function saveRememberedEmail(portal: PortalRole, email: string, remember: boolean): void {
  try {
    const key = `${REMEMBER_EMAIL_STORAGE_PREFIX}${portal}`;
    if (remember && email.trim()) {
      localStorage.setItem(key, email.trim());
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore restricted storage
  }
}

/**
 * Purpose: Configures Firebase Auth persistence (`browserLocalPersistence` survives browser restarts;
 * `browserSessionPersistence` lasts only until the tab closes).
 */
async function applyAuthPersistence(remember: boolean): Promise<void> {
  try {
    await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
  } catch {
    // Fallback gracefully if browser blocks storage persistence changes
  }
}

/**
 * Purpose: Performs a basic client-side syntax check on an email string before calling Firebase Auth.
 */
function isValidEmailAddress(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/**
 * Purpose: Scores a password (0–4) based on length, mixed case, digits, and symbols for the sign-up strength meter.
 */
function evaluatePasswordStrength(password: string): {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  barColor: string;
  labelColor: string;
} {
  if (!password) {
    return {
      score: 0,
      label: "Password strength",
      barColor: "bg-slate-200",
      labelColor: "text-slate-500"
    };
  }

  let points = 0;
  if (password.length >= 6) points += 1;
  if (password.length >= 10) points += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) points += 1;
  if (/\d/.test(password)) points += 1;
  if (/[^a-zA-Z0-9]/.test(password)) points += 1;

  if (password.length < 6 || points <= 1) {
    return { score: 1, label: "Weak", barColor: "bg-rose-500", labelColor: "text-rose-600" };
  }
  if (points === 2) {
    return { score: 2, label: "Fair", barColor: "bg-amber-500", labelColor: "text-amber-600" };
  }
  if (points === 3 || points === 4) {
    return { score: 3, label: "Good", barColor: "bg-blue-600", labelColor: "text-blue-600" };
  }
  return { score: 4, label: "Strong", barColor: "bg-emerald-500", labelColor: "text-emerald-600" };
}

/**
 * Purpose: Attaches a Show/Hide toggle button to a password `<input>` and returns a reset callback to re-mask it.
 */
function wirePasswordVisibilityToggle(
  toggleBtn: HTMLButtonElement | null,
  input: HTMLInputElement | null,
  fieldLabel: string
): () => void {
  const applyVisibility = (visible: boolean): void => {
    if (!toggleBtn || !input) return;
    input.type = visible ? "text" : "password";
    toggleBtn.setAttribute("aria-pressed", String(visible));
    const actionLabel = visible ? `Hide ${fieldLabel}` : `Show ${fieldLabel}`;
    toggleBtn.setAttribute("aria-label", actionLabel);
    toggleBtn.title = actionLabel;

    const eyeOpen = toggleBtn.querySelector("[data-eye-open]");
    const eyeClosed = toggleBtn.querySelector("[data-eye-closed]");
    const textSpan = toggleBtn.querySelector("[data-toggle-text]");
    if (eyeOpen) eyeOpen.classList.toggle("hidden", visible);
    if (eyeClosed) eyeClosed.classList.toggle("hidden", !visible);
    if (textSpan) textSpan.textContent = visible ? "Hide" : "Show";
  };

  if (toggleBtn && input) {
    toggleBtn.addEventListener("click", () => {
      const nextVisible = input.type === "password";
      applyVisibility(nextVisible);
    });
  }

  return () => applyVisibility(false);
}

function sanitizeOptionalStudentId(value: string | undefined): string {
  const trimmed = (value || "").trim().slice(0, 64);
  if (!trimmed || !OPTIONAL_ID_PATTERN.test(trimmed)) {
    return "";
  }
  return trimmed;
}

function sanitizeDisplayName(name: string | null, email: string): string {
  const fallback = email.split("@")[0] || "Track User";
  const cleaned = (name || fallback).trim().slice(0, 100);
  return cleaned.length >= 1 ? cleaned : "Track User";
}

function sanitizePhotoURL(url: string | null): string {
  return (url || "").trim().slice(0, 500);
}

/**
 * Purpose: Translates technical Firebase Auth error codes (`auth/wrong-password`, `auth/popup-closed-by-user`, etc.)
 * into clear, beginner-friendly messages displayed inside `#login-error-box`.
 */
function mapFirebaseAuthError(err: unknown, fallback: string): string {
  const rawMsg = err instanceof Error ? err.message : fallback;
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code || "")
      : "";
  const combined = `${code} ${rawMsg}`;

  if (combined.includes("auth/operation-not-allowed")) {
    return "Email/Password sign-in is not turned on yet. Enable Email/Password in Firebase Console under Authentication -> Sign-in method.";
  }
  if (combined.includes("auth/invalid-credential") || combined.includes("auth/wrong-password")) {
    return "Wrong email or password. Please try again or reset your password.";
  }
  if (combined.includes("auth/user-not-found")) {
    return "No account found with that email. Click Create one to sign up.";
  }
  if (combined.includes("auth/email-already-in-use")) {
    return "An account already exists with this email. Switch to Sign in (or click Continue with Google) to open this portal with your existing email.";
  }
  if (combined.includes("auth/weak-password")) {
    return "Password is too short. Use at least 6 characters.";
  }
  if (combined.includes("auth/invalid-email")) {
    return "Please enter a valid email address.";
  }
  if (combined.includes("auth/too-many-requests")) {
    return "Too many tries right now. Please wait a moment and try again.";
  }
  if (combined.includes("auth/popup-closed-by-user")) {
    return "Google sign-in was closed before finishing.";
  }
  if (combined.includes("auth/popup-blocked")) {
    return "Your browser blocked the Google sign-in window. Please allow popups and try again.";
  }
  if (combined.includes("auth/unauthorized-domain")) {
    return "This site is not allowed in Firebase Authentication yet.";
  }
  if (combined.includes("auth/network-request-failed")) {
    return "Connection error. Check your internet and try again.";
  }
  if (rawMsg.startsWith("{") && rawMsg.includes("operationType")) {
    return "Could not check account access. Please try again.";
  }
  return rawMsg || fallback;
}

async function checkAdminAuthorization(user: User): Promise<boolean> {
  const adminPath = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, "admins", sanitizeId(user.uid)));
    return snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, adminPath);
  }
}

/**
 * Purpose: Extracts the verified email claim directly from the user's Firebase ID token JWT (matching `request.auth.token.email` in `firestore.rules`).
 */
async function resolveVerifiedTokenEmail(user: User): Promise<string> {
  try {
    const tokenResult = await user.getIdTokenResult();
    if (typeof tokenResult.claims.email === "string" && tokenResult.claims.email.trim()) {
      return tokenResult.claims.email.trim().slice(0, 254);
    }
  } catch {
    // Fall back to user.email
  }
  return (user.email || "").trim().slice(0, 254);
}

/**
 * Purpose: Creates or updates the user's private `/users/{uid}` profile document in Cloud Firestore upon login.
 * When/Where Called: Called inside `finalizeAuthenticatedPortal()` and `guardProtectedWorkspace()`.
 * Returns: Promise<UserProfileDoc> containing profile fields and completion flags (`profileCompleted` / `adminProfileCompleted`).
 */
async function syncUserProfileInFirestore(
  user: User,
  desiredRole: PortalRole,
  linkedStudentId: string
): Promise<UserProfileDoc> {
  const uid = sanitizeId(user.uid);
  const email = await resolveVerifiedTokenEmail(user);
  const displayName = sanitizeDisplayName(user.displayName, email);
  const photoURL = sanitizePhotoURL(user.photoURL);
  const safeLinkedId = sanitizeOptionalStudentId(linkedStudentId);
  const userPath = `users/${uid}`;

  let existingSnap;
  try {
    existingSnap = await getDoc(doc(db, "users", uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!existingSnap.exists()) {
    const createPayload: Record<string, unknown> = {
      uid,
      displayName,
      email,
      photoURL,
      role: desiredRole,
      linkedStudentId: safeLinkedId,
      profileCompleted: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };
    if (desiredRole === "admin") {
      createPayload.adminProfileCompleted = false;
    }
    try {
      await setDoc(doc(db, "users", uid), createPayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
    return {
      uid,
      displayName,
      email,
      photoURL,
      role: desiredRole,
      linkedStudentId: safeLinkedId,
      profileCompleted: false,
      adminProfileCompleted: false
    };
  }

  const existingData = existingSnap.data() as Partial<UserProfileDoc>;
  const existingRole: PortalRole = existingData.role === "admin" ? "admin" : "student";
  const nextRole: PortalRole =
    desiredRole === "admin" || existingRole === "admin" ? "admin" : "student";

  const updatePayload: Record<string, unknown> = {
    displayName: existingData.displayName || displayName,
    photoURL,
    linkedStudentId: safeLinkedId,
    updatedAt: serverTimestamp()
  };

  if (nextRole !== existingRole && desiredRole === "admin") {
    updatePayload.role = "admin";
  }

  try {
    await updateDoc(doc(db, "users", uid), updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }

  return {
    uid,
    displayName: existingData.displayName || displayName,
    email,
    photoURL,
    role: nextRole,
    linkedStudentId: safeLinkedId,
    college: existingData.college,
    course: existingData.course,
    duration: existingData.duration,
    weight: existingData.weight,
    height: existingData.height,
    age: existingData.age,
    sportsPlayed: Array.isArray(existingData.sportsPlayed) ? existingData.sportsPlayed : [],
    bio: existingData.bio,
    profileCompleted: Boolean(existingData.profileCompleted),
    designation: existingData.designation,
    department: existingData.department,
    adminRole: existingData.adminRole,
    officeLocation: existingData.officeLocation,
    contactNumber: existingData.contactNumber,
    adminProfileCompleted: Boolean(existingData.adminProfileCompleted)
  };
}

/**
 * Purpose: Sends the user's Firebase ID token to Express (`POST /api/auth/session`) to set an HttpOnly `track_session` cookie.
 * Why Needed: Express uses that signed cookie on subsequent SSR page requests (`/student`, `/admin`, etc.) to know who is signed in before any JS runs.
 * Interactions: Calls `/routes/auth/authRoutes.js` -> `/controllers/auth/authController.js` (`createSession`).
 */
async function establishServerSession(
  user: User,
  portal: PortalRole,
  linkedStudentId: string,
  forceRefresh = false
): Promise<{ redirectUrl: string; user: Record<string, unknown> }> {
  const idToken = await user.getIdToken(forceRefresh);
  const response = await fetch("/api/auth/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ idToken, portal, linkedStudentId })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Unable to establish portal session.");
  }
  return data;
}

/**
 * Purpose: Displays or clears an error banner inside `/views/auth/login.ejs` (`#login-error-box`).
 */
function setLoginError(message: string | null): void {
  const box = document.getElementById("login-error-box");
  const text = document.getElementById("login-error-text");
  if (!box || !text) return;
  if (!message) {
    box.classList.add("hidden");
    text.textContent = "";
  } else {
    setLoginSuccess(null);
    text.textContent = message;
    box.classList.remove("hidden");
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function setLoginSuccess(message: string | null): void {
  const box = document.getElementById("login-success-box");
  const text = document.getElementById("login-success-text");
  if (!box || !text) return;
  if (!message) {
    box.classList.add("hidden");
    text.textContent = "";
  } else {
    setLoginError(null);
    text.textContent = message;
    box.classList.remove("hidden");
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

type AuthBusySource =
  | "google-student"
  | "google-admin"
  | "email-student"
  | "email-admin"
  | "reset"
  | "verify"
  | "resend";

function setButtonLoadingVisual(
  btn: HTMLButtonElement | null,
  globalBusy: boolean,
  isActiveSource: boolean,
  labelSelector: string,
  loadingText: string,
  defaultText: string
): void {
  if (!btn) return;
  btn.disabled = globalBusy;
  btn.setAttribute("aria-busy", String(globalBusy && isActiveSource));

  const spinner = btn.querySelector("[data-btn-spinner]");
  const googleIcon = btn.querySelector("[data-google-icon]");
  const label = btn.querySelector(labelSelector);

  if (spinner) spinner.classList.toggle("hidden", !(globalBusy && isActiveSource));
  if (googleIcon) googleIcon.classList.toggle("hidden", globalBusy && isActiveSource);
  if (label) {
    label.textContent = globalBusy && isActiveSource ? loadingText : defaultText;
  }
}

/**
 * Purpose: Disables auth buttons and swaps button text/spinner during async Firebase login/signup/reset calls.
 */
function setFormBusy(
  busy: boolean,
  source: AuthBusySource = "email-student",
  customLoadingLabel?: string
): void {
  isAuthRequestInFlight = busy;

  const gStudent = document.getElementById("google-student-btn") as HTMLButtonElement | null;
  const gAdmin = document.getElementById("google-admin-btn") as HTMLButtonElement | null;
  const sSubmit = document.getElementById("student-submit-btn") as HTMLButtonElement | null;
  const aSubmit = document.getElementById("admin-submit-btn") as HTMLButtonElement | null;
  const resetBtn = document.getElementById("forgot-submit-btn") as HTMLButtonElement | null;
  const verifyBtn = document.getElementById("verify-continue-btn") as HTMLButtonElement | null;
  const resendBtn = document.getElementById("verify-resend-btn") as HTMLButtonElement | null;

  const auxiliaryButtons = [
    document.getElementById("tab-heading-student"),
    document.getElementById("tab-heading-admin"),
    document.getElementById("student-mode-toggle"),
    document.getElementById("admin-mode-toggle"),
    document.getElementById("student-forgot-trigger"),
    document.getElementById("admin-forgot-trigger"),
    document.getElementById("forgot-back-btn"),
    document.getElementById("verify-switch-btn")
  ] as (HTMLButtonElement | null)[];

  auxiliaryButtons.forEach((btn) => {
    if (btn) btn.disabled = busy;
  });

  ["auth-unified-card", "auth-forgot-panel", "auth-verify-panel"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.setAttribute("aria-busy", String(busy));
  });

  setButtonLoadingVisual(
    gStudent,
    busy,
    source === "google-student",
    "[data-google-label]",
    customLoadingLabel || "Connecting to Google...",
    gStudent?.dataset.defaultLabel || "Continue with Google as Student"
  );

  setButtonLoadingVisual(
    gAdmin,
    busy,
    source === "google-admin",
    "[data-google-label]",
    customLoadingLabel || "Verifying Admin Google Account...",
    gAdmin?.dataset.defaultLabel || "Continue with Google as Admin"
  );

  setButtonLoadingVisual(
    sSubmit,
    busy,
    source === "email-student",
    "[data-submit-label]",
    customLoadingLabel || "Signing in...",
    sSubmit?.dataset.defaultLabel || "Sign in as Student"
  );

  setButtonLoadingVisual(
    aSubmit,
    busy,
    source === "email-admin",
    "[data-submit-label]",
    customLoadingLabel || "Verifying Admin...",
    aSubmit?.dataset.defaultLabel || "Sign in as Admin"
  );

  setButtonLoadingVisual(
    resetBtn,
    busy,
    source === "reset",
    "[data-btn-label]",
    customLoadingLabel || "Sending reset link...",
    "Send reset link"
  );

  setButtonLoadingVisual(
    verifyBtn,
    busy,
    source === "verify",
    "[data-btn-label]",
    customLoadingLabel || "Checking verification...",
    "I've verified my email — Continue"
  );

  setButtonLoadingVisual(
    resendBtn,
    busy,
    source === "resend",
    "[data-btn-label]",
    customLoadingLabel || "Resending verification email...",
    "Resend verification email"
  );
}

/**
 * Purpose: Validates `?next=` redirect targets so logins only redirect to safe same-origin paths allowed for that role (prevents open-redirect attacks).
 */
function resolveSafeRedirect(portal: PortalRole, linkedStudentId: string, nextUrl?: string): string {
  if (nextUrl && nextUrl.startsWith("/") && !nextUrl.startsWith("//")) {
    if (portal === "admin" && nextUrl.startsWith("/admin")) {
      return nextUrl;
    }
    if (
      portal === "student" &&
      (nextUrl === "/" || nextUrl.startsWith("/student") || nextUrl.startsWith("/sports"))
    ) {
      return nextUrl;
    }
  }
  return portal === "admin"
    ? "/admin"
    : linkedStudentId
      ? `/student?studentId=${encodeURIComponent(linkedStudentId)}`
      : "/student";
}

/**
 * Purpose: Switches `/login` between the main Sign-In/Sign-Up card, Forgot Password panel, and Verify Email panel.
 */
function showAuthView(view: "main" | "forgot" | "verify"): void {
  const unifiedCard = document.getElementById("auth-unified-card");
  const forgotPanel = document.getElementById("auth-forgot-panel");
  const verifyPanel = document.getElementById("auth-verify-panel");
  if (unifiedCard) unifiedCard.classList.toggle("hidden", view !== "main");
  if (forgotPanel) forgotPanel.classList.toggle("hidden", view !== "forgot");
  if (verifyPanel) verifyPanel.classList.toggle("hidden", view !== "verify");
}

/**
 * Purpose: Displays the email-verification checkpoint panel and stores the user's intended portal (`student`/`admin`) until verified.
 */
function openVerifyEmailPanel(
  email: string,
  portal: PortalRole,
  linkedStudentId: string,
  nextUrl: string,
  notice?: string,
  authMethod: AuthMethod = "email"
): void {
  savePendingVerificationContext({ portal, linkedStudentId, nextUrl, authMethod });
  const emailTarget = document.getElementById("verify-email-address");
  if (emailTarget) emailTarget.textContent = email;
  showAuthView("verify");
  if (notice) {
    setLoginSuccess(notice);
  } else {
    setLoginError(null);
  }
}

/**
 * Purpose: Completes login/signup after Firebase Authentication succeeds, enforcing email verification and portal role separation.
 * When/Where Called: Called by `loginWithGoogle()`, `loginWithEmailPassword()`, `verifyEmailAndContinue()`, and Active Session Admin button.
 * Step-by-step:
 *   1. Rejects accounts without an email or unverified emails (opening the Verify Email panel if unverified).
 *   2. Checks `checkAdminAuthorization(user)`: blocks admins from signing into the Student portal, and provisions `/admins/{uid}` if signing into Admin.
 *   3. Syncs `/users/{uid}` in Firestore (`syncUserProfileInFirestore`) and mints the Express session cookie (`establishServerSession`).
 *   4. Guides first-time users to `/admin/profile?setup=1` or `/student/profile?setup=1` if onboarding details aren't filled yet; otherwise redirects to dashboard.
 */
async function finalizeAuthenticatedPortal(
  user: User,
  portal: PortalRole,
  options: {
    linkedStudentId?: string;
    nextUrl?: string;
    forceRefreshToken?: boolean;
    authMethod?: AuthMethod;
  } = {}
): Promise<boolean> {
  const selectedStudentId = sanitizeOptionalStudentId(options.linkedStudentId);
  const nextUrl = options.nextUrl || "";
  const isEmailSignIn =
    options.authMethod === "email" ||
    (!options.authMethod && user.providerData.some((p) => p.providerId === "password"));

  if (!user.email) {
    clearUserScopedSubscriptions();
    await signOut(auth);
    throw new Error("An email address is required to sign in.");
  }

  if (!user.emailVerified) {
    openVerifyEmailPanel(
      user.email,
      portal,
      selectedStudentId,
      nextUrl,
      "Please verify your email address using the link we sent to your inbox, then click Continue.",
      isEmailSignIn ? "email" : "google"
    );
    return false;
  }

  let isAdmin = await checkAdminAuthorization(user);

  if (portal === "student" && isAdmin) {
    throw new Error(
      "Admin accounts cannot access the Student page. Please sign in under the Admin tab or use a student email."
    );
  }

  if (portal === "admin" && !isAdmin) {
    await signOut(auth);
    throw new Error("Admin approval required. Ask the project owner for access.");
  }

  const effectiveRole: PortalRole = portal === "admin" || isAdmin ? "admin" : "student";
  const syncedProfile = await syncUserProfileInFirestore(user, effectiveRole, selectedStudentId);
  await establishServerSession(user, portal, selectedStudentId, Boolean(options.forceRefreshToken));
  savePendingVerificationContext(null);

  try {
    sessionStorage.setItem("track_active_portal", portal);
    sessionStorage.setItem("track_linked_student_id", selectedStudentId);
  } catch {
    // Ignore restricted storage
  }

  const targetRedirect = resolveSafeRedirect(portal, selectedStudentId, nextUrl);

  // Guide new admin accounts to complete their official details before opening the dashboard
  if (portal === "admin" && !syncedProfile.adminProfileCompleted) {
    const adminSetupTarget = `/admin/profile?setup=1&next=${encodeURIComponent(targetRedirect)}`;
    window.location.href = adminSetupTarget;
    return true;
  }

  // Guide students who signed in using email to fill in their personal details on their profile page
  if (portal === "student" && isEmailSignIn && !syncedProfile.profileCompleted) {
    const profileSetupTarget = `/student/profile?setup=1&next=${encodeURIComponent(targetRedirect)}`;
    window.location.href = profileSetupTarget;
    return true;
  }

  window.location.href = targetRedirect;
  return true;
}

/**
 * Purpose: Triggers Google OAuth popup sign-in for either the Student or Admin portal and finalizes the session.
 */
async function loginWithGoogle(
  portal: PortalRole,
  options: { linkedStudentId?: string; nextUrl?: string; remember?: boolean } = {}
): Promise<void> {
  if (isAuthRequestInFlight) return;
  setLoginError(null);
  setLoginSuccess(null);
  const busyKey: AuthBusySource = portal === "admin" ? "google-admin" : "google-student";
  setFormBusy(true, busyKey);

  let redirecting = false;
  try {
    await applyAuthPersistence(options.remember !== false);
    clearUserScopedSubscriptions();
    const credential = await signInWithPopup(auth, googleProvider);
    redirecting = await finalizeAuthenticatedPortal(credential.user, portal, {
      ...options,
      authMethod: "google"
    });
  } catch (err) {
    setLoginError(mapFirebaseAuthError(err, "Google sign-in failed."));
  } finally {
    if (!redirecting) {
      setFormBusy(false, busyKey);
    }
  }
}

/**
 * Purpose: Handles Email/Password sign-up (with verification email) and sign-in for both Student and Admin portals.
 */
async function loginWithEmailPassword(
  portal: PortalRole,
  options: {
    email: string;
    password: string;
    fullName?: string;
    mode: AuthMode;
    linkedStudentId?: string;
    nextUrl?: string;
    remember?: boolean;
  }
): Promise<void> {
  if (isAuthRequestInFlight) return;
  setLoginError(null);
  setLoginSuccess(null);

  const email = (options.email || "").trim();
  const password = options.password || "";
  const fullName = (options.fullName || "").trim().slice(0, 100);
  const selectedStudentId = sanitizeOptionalStudentId(options.linkedStudentId);
  const nextUrl = options.nextUrl || "";
  const remember = options.remember !== false;

  if (!isValidEmailAddress(email)) {
    setLoginError("Please enter a valid email address.");
    return;
  }
  if (password.length < 6) {
    setLoginError("Password must be at least 6 characters long.");
    return;
  }

  const busyKey: AuthBusySource = portal === "admin" ? "email-admin" : "email-student";
  const loadingText =
    options.mode === "signup"
      ? portal === "admin"
        ? "Creating Admin Account..."
        : "Creating Account..."
      : portal === "admin"
        ? "Verifying Admin..."
        : "Signing in...";
  setFormBusy(true, busyKey, loadingText);

  let redirecting = false;
  try {
    await applyAuthPersistence(remember);
    saveRememberedEmail(portal, email, remember);
    clearUserScopedSubscriptions();
    if (options.mode === "signup") {
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      const user = credential.user;

      if (fullName) {
        await updateProfile(user, { displayName: fullName }).catch(() => {});
      }

      if (!user.emailVerified) {
        await sendEmailVerification(user).catch(() => {});
        openVerifyEmailPanel(
          user.email || email,
          portal,
          selectedStudentId,
          nextUrl,
          `Account created! We sent a verification link to ${email}. Verify your inbox, then click Continue.`,
          "email"
        );
        return;
      }

      redirecting = await finalizeAuthenticatedPortal(user, portal, {
        linkedStudentId: selectedStudentId,
        nextUrl,
        forceRefreshToken: true,
        authMethod: "email"
      });
      return;
    }

    const credential = await signInWithEmailAndPassword(auth, email, password);
    const user = credential.user;

    if (!user.emailVerified) {
      openVerifyEmailPanel(
        user.email || email,
        portal,
        selectedStudentId,
        nextUrl,
        "Your email isn't verified yet. Check your inbox (or spam folder) for the verification link, or click Resend.",
        "email"
      );
      return;
    }

    redirecting = await finalizeAuthenticatedPortal(user, portal, {
      linkedStudentId: selectedStudentId,
      nextUrl,
      authMethod: "email"
    });
  } catch (err) {
    setLoginError(mapFirebaseAuthError(err, "Email sign-in failed."));
  } finally {
    if (!redirecting) {
      setFormBusy(false, busyKey);
    }
  }
}

/**
 * Purpose: Sends a Firebase password reset email and returns the user to the main sign-in view.
 */
async function requestPasswordReset(emailInput: string): Promise<void> {
  if (isAuthRequestInFlight) return;
  const email = (emailInput || "").trim();
  if (!isValidEmailAddress(email)) {
    setLoginError("Enter the email address associated with your account.");
    return;
  }

  setLoginError(null);
  setLoginSuccess(null);
  setFormBusy(true, "reset");

  try {
    await sendPasswordResetEmail(auth, email);
    setLoginSuccess(`Password reset instructions have been sent to ${email}. Check your inbox.`);
    showAuthView("main");
  } catch (err) {
    setLoginError(mapFirebaseAuthError(err, "Unable to send password reset email."));
  } finally {
    setFormBusy(false, "reset");
  }
}

/**
 * Purpose: Reloads the Firebase user profile to check whether their email verification link was clicked, refreshes the token, and finishes login.
 */
async function verifyEmailAndContinue(): Promise<void> {
  if (isAuthRequestInFlight) return;
  const user = auth.currentUser;
  if (!user) {
    showAuthView("main");
    setLoginError("Your session expired. Please sign in again.");
    return;
  }

  setLoginError(null);
  setLoginSuccess(null);
  setFormBusy(true, "verify");

  let redirecting = false;
  try {
    await user.reload();
    const refreshedUser = auth.currentUser;
    if (!refreshedUser || !refreshedUser.emailVerified) {
      setLoginError(
        "We haven't detected your email verification yet. Click the link in your inbox, wait a second, and press Continue again."
      );
      return;
    }

    await refreshedUser.getIdToken(true);
    const savedCtx = loadPendingVerificationContext();
    const loginRoot = document.getElementById("track-login-page");
    const fallbackPortal: PortalRole =
      loginRoot?.dataset.initialRole === "admin" ? "admin" : "student";
    const ctx = savedCtx || {
      portal: fallbackPortal,
      linkedStudentId: "",
      nextUrl: loginRoot?.dataset.nextUrl || "",
      authMethod: (refreshedUser.providerData.some((p) => p.providerId === "password")
        ? "email"
        : "google") as AuthMethod
    };

    redirecting = await finalizeAuthenticatedPortal(refreshedUser, ctx.portal, {
      linkedStudentId: ctx.linkedStudentId,
      nextUrl: ctx.nextUrl,
      forceRefreshToken: true,
      authMethod: ctx.authMethod
    });
  } catch (err) {
    setLoginError(mapFirebaseAuthError(err, "Unable to complete verification."));
  } finally {
    if (!redirecting) {
      setFormBusy(false, "verify");
    }
  }
}

/**
 * Purpose: Resends the verification link to the current unverified Firebase Auth user.
 */
async function resendVerificationEmail(): Promise<void> {
  if (isAuthRequestInFlight) return;
  const user = auth.currentUser;
  if (!user) {
    showAuthView("main");
    setLoginError("Please sign in again to request a new verification link.");
    return;
  }

  setLoginError(null);
  setFormBusy(true, "resend");
  try {
    await sendEmailVerification(user);
    setLoginSuccess(`Verification email resent to ${user.email || "your inbox"}.`);
  } catch (err) {
    setLoginError(mapFirebaseAuthError(err, "Unable to resend verification email right now."));
  } finally {
    setFormBusy(false, "resend");
  }
}

/**
 * Purpose: Signs the user out cleanly in three steps:
 *   1. Stops all user-scoped Firestore listeners first (`clearUserScopedSubscriptions()`).
 *   2. Signs out of Firebase Auth (`signOut(auth)`) and clears `sessionStorage`.
 *   3. Clears the Express `track_session` HttpOnly cookie via `POST /api/auth/logout` and redirects to `/login`.
 */
async function logout(): Promise<void> {
  clearUserScopedSubscriptions();
  try {
    await signOut(auth);
  } catch {
    // Ignore
  }
  try {
    sessionStorage.removeItem("track_active_portal");
    sessionStorage.removeItem("track_linked_student_id");
  } catch {
    // Ignore
  }
  await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
  window.location.href = "/login";
}

/**
 * Purpose: Wires up one portal section (`student` or `admin`) inside `/views/auth/login.ejs`:
 * Sign-In / Sign-Up mode toggle, inline validation, password strength meter, Caps Lock detection,
 * Forgot Password trigger, Google Sign-In button, and Email form submission.
 */
function wirePortalSection(portal: PortalRole, nextUrl: string): void {
  let mode: AuthMode = "signin";

  const headingEl = document.getElementById(`${portal}-auth-heading`);

  const googleBtn = document.getElementById(`google-${portal}-btn`) as HTMLButtonElement | null;
  const emailForm = document.getElementById(`${portal}-email-form`) as HTMLFormElement | null;
  const fullNameField = document.getElementById(`${portal}-fullname-field`);
  const fullNameInput = document.getElementById(`${portal}-fullname`) as HTMLInputElement | null;
  const fullNameError = document.getElementById(`${portal}-fullname-error`);
  const emailInput = document.getElementById(`${portal}-email`) as HTMLInputElement | null;
  const emailError = document.getElementById(`${portal}-email-error`);
  const passwordInput = document.getElementById(`${portal}-password`) as HTMLInputElement | null;
  const passwordToggle = document.getElementById(`${portal}-password-toggle`) as HTMLButtonElement | null;
  const passwordError = document.getElementById(`${portal}-password-error`);
  const capsLockHint = document.getElementById(`${portal}-capslock-hint`);
  const strengthWrap = document.getElementById(`${portal}-strength-wrap`);
  const strengthLabel = document.getElementById(`${portal}-strength-label`);
  const confirmField = document.getElementById(`${portal}-confirm-field`);
  const confirmInput = document.getElementById(`${portal}-confirm-password`) as HTMLInputElement | null;
  const confirmToggle = document.getElementById(`${portal}-confirm-toggle`) as HTMLButtonElement | null;
  const confirmError = document.getElementById(`${portal}-confirm-error`);
  const rememberCheckbox = document.getElementById(`${portal}-remember`) as HTMLInputElement | null;
  const forgotTrigger = document.getElementById(`${portal}-forgot-trigger`) as HTMLButtonElement | null;
  const submitBtn = document.getElementById(`${portal}-submit-btn`) as HTMLButtonElement | null;
  const modePrompt = document.getElementById(`${portal}-mode-prompt`);
  const modeToggle = document.getElementById(`${portal}-mode-toggle`) as HTMLButtonElement | null;

  // Prefill remembered email if previously saved for this role
  const savedEmail = getRememberedEmail(portal);
  if (emailInput && savedEmail && !emailInput.value) {
    emailInput.value = savedEmail;
  }

  const resetPrimaryPasswordVisibility = wirePasswordVisibilityToggle(passwordToggle, passwordInput, "password");
  const resetConfirmPasswordVisibility = wirePasswordVisibilityToggle(confirmToggle, confirmInput, "confirm password");

  function setFieldError(
    input: HTMLInputElement | null,
    errorEl: HTMLElement | null,
    message: string | null,
    tone: "error" | "success" = "error"
  ): void {
    if (input) {
      const hasError = Boolean(message && tone === "error");
      input.setAttribute("aria-invalid", String(hasError));
      input.classList.toggle("border-rose-500", hasError);
      input.classList.toggle("border-slate-300", !hasError);
    }
    if (!errorEl) return;
    if (!message) {
      errorEl.classList.add("hidden");
      errorEl.textContent = "";
      errorEl.classList.remove("text-rose-600", "text-emerald-600");
    } else {
      errorEl.textContent = message;
      errorEl.classList.remove("hidden");
      errorEl.classList.toggle("text-rose-600", tone === "error");
      errorEl.classList.toggle("text-emerald-600", tone === "success");
    }
  }

  function updateStrengthUI(): void {
    if (!strengthWrap || !passwordInput) return;
    const isSignUp = mode === "signup";
    strengthWrap.classList.toggle("hidden", !isSignUp);
    if (!isSignUp) return;

    const result = evaluatePasswordStrength(passwordInput.value);
    const bars = strengthWrap.querySelectorAll<HTMLElement>("[data-strength-bar]");
    bars.forEach((bar) => {
      const step = Number(bar.dataset.strengthBar || "0");
      bar.className = `h-1 rounded-full transition-colors ${
        step <= result.score && result.score > 0 ? result.barColor : "bg-slate-200"
      }`;
    });
    if (strengthLabel) {
      strengthLabel.textContent =
        result.score > 0 ? `Strength: ${result.label}` : "Password strength";
      strengthLabel.className = `font-medium ${result.labelColor}`;
    }
  }

  function validateConfirmPassword(showSuccess = false): boolean {
    if (mode !== "signup" || !confirmInput || !passwordInput) return true;
    const val = confirmInput.value;
    if (!val) {
      setFieldError(confirmInput, confirmError, null);
      return false;
    }
    if (val !== passwordInput.value) {
      setFieldError(confirmInput, confirmError, "Passwords do not match.", "error");
      return false;
    }
    setFieldError(confirmInput, confirmError, showSuccess ? "Passwords match" : null, "success");
    return true;
  }

  function clearAllFieldErrors(): void {
    setFieldError(fullNameInput, fullNameError, null);
    setFieldError(emailInput, emailError, null);
    setFieldError(passwordInput, passwordError, null);
    setFieldError(confirmInput, confirmError, null);
  }

  function syncMode(): void {
    const isSignUp = mode === "signup";
    const isAdmin = portal === "admin";

    clearAllFieldErrors();
    resetPrimaryPasswordVisibility();
    resetConfirmPasswordVisibility();

    if (headingEl) {
      headingEl.textContent = isSignUp
        ? isAdmin
          ? "Create Admin Account"
          : "Create Student Account"
        : isAdmin
          ? "Admin Sign In"
          : "Student Sign In";
    }

    if (fullNameField) fullNameField.classList.toggle("hidden", !isSignUp);
    if (fullNameInput) fullNameInput.required = isSignUp;
    if (confirmField) confirmField.classList.toggle("hidden", !isSignUp);
    if (confirmInput) {
      confirmInput.required = isSignUp;
      if (!isSignUp) confirmInput.value = "";
    }
    if (passwordInput) {
      passwordInput.autocomplete = isSignUp ? "new-password" : "current-password";
      passwordInput.placeholder = isSignUp ? "Create a password (min. 6 chars)" : "Enter your password";
    }
    if (forgotTrigger) forgotTrigger.classList.toggle("hidden", isSignUp);

    updateStrengthUI();

    if (submitBtn) {
      const labelText = isSignUp
        ? isAdmin
          ? "Create Admin Account"
          : "Create Student Account"
        : isAdmin
          ? "Sign in as Admin"
          : "Sign in as Student";
      submitBtn.dataset.defaultLabel = labelText;
      const span = submitBtn.querySelector("[data-submit-label]");
      if (span) span.textContent = labelText;
    }

    if (modePrompt && modeToggle) {
      if (isSignUp) {
        modePrompt.textContent = "Already have an account?";
        modeToggle.textContent = "Sign in";
      } else {
        modePrompt.textContent = isAdmin ? "Need a department email login?" : "Don't have a student account?";
        modeToggle.textContent = "Create one";
      }
    }
  }

  // Caps Lock detection on password fields
  const handleCapsLockCheck = (event: KeyboardEvent): void => {
    if (!capsLockHint || typeof event.getModifierState !== "function") return;
    capsLockHint.classList.toggle("hidden", !event.getModifierState("CapsLock"));
  };
  passwordInput?.addEventListener("keydown", handleCapsLockCheck);
  passwordInput?.addEventListener("keyup", handleCapsLockCheck);
  passwordInput?.addEventListener("blur", () => {
    capsLockHint?.classList.add("hidden");
  });

  // Live validation & strength feedback
  fullNameInput?.addEventListener("input", () => {
    if (fullNameInput.value.trim()) {
      setFieldError(fullNameInput, fullNameError, null);
    }
  });

  emailInput?.addEventListener("blur", () => {
    const val = emailInput.value.trim();
    if (val && !isValidEmailAddress(val)) {
      setFieldError(emailInput, emailError, "Enter a valid email address (e.g. name@college.edu).");
    } else {
      setFieldError(emailInput, emailError, null);
    }
  });
  emailInput?.addEventListener("input", () => {
    if (!emailInput.value.trim() || isValidEmailAddress(emailInput.value)) {
      setFieldError(emailInput, emailError, null);
    }
  });

  passwordInput?.addEventListener("input", () => {
    if (passwordInput.value.length >= 6 || !passwordInput.value) {
      setFieldError(passwordInput, passwordError, null);
    }
    updateStrengthUI();
    if (mode === "signup" && confirmInput?.value) {
      validateConfirmPassword(true);
    }
  });

  confirmInput?.addEventListener("input", () => {
    validateConfirmPassword(true);
  });

  rememberCheckbox?.addEventListener("change", () => {
    if (!rememberCheckbox.checked) {
      saveRememberedEmail(portal, "", false);
    }
  });

  if (modeToggle) {
    modeToggle.addEventListener("click", () => {
      mode = mode === "signin" ? "signup" : "signin";
      setLoginError(null);
      setLoginSuccess(null);
      syncMode();
      if (mode === "signup") {
        fullNameInput?.focus();
      } else {
        (emailInput?.value.trim() ? passwordInput : emailInput)?.focus();
      }
    });
  }

  if (forgotTrigger) {
    forgotTrigger.addEventListener("click", () => {
      setLoginError(null);
      setLoginSuccess(null);
      const forgotEmailInput = document.getElementById("forgot-email") as HTMLInputElement | null;
      if (forgotEmailInput && emailInput?.value) {
        forgotEmailInput.value = emailInput.value.trim();
      }
      showAuthView("forgot");
      forgotEmailInput?.focus();
    });
  }

  if (googleBtn) {
    googleBtn.addEventListener("click", () => {
      void loginWithGoogle(portal, {
        linkedStudentId: "",
        nextUrl,
        remember: rememberCheckbox ? rememberCheckbox.checked : true
      });
    });
  }

  if (emailForm) {
    emailForm.addEventListener("submit", (e) => {
      e.preventDefault();
      clearAllFieldErrors();

      const fullName = (fullNameInput?.value || "").trim();
      const email = (emailInput?.value || "").trim();
      const password = passwordInput?.value || "";
      const confirmPassword = confirmInput?.value || "";

      let firstInvalid: HTMLInputElement | null = null;

      if (mode === "signup" && fullName.length < 2) {
        setFieldError(fullNameInput, fullNameError, "Please enter your full name.");
        firstInvalid = firstInvalid || fullNameInput;
      }
      if (!isValidEmailAddress(email)) {
        setFieldError(emailInput, emailError, "Please enter a valid email address.");
        firstInvalid = firstInvalid || emailInput;
      }
      if (password.length < 6) {
        setFieldError(passwordInput, passwordError, "Password must be at least 6 characters.");
        firstInvalid = firstInvalid || passwordInput;
      }
      if (mode === "signup" && password !== confirmPassword) {
        setFieldError(confirmInput, confirmError, "Passwords do not match.", "error");
        firstInvalid = firstInvalid || confirmInput;
      }

      if (firstInvalid) {
        firstInvalid.focus();
        return;
      }

      void loginWithEmailPassword(portal, {
        email,
        password,
        fullName,
        mode,
        linkedStudentId: "",
        nextUrl,
        remember: rememberCheckbox ? rememberCheckbox.checked : true
      });
    });
  }

  syncMode();
}

/**
 * Purpose: Initializes the unified `/login` page (accessible Student/Admin tab switching, keyboard navigation,
 * Forgot Password / Email Verification panels, and Active Session quick-continue button).
 */
function initLoginPageControls(): void {
  const loginRoot = document.getElementById("track-login-page");
  if (!loginRoot) return;

  const nextUrl = loginRoot.dataset.nextUrl || "";
  const initialRole: PortalRole = loginRoot.dataset.initialRole === "admin" ? "admin" : "student";

  const studentTab = document.getElementById("tab-heading-student") as HTMLButtonElement | null;
  const adminTab = document.getElementById("tab-heading-admin") as HTMLButtonElement | null;
  const studentPanel = document.getElementById("panel-student-auth");
  const adminPanel = document.getElementById("panel-admin-auth");

  let activeRole: PortalRole = initialRole;

  function applyTabHeadingState(tab: HTMLButtonElement | null, isActive: boolean): void {
    if (!tab) return;
    tab.setAttribute("aria-selected", String(isActive));
    tab.tabIndex = isActive ? 0 : -1;

    tab.classList.toggle("bg-white", isActive);
    tab.classList.toggle("text-[#242424]", isActive);
    tab.classList.toggle("border-b-[#3157E8]", isActive);

    tab.classList.toggle("bg-[#FAF9F6]", !isActive);
    tab.classList.toggle("text-[#858585]", !isActive);
    tab.classList.toggle("hover:bg-[#E8E3FA]/50", !isActive);
    tab.classList.toggle("hover:text-[#242424]", !isActive);
    tab.classList.toggle("border-b-transparent", !isActive);

    const subtitle = tab.querySelector("[data-tab-subtitle]");
    if (subtitle) {
      subtitle.classList.toggle("text-[#3157E8]", isActive);
      subtitle.classList.toggle("text-[#858585]", !isActive);
      subtitle.classList.toggle("group-hover:text-[#242424]", !isActive);
    }
  }

  function focusActivePortalInput(role: PortalRole): void {
    const emailEl = document.getElementById(`${role}-email`) as HTMLInputElement | null;
    const passwordEl = document.getElementById(`${role}-password`) as HTMLInputElement | null;
    if (emailEl && emailEl.value.trim() && passwordEl) {
      passwordEl.focus();
    } else {
      emailEl?.focus();
    }
  }

  function setActiveRole(
    role: PortalRole,
    options: {
      syncUrl?: boolean;
      clearAlerts?: boolean;
      animate?: boolean;
      focusTab?: boolean;
      focusInput?: boolean;
    } = {}
  ): void {
    const changed = role !== activeRole;
    activeRole = role;
    const isAdmin = role === "admin";

    applyTabHeadingState(studentTab, !isAdmin);
    applyTabHeadingState(adminTab, isAdmin);

    if (studentPanel) {
      studentPanel.classList.toggle("hidden", isAdmin);
      studentPanel.classList.remove("auth-panel-enter");
      if (!isAdmin && options.animate !== false) {
        void studentPanel.offsetWidth;
        studentPanel.classList.add("auth-panel-enter");
      }
    }

    if (adminPanel) {
      adminPanel.classList.toggle("hidden", !isAdmin);
      adminPanel.classList.remove("auth-panel-enter");
      if (isAdmin && options.animate !== false) {
        void adminPanel.offsetWidth;
        adminPanel.classList.add("auth-panel-enter");
      }
    }

    if (changed && options.clearAlerts !== false) {
      setLoginError(null);
      setLoginSuccess(null);
    }

    if (options.syncUrl !== false && typeof window.history?.replaceState === "function") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("role", role);
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      } catch {
        // Ignore restricted history APIs
      }
    }

    if (options.focusTab) {
      (isAdmin ? adminTab : studentTab)?.focus();
    } else if (options.focusInput) {
      focusActivePortalInput(role);
    }
  }

  function handleHeadingKeydown(event: KeyboardEvent): void {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const targetRole: PortalRole = activeRole === "student" ? "admin" : "student";
      setActiveRole(targetRole, { focusTab: true });
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveRole("student", { focusTab: true });
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveRole("admin", { focusTab: true });
    }
  }

  studentTab?.addEventListener("click", () => {
    setActiveRole("student", { focusInput: true });
  });
  adminTab?.addEventListener("click", () => {
    setActiveRole("admin", { focusInput: true });
  });
  studentTab?.addEventListener("keydown", handleHeadingKeydown);
  adminTab?.addEventListener("keydown", handleHeadingKeydown);

  // Dismiss buttons for inline error and success banners
  document.getElementById("login-error-dismiss")?.addEventListener("click", () => {
    setLoginError(null);
  });
  document.getElementById("login-success-dismiss")?.addEventListener("click", () => {
    setLoginSuccess(null);
  });

  // Escape key returns from Forgot Password panel or dismisses alerts
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const forgotPanel = document.getElementById("auth-forgot-panel");
    if (forgotPanel && !forgotPanel.classList.contains("hidden")) {
      setLoginError(null);
      showAuthView("main");
      focusActivePortalInput(activeRole);
      return;
    }
    setLoginError(null);
    setLoginSuccess(null);
  });

  setActiveRole(initialRole, { syncUrl: false, clearAlerts: false, animate: false });

  // Wire both Student and Admin sections inside the unified card
  wirePortalSection("student", nextUrl);
  wirePortalSection("admin", nextUrl);

  const forgotForm = document.getElementById("forgot-password-form") as HTMLFormElement | null;
  const forgotEmailInput = document.getElementById("forgot-email") as HTMLInputElement | null;
  const forgotBackBtn = document.getElementById("forgot-back-btn") as HTMLButtonElement | null;

  const verifyContinueBtn = document.getElementById("verify-continue-btn") as HTMLButtonElement | null;
  const verifyResendBtn = document.getElementById("verify-resend-btn") as HTMLButtonElement | null;
  const verifySwitchBtn = document.getElementById("verify-switch-btn") as HTMLButtonElement | null;

  if (forgotBackBtn) {
    forgotBackBtn.addEventListener("click", () => {
      setLoginError(null);
      showAuthView("main");
      focusActivePortalInput(activeRole);
    });
  }

  if (forgotForm) {
    forgotForm.addEventListener("submit", (e) => {
      e.preventDefault();
      void requestPasswordReset(forgotEmailInput?.value || "");
    });
  }

  if (verifyContinueBtn) {
    verifyContinueBtn.addEventListener("click", () => {
      void verifyEmailAndContinue();
    });
  }

  if (verifyResendBtn) {
    verifyResendBtn.addEventListener("click", () => {
      void resendVerificationEmail();
    });
  }

  if (verifySwitchBtn) {
    verifySwitchBtn.addEventListener("click", async () => {
      savePendingVerificationContext(null);
      clearUserScopedSubscriptions();
      await signOut(auth).catch(() => {});
      setLoginError(null);
      setLoginSuccess(null);
      showAuthView("main");
      focusActivePortalInput(activeRole);
    });
  }

  const activeAdminBtn = document.getElementById("active-session-admin-btn") as HTMLButtonElement | null;
  if (activeAdminBtn) {
    activeAdminBtn.addEventListener("click", async () => {
      if (isAuthRequestInFlight || !auth.currentUser) return;
      setLoginError(null);
      setLoginSuccess(null);
      activeAdminBtn.disabled = true;
      const originalText = activeAdminBtn.textContent || "Admin Dashboard";
      activeAdminBtn.textContent = "Opening Admin...";
      try {
        await finalizeAuthenticatedPortal(auth.currentUser, "admin", { nextUrl });
      } catch (err) {
        setLoginError(mapFirebaseAuthError(err, "Unable to open Admin Dashboard."));
        activeAdminBtn.disabled = false;
        activeAdminBtn.textContent = originalText;
      }
    });
  }
}

/**
 * Purpose: Updates the "Already Signed In" banner on `/login` (`#login-active-session`) when an authenticated user visits `/login`.
 */
function updateActiveSessionBanner(user: User | null, isAdmin: boolean): void {
  const banner = document.getElementById("login-active-session");
  if (!banner) return;

  if (!user || !user.emailVerified) {
    banner.classList.add("hidden");
    return;
  }

  const nameEl = document.getElementById("active-session-name");
  const emailEl = document.getElementById("active-session-email");
  const roleEl = document.getElementById("active-session-role");
  const studentLink = document.getElementById("active-session-student-link");
  const adminLink = document.getElementById("active-session-admin-link");
  const adminBtn = document.getElementById("active-session-admin-btn");

  if (nameEl) nameEl.textContent = user.displayName || user.email || "Signed-in User";
  if (emailEl) emailEl.textContent = user.email || "";
  if (roleEl) roleEl.textContent = isAdmin ? "Admin account" : "Student Account";
  if (studentLink) {
    studentLink.classList.toggle("hidden", isAdmin);
  }
  if (adminLink) {
    adminLink.classList.toggle("hidden", !isAdmin);
  }
  if (adminBtn) {
    adminBtn.classList.toggle("hidden", isAdmin);
  }
  banner.classList.remove("hidden");
}

/**
 * Purpose: Populates sidebar/drawer user identity text (`[data-auth-user-name]`, email, role) when not already rendered by SSR.
 */
function hydrateWorkspaceAuthChrome(user: User | null, isAdmin: boolean): void {
  if (!user) return;
  const userNameEl = document.querySelector("[data-auth-user-name]");
  const userEmailEl = document.querySelector("[data-auth-user-email]");
  const userRoleEl = document.querySelector("[data-auth-user-role]");

  if (userNameEl) {
    userNameEl.textContent = user.displayName || user.email?.split("@")[0] || "Track Member";
  }
  if (userEmailEl) {
    userEmailEl.textContent = user.email || "";
  }
  if (userRoleEl) {
    userRoleEl.textContent = isAdmin ? "Administrator" : "Student";
  }
}

/**
 * Purpose: Client-side route guard for protected `/student/*` and `/admin/*` workspaces (`[data-requires-auth]`).
 * How it works:
 *   - Redirects admins away from `/student` pages straight to `/admin`.
 *   - If Express didn't already confirm the session cookie (`data-server-authenticated="false"`),
 *     redirects unverified/signed-out users to `/login`, or refreshes the server cookie for valid Firebase users
 *     and hides the `#workspace-auth-gate` overlay.
 */
async function guardProtectedWorkspace(user: User | null, isAdmin: boolean): Promise<void> {
  const guardEl = document.querySelector<HTMLElement>("[data-requires-auth]");
  if (!guardEl) return;

  const requiredRole: PortalRole = guardEl.dataset.requiresAuth === "admin" ? "admin" : "student";
  const serverAuthed = guardEl.dataset.serverAuthenticated === "true";

  // Strict separation: admins can never access student pages
  if (requiredRole === "student" && isAdmin) {
    window.location.replace("/admin");
    return;
  }

  if (!user || !user.emailVerified) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.replace(`/login?role=${requiredRole}&next=${next}`);
    return;
  }
  if (requiredRole === "admin" && !isAdmin) {
    window.location.replace("/login?role=admin&denied=1");
    return;
  }
  if (serverAuthed && guardEl.dataset.serverUid === user.uid) {
    hydrateWorkspaceAuthChrome(user, isAdmin);
    document.getElementById("workspace-auth-gate")?.classList.add("hidden");
    return;
  }

  const linkedStudentId = sessionStorage.getItem("track_linked_student_id") || "";
  try {
    await establishServerSession(user, requiredRole, linkedStudentId);
  } catch {
    // Continue with client-verified session if cookies are blocked
  }
  hydrateWorkspaceAuthChrome(user, isAdmin);
  const gateOverlay = document.getElementById("workspace-auth-gate");
  if (gateOverlay) {
    gateOverlay.classList.add("hidden");
  }
}

// --- Student Onboarding Form & Personal Details Hydration ---

function setOnboardingError(message: string | null): void {
  const box = document.getElementById("onboarding-error-box");
  const text = document.getElementById("onboarding-error-text");
  if (!box || !text) return;
  if (!message) {
    box.classList.add("hidden");
    text.textContent = "";
  } else {
    const successBox = document.getElementById("onboarding-success-box");
    if (successBox) successBox.classList.add("hidden");
    text.textContent = message;
    box.classList.remove("hidden");
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function setOnboardingSuccess(message: string | null): void {
  const box = document.getElementById("onboarding-success-box");
  const text = document.getElementById("onboarding-success-text");
  if (!box || !text) return;
  if (!message) {
    box.classList.add("hidden");
    text.textContent = "";
  } else {
    setOnboardingError(null);
    text.textContent = message;
    box.classList.remove("hidden");
  }
}

/**
 * Purpose: Initializes the Student Profile & Onboarding page (`/student/profile`), wiring sport tag toggles,
 * 4-step completion progress indicator, bio counter, validation, and saving to `/users/{uid}` in Firestore.
 */
function initStudentProfilePage(): void {
  const root = document.getElementById("track-profile-page");
  const form = document.getElementById("student-personal-details-form") as HTMLFormElement | null;
  if (!root || !form) return;

  const isSetupMode = root.dataset.setupMode === "true";
  const nextUrl = root.dataset.nextUrl || "/student";
  const nameInput = document.getElementById("onboard-name") as HTMLInputElement | null;
  const collegeInput = document.getElementById("onboard-college") as HTMLInputElement | null;
  const courseInput = document.getElementById("onboard-course") as HTMLInputElement | null;
  const durationInput = document.getElementById("onboard-duration") as HTMLInputElement | null;
  const ageInput = document.getElementById("onboard-age") as HTMLInputElement | null;
  const heightInput = document.getElementById("onboard-height") as HTMLInputElement | null;
  const weightInput = document.getElementById("onboard-weight") as HTMLInputElement | null;
  const bioInput = document.getElementById("onboard-bio") as HTMLTextAreaElement | null;
  const customSportInput = document.getElementById("onboard-custom-sport") as HTMLInputElement | null;
  const addSportBtn = document.getElementById("onboard-add-sport-btn") as HTMLButtonElement | null;
  const customSportsList = document.getElementById("onboard-custom-sports-list");
  const sportsCountEl = document.getElementById("onboard-sports-count");
  const bioCounterEl = document.getElementById("onboard-bio-counter");
  const submitBtn = document.getElementById("onboarding-submit-btn") as HTMLButtonElement | null;
  const progressLabel = document.getElementById("onboarding-progress-label");
  const progressPct = document.getElementById("onboarding-progress-pct");
  const setupBanner = document.getElementById("profile-setup-banner");

  const sportOptionButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-sport-option]")
  );
  const presetSportNames = new Set(
    sportOptionButtons.map((btn) => (btn.dataset.sportOption || "").trim())
  );

  let selectedSports: string[] = [];
  let isSaving = false;

  function setInlineError(inputId: string, message: string | null): void {
    const input = document.getElementById(inputId);
    const err = document.getElementById(`${inputId}-error`);
    if (input) {
      input.setAttribute("aria-invalid", String(Boolean(message)));
      input.classList.toggle("border-rose-500", Boolean(message));
      input.classList.toggle("border-slate-300", !message);
    }
    if (err) {
      err.textContent = message || "";
      err.classList.toggle("hidden", !message);
    }
  }

  function updateSectionProgress(): void {
    const s1 = Boolean(
      nameInput?.value.trim() &&
        collegeInput?.value.trim() &&
        courseInput?.value.trim() &&
        durationInput?.value.trim()
    );
    const parsedAge = Number(ageInput?.value || "");
    const s2 = Boolean(
      Number.isInteger(parsedAge) &&
        parsedAge >= 12 &&
        parsedAge <= 100 &&
        heightInput?.value.trim() &&
        weightInput?.value.trim()
    );
    const s3 = selectedSports.length > 0;
    const s4 = Boolean(bioInput?.value.trim());

    const states = [s1, s2, s3, s4];
    const completed = states.filter(Boolean).length;
    const pct = Math.round((completed / 4) * 100);

    if (progressLabel) {
      progressLabel.textContent = `${completed} of 4 done`;
    }
    if (progressPct) {
      progressPct.textContent = `${pct}%`;
    }

    states.forEach((done, idx) => {
      const stepBar = document.querySelector<HTMLElement>(`[data-progress-step="${idx + 1}"]`);
      if (stepBar) {
        stepBar.classList.toggle("bg-[#3157E8]", done);
        stepBar.classList.toggle("bg-[#E6E3DC]", !done);
      }
      const statusEl = document.getElementById(`section-status-${idx + 1}`);
      if (statusEl) {
        statusEl.textContent = done ? "Done" : "Required";
        statusEl.classList.toggle("text-[#15803D]", done);
        statusEl.classList.toggle("text-[#858585]", !done);
      }
    });
  }

  function renderSportsSelection(): void {
    const selectedSet = new Set(selectedSports.map((s) => s.toLowerCase()));

    sportOptionButtons.forEach((btn) => {
      const name = (btn.dataset.sportOption || "").trim();
      const active = selectedSet.has(name.toLowerCase());
      btn.setAttribute("aria-pressed", String(active));
      btn.classList.toggle("border-[#3157E8]", active);
      btn.classList.toggle("bg-[#E8E3FA]", active);
      btn.classList.toggle("text-[#3157E8]", active);
      btn.classList.toggle("border-[#E6E3DC]", !active);
      btn.classList.toggle("bg-white", !active);
      btn.classList.toggle("text-[#242424]", !active);
      const check = btn.querySelector("[data-sport-check]");
      if (check) check.classList.toggle("hidden", !active);
    });

    const customItems = selectedSports.filter(
      (s) => !Array.from(presetSportNames).some((p) => p.toLowerCase() === s.toLowerCase())
    );

    if (customSportsList) {
      if (customItems.length === 0) {
        customSportsList.innerHTML = "";
        customSportsList.classList.add("hidden");
        customSportsList.classList.remove("flex");
      } else {
        customSportsList.classList.remove("hidden");
        customSportsList.classList.add("flex");
        customSportsList.innerHTML = "";
        customItems.forEach((sportName) => {
          const itemBtn = document.createElement("button");
          itemBtn.type = "button";
          itemBtn.className =
            "inline-flex items-center gap-2 rounded-lg border border-[#3157E8]/30 bg-[#E8E3FA] px-3 py-1.5 text-xs font-semibold text-[#3157E8] hover:border-[#DC2626]/40 hover:bg-[#FEF2F2] hover:text-[#DC2626] transition-colors";
          itemBtn.setAttribute("aria-label", `Remove ${sportName}`);
          const labelSpan = document.createElement("span");
          labelSpan.textContent = sportName;
          const xSpan = document.createElement("span");
          xSpan.textContent = "×";
          xSpan.className = "text-[#3157E8] font-bold";
          itemBtn.append(labelSpan, xSpan);
          itemBtn.addEventListener("click", () => {
            selectedSports = selectedSports.filter(
              (s) => s.toLowerCase() !== sportName.toLowerCase()
            );
            renderSportsSelection();
            updateSectionProgress();
          });
          customSportsList.appendChild(itemBtn);
        });
      }
    }

    if (sportsCountEl) {
      sportsCountEl.textContent = `${selectedSports.length} / 10 selected`;
    }
    if (selectedSports.length > 0) {
      setInlineError("onboard-sports", null);
    }
  }

  function toggleSport(name: string): void {
    const cleaned = name.trim().slice(0, 60);
    if (!cleaned) return;
    const existsIdx = selectedSports.findIndex(
      (s) => s.toLowerCase() === cleaned.toLowerCase()
    );
    if (existsIdx >= 0) {
      selectedSports.splice(existsIdx, 1);
    } else {
      if (selectedSports.length >= 10) {
        setInlineError("onboard-sports", "You can select up to 10 sports.");
        return;
      }
      selectedSports.push(cleaned);
    }
    renderSportsSelection();
    updateSectionProgress();
  }

  function addCustomSport(): void {
    if (!customSportInput) return;
    const raw = customSportInput.value.trim().slice(0, 60);
    if (!raw) return;
    const alreadyExists = selectedSports.some((s) => s.toLowerCase() === raw.toLowerCase());
    if (alreadyExists) {
      customSportInput.value = "";
      return;
    }
    if (selectedSports.length >= 10) {
      setInlineError("onboard-sports", "You can add up to 10 sports.");
      return;
    }
    selectedSports.push(raw);
    customSportInput.value = "";
    renderSportsSelection();
    updateSectionProgress();
  }

  sportOptionButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      toggleSport(btn.dataset.sportOption || "");
    });
  });

  addSportBtn?.addEventListener("click", addCustomSport);
  customSportInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addCustomSport();
    }
  });

  // Duration preset helpers
  document.querySelectorAll<HTMLButtonElement>("[data-duration-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!durationInput) return;
      durationInput.value = btn.dataset.durationPreset || "";
      setInlineError("onboard-duration", null);
      updateSectionProgress();
      durationInput.focus();
    });
  });

  // Live bio counter & progress updates
  const updateBioCounter = (): void => {
    if (!bioInput || !bioCounterEl) return;
    bioCounterEl.textContent = `${bioInput.value.length} / 600`;
  };

  [nameInput, collegeInput, courseInput, durationInput, ageInput, heightInput, weightInput].forEach((input) => {
    input?.addEventListener("input", () => {
      setInlineError(input.id, null);
      updateSectionProgress();
    });
  });

  bioInput?.addEventListener("input", () => {
    setInlineError("onboard-bio", null);
    updateBioCounter();
    updateSectionProgress();
  });

  document.getElementById("onboarding-error-dismiss")?.addEventListener("click", () => {
    setOnboardingError(null);
  });
  document.getElementById("onboarding-success-dismiss")?.addEventListener("click", () => {
    setOnboardingSuccess(null);
  });

  // Allow auth listener to hydrate previously saved profile details
  onboardingHydrateCallback = (profile: UserProfileDoc, user: User) => {
    const resolvedName = (profile.displayName || user.displayName || "").trim();
    const resolvedEmail = (profile.email || user.email || "").trim();

    const headerName = document.getElementById("prof-header-name");
    const headerMeta = document.getElementById("prof-header-meta");
    if (headerName && resolvedName) headerName.textContent = resolvedName;
    if (headerMeta && resolvedEmail) headerMeta.textContent = resolvedEmail;

    if (setupBanner) {
      setupBanner.classList.toggle("hidden", !isSetupMode && Boolean(profile.profileCompleted));
    }

    if (nameInput && !nameInput.value && resolvedName) {
      nameInput.value = resolvedName;
    }
    if (collegeInput && !collegeInput.value && profile.college) {
      collegeInput.value = profile.college;
    }
    if (courseInput && !courseInput.value && profile.course) {
      courseInput.value = profile.course;
    }
    if (durationInput && !durationInput.value && profile.duration) {
      durationInput.value = profile.duration;
    }
    if (ageInput && !ageInput.value && typeof profile.age === "number") {
      ageInput.value = String(profile.age);
    }
    if (heightInput && !heightInput.value && profile.height) {
      heightInput.value = profile.height;
    }
    if (weightInput && !weightInput.value && profile.weight) {
      weightInput.value = profile.weight;
    }
    if (bioInput && !bioInput.value && profile.bio) {
      bioInput.value = profile.bio;
    }
    if (selectedSports.length === 0 && Array.isArray(profile.sportsPlayed) && profile.sportsPlayed.length > 0) {
      selectedSports = profile.sportsPlayed.slice(0, 10);
    }
    renderSportsSelection();
    updateBioCounter();
    updateSectionProgress();
  };

  function setOnboardingBusy(busy: boolean): void {
    isSaving = busy;
    if (!submitBtn) return;
    submitBtn.disabled = busy;
    submitBtn.setAttribute("aria-busy", String(busy));
    const spinner = submitBtn.querySelector("[data-btn-spinner]");
    const label = submitBtn.querySelector("[data-submit-label]");
    if (spinner) spinner.classList.toggle("hidden", !busy);
    if (label) {
      label.textContent = busy
        ? "Saving..."
        : isSetupMode
          ? "Save & Continue"
          : "Save Details";
    }
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isSaving) return;
    setOnboardingError(null);
    setOnboardingSuccess(null);

    const displayName = (nameInput?.value || "").trim().slice(0, 100);
    const college = (collegeInput?.value || "").trim().slice(0, 120);
    const course = (courseInput?.value || "").trim().slice(0, 100);
    const duration = (durationInput?.value || "").trim().slice(0, 60);
    const rawAge = (ageInput?.value || "").trim();
    const age = Number(rawAge);
    const height = (heightInput?.value || "").trim().slice(0, 40);
    const weight = (weightInput?.value || "").trim().slice(0, 40);
    const bio = (bioInput?.value || "").trim().slice(0, 600);
    const sportsPlayed = selectedSports
      .map((s) => s.trim().slice(0, 60))
      .filter((s) => s.length >= 1)
      .slice(0, 10);

    let firstInvalid: HTMLElement | null = null;
    if (!displayName) {
      setInlineError("onboard-name", "Please enter your full name.");
      firstInvalid = firstInvalid || nameInput;
    }
    if (!college) {
      setInlineError("onboard-college", "Please enter your college or university name.");
      firstInvalid = firstInvalid || collegeInput;
    }
    if (!course) {
      setInlineError("onboard-course", "Please enter your course.");
      firstInvalid = firstInvalid || courseInput;
    }
    if (!duration) {
      setInlineError("onboard-duration", "Please enter your course duration (e.g., 4 Years).");
      firstInvalid = firstInvalid || durationInput;
    }
    if (!rawAge || !Number.isInteger(age) || age < 12 || age > 100) {
      setInlineError("onboard-age", "Enter a valid age between 12 and 100.");
      firstInvalid = firstInvalid || ageInput;
    }
    if (!height) {
      setInlineError("onboard-height", "Please enter your height (e.g., 178 cm).");
      firstInvalid = firstInvalid || heightInput;
    }
    if (!weight) {
      setInlineError("onboard-weight", "Please enter your weight (e.g., 68 kg).");
      firstInvalid = firstInvalid || weightInput;
    }
    if (sportsPlayed.length === 0) {
      setInlineError("onboard-sports", "Please pick or add at least one sport you play.");
      firstInvalid = firstInvalid || customSportInput;
    }
    if (!bio) {
      setInlineError("onboard-bio", "Please write a short bio about yourself.");
      firstInvalid = firstInvalid || bioInput;
    }

    if (firstInvalid) {
      firstInvalid.focus();
      setOnboardingError("Please fill in all highlighted fields before saving.");
      return;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      setOnboardingError("Your session has expired. Please sign in again.");
      return;
    }

    setOnboardingBusy(true);
    let redirecting = false;

    try {
      const uid = sanitizeId(user.uid);
      const userPath = `users/${uid}`;
      const userRef = doc(db, "users", uid);
      const snap = await getDoc(userRef);

      if (!snap.exists()) {
        await syncUserProfileInFirestore(user, "student", "");
      }

      if (displayName && displayName !== (user.displayName || "").trim()) {
        await updateProfile(user, { displayName }).catch(() => {});
      }

      try {
        await updateDoc(userRef, {
          displayName,
          college,
          course,
          duration,
          age,
          height,
          weight,
          sportsPlayed,
          bio,
          profileCompleted: true,
          updatedAt: serverTimestamp()
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }

      const headerName = document.getElementById("prof-header-name");
      if (headerName) headerName.textContent = displayName;
      document.querySelectorAll<HTMLElement>("[data-auth-user-name]").forEach((el) => {
        el.textContent = displayName;
      });
      if (setupBanner) setupBanner.classList.add("hidden");

      if (isSetupMode) {
        setOnboardingSuccess("Details saved! Taking you to your dashboard...");
        redirecting = true;
        window.setTimeout(() => {
          window.location.href = nextUrl || "/student";
        }, 450);
      } else {
        setOnboardingSuccess("Your details have been saved.");
      }
    } catch (err) {
      setOnboardingError(
        mapFirebaseAuthError(err, "Could not save your details. Please try again.")
      );
    } finally {
      if (!redirecting) {
        setOnboardingBusy(false);
      }
    }
  });

  renderSportsSelection();
  updateBioCounter();
  updateSectionProgress();
}

/**
 * Purpose: Fetches `/users/{uid}` from Firestore and populates `/student/profile` inputs plus the onboarding reminder banner on `/student`.
 */
async function hydrateStudentPersonalProfile(user: User | null): Promise<void> {
  if (!user || !user.emailVerified) return;

  const needsProfileData = Boolean(
    document.getElementById("track-profile-page") ||
      document.getElementById("student-onboarding-reminder")
  );
  if (!needsProfileData) return;

  const uid = sanitizeId(user.uid);
  const userPath = `users/${uid}`;
  let profile: UserProfileDoc | null = null;

  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (snap.exists()) {
      profile = snap.data() as UserProfileDoc;
    }
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.GET, userPath);
    } catch {
      return;
    }
  }

  if (onboardingHydrateCallback) {
    onboardingHydrateCallback(
      profile || {
        uid,
        displayName: user.displayName || "",
        email: user.email || "",
        role: "student",
        profileCompleted: false
      },
      user
    );
  }

  // Show reminder on Student Dashboard if personal details are not filled yet
  const reminderBanner = document.getElementById("student-onboarding-reminder");
  if (reminderBanner) {
    const completed = Boolean(profile?.profileCompleted);
    reminderBanner.classList.toggle("hidden", completed);
  }
}

/**
 * Purpose: Initializes the Admin Profile page (`/admin/profile`), syncing live summary preview fields
 * and persisting official staff details (`designation`, `department`, `adminRole`, `officeLocation`, `contactNumber`) to `/users/{uid}`.
 */
function initAdminProfilePage(): void {
  const page = document.getElementById("track-admin-profile-page");
  const form = document.getElementById("admin-profile-form") as HTMLFormElement | null;
  if (!page || !form) return;

  const isSetupMode = page.dataset.setupMode === "true";
  const nextUrl = (page.dataset.nextUrl || "/admin").trim();

  const nameInput = document.getElementById("admin-prof-name") as HTMLInputElement | null;
  const designationInput = document.getElementById("admin-prof-designation") as HTMLInputElement | null;
  const departmentInput = document.getElementById("admin-prof-department") as HTMLInputElement | null;
  const roleInput = document.getElementById("admin-prof-role") as HTMLInputElement | null;
  const officeInput = document.getElementById("admin-prof-office") as HTMLInputElement | null;
  const contactInput = document.getElementById("admin-prof-contact") as HTMLInputElement | null;
  const submitBtn = document.getElementById("admin-profile-submit-btn") as HTMLButtonElement | null;
  const setupBanner = document.getElementById("admin-setup-banner");
  const errBox = document.getElementById("admin-profile-error");
  const okBox = document.getElementById("admin-profile-success");

  const setBannerMsg = (box: HTMLElement | null, msg: string | null) => {
    if (!box) return;
    if (!msg) {
      box.textContent = "";
      box.classList.add("hidden");
    } else {
      box.textContent = msg;
      box.classList.remove("hidden");
    }
  };

  const setFieldErr = (inputId: string, msg: string | null) => {
    const input = document.getElementById(inputId);
    const errEl = document.getElementById(`${inputId}-error`);
    if (errEl) {
      errEl.textContent = msg || "";
      errEl.classList.toggle("hidden", !msg);
    }
    if (input) {
      input.classList.toggle("border-rose-500", Boolean(msg));
      input.classList.toggle("border-slate-300", !msg);
    }
  };

  const updateSummaryPreview = (email?: string) => {
    const setText = (id: string, val: string, fallback = "—") => {
      const el = document.getElementById(id);
      if (el) el.textContent = val.trim() || fallback;
    };
    const fullName = nameInput?.value || "";
    setText("admin-summary-name", fullName, "Administrator");
    if (email) setText("admin-summary-email", email, "");
    setText("admin-summary-designation", designationInput?.value || "");
    setText("admin-summary-department", departmentInput?.value || "");
    setText("admin-summary-role", roleInput?.value || "");
    setText("admin-summary-office", officeInput?.value || "");
    setText("admin-summary-contact", contactInput?.value || "");
  };

  [nameInput, designationInput, departmentInput, roleInput, officeInput, contactInput].forEach((inp) => {
    inp?.addEventListener("input", () => {
      setFieldErr(inp.id, null);
      updateSummaryPreview();
    });
  });

  adminProfileHydrateCallback = (profile: UserProfileDoc, user: User) => {
    const nameVal = (profile.displayName || user.displayName || "").trim();
    const emailVal = (profile.email || user.email || "").trim();
    const headerName = document.getElementById("admin-prof-header-name");
    const headerMeta = document.getElementById("admin-prof-header-meta");
    if (headerName && nameVal) headerName.textContent = nameVal;
    if (headerMeta && emailVal) headerMeta.textContent = emailVal;

    if (setupBanner) {
      setupBanner.classList.toggle("hidden", !isSetupMode && Boolean(profile.adminProfileCompleted));
    }

    if (nameInput && !nameInput.value && nameVal) nameInput.value = nameVal;
    if (designationInput && !designationInput.value && profile.designation) {
      designationInput.value = profile.designation;
    }
    if (departmentInput && !departmentInput.value && profile.department) {
      departmentInput.value = profile.department;
    }
    if (roleInput && !roleInput.value && profile.adminRole) {
      roleInput.value = profile.adminRole;
    }
    if (officeInput && !officeInput.value && profile.officeLocation) {
      officeInput.value = profile.officeLocation;
    }
    if (contactInput && !contactInput.value && profile.contactNumber) {
      contactInput.value = profile.contactNumber;
    }

    updateSummaryPreview(emailVal);
  };

  let isSaving = false;
  const setSaving = (busy: boolean) => {
    isSaving = busy;
    if (!submitBtn) return;
    submitBtn.disabled = busy;
    const spinner = submitBtn.querySelector<HTMLElement>("[data-btn-spinner]");
    const label = submitBtn.querySelector<HTMLElement>("[data-submit-label]");
    if (spinner) spinner.classList.toggle("hidden", !busy);
    if (label) {
      label.textContent = busy
        ? "Saving..."
        : isSetupMode
          ? "Save & Continue to Dashboard"
          : "Save Admin Details";
    }
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isSaving) return;

    setBannerMsg(errBox, null);
    setBannerMsg(okBox, null);

    const displayName = (nameInput?.value || "").trim().slice(0, 100);
    const designation = (designationInput?.value || "").trim().slice(0, 100);
    const department = (departmentInput?.value || "").trim().slice(0, 100);
    const adminRole = (roleInput?.value || "").trim().slice(0, 100);
    const officeLocation = (officeInput?.value || "").trim().slice(0, 120);
    const contactNumber = (contactInput?.value || "").trim().slice(0, 30);

    let firstInvalid: HTMLElement | null = null;
    if (!displayName) {
      setFieldErr("admin-prof-name", "Please enter your full name.");
      firstInvalid = firstInvalid || nameInput;
    }
    if (!designation) {
      setFieldErr("admin-prof-designation", "Please enter your designation.");
      firstInvalid = firstInvalid || designationInput;
    }
    if (!department) {
      setFieldErr("admin-prof-department", "Please enter your department.");
      firstInvalid = firstInvalid || departmentInput;
    }
    if (!adminRole) {
      setFieldErr("admin-prof-role", "Please enter your role.");
      firstInvalid = firstInvalid || roleInput;
    }
    if (!officeLocation) {
      setFieldErr("admin-prof-office", "Please enter your office block and room number.");
      firstInvalid = firstInvalid || officeInput;
    }
    if (!contactNumber) {
      setFieldErr("admin-prof-contact", "Please enter your contact number.");
      firstInvalid = firstInvalid || contactInput;
    }

    if (firstInvalid) {
      firstInvalid.focus();
      setBannerMsg(errBox, "Please complete all required administrator fields before saving.");
      return;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      setBannerMsg(errBox, "Your session has expired. Please sign in again.");
      return;
    }

    setSaving(true);
    let redirecting = false;
    try {
      const uid = sanitizeId(user.uid);
      const userPath = `users/${uid}`;
      const userRef = doc(db, "users", uid);
      const snap = await getDoc(userRef);
      if (!snap.exists()) {
        await syncUserProfileInFirestore(user, "admin", "");
      }

      if (displayName !== (user.displayName || "").trim()) {
        await updateProfile(user, { displayName }).catch(() => undefined);
      }

      try {
        await updateDoc(userRef, {
          displayName,
          designation,
          department,
          adminRole,
          officeLocation,
          contactNumber,
          adminProfileCompleted: true,
          updatedAt: serverTimestamp()
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }

      const headerName = document.getElementById("admin-prof-header-name");
      if (headerName) headerName.textContent = displayName;
      document.querySelectorAll("[data-auth-user-name]").forEach((el) => {
        el.textContent = displayName;
      });
      if (setupBanner) setupBanner.classList.add("hidden");
      updateSummaryPreview(user.email || "");

      if (isSetupMode) {
        setBannerMsg(okBox, "Administrator details saved! Opening your dashboard...");
        redirecting = true;
        window.setTimeout(() => {
          window.location.href = nextUrl || "/admin";
        }, 450);
      } else {
        setBannerMsg(okBox, "Your administrator details have been saved.");
      }
    } catch (err) {
      setBannerMsg(errBox, mapFirebaseAuthError(err, "Could not save your administrator details. Please try again."));
    } finally {
      if (!redirecting) setSaving(false);
    }
  });
}

/**
 * Purpose: Fetches `/users/{uid}` for an authenticated administrator to hydrate `/admin/profile` and `/admin` reminder banners.
 */
async function hydrateAdminProfile(user: User | null, isAdmin: boolean): Promise<void> {
  if (!user || !user.emailVerified || !isAdmin) return;

  const needsAdminProfile = Boolean(
    document.getElementById("track-admin-profile-page") ||
      document.getElementById("admin-onboarding-reminder")
  );
  if (!needsAdminProfile) return;

  const uid = sanitizeId(user.uid);
  const userPath = `users/${uid}`;
  let profile: UserProfileDoc | null = null;

  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (snap.exists()) {
      profile = snap.data() as UserProfileDoc;
    }
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.GET, userPath);
    } catch {
      return;
    }
  }

  if (adminProfileHydrateCallback) {
    adminProfileHydrateCallback(
      profile || {
        uid,
        displayName: user.displayName || "",
        email: user.email || "",
        role: "admin",
        adminProfileCompleted: false
      },
      user
    );
  }

  const reminderBanner = document.getElementById("admin-onboarding-reminder");
  if (reminderBanner) {
    const completed = Boolean(profile?.adminProfileCompleted);
    reminderBanner.classList.toggle("hidden", completed);
  }
}

// Application startup hook: once the HTML DOM finishes parsing, initialize page-specific forms,
// attach Sign Out buttons, connect `live-render.ts` to `realtime-db.ts`, and begin streaming public collections.
document.addEventListener("DOMContentLoaded", () => {
  initLoginPageControls();
  initStudentProfilePage();
  initAdminProfilePage();

  // Wire sign-out controls
  document.querySelectorAll<HTMLElement>("[data-sign-out-btn]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      void logout();
    });
  });

  // Start real-time Cloud Firestore subscriptions
  subscribeLiveState((liveState) => {
    renderLivePage(liveState);
  });
  startRealtimeSubscriptions();

  const params = new URLSearchParams(window.location.search);
  if (params.get("denied") === "1") {
    setLoginError("Admin access is required for that page. Please sign in with an admin account.");
  }
});

// A missing profile alone may just be a new sign-up. Confirm with Auth first.
window.addEventListener("track:profile-missing", async event => {
  const uid = (event as CustomEvent<string>).detail;
  const user = auth.currentUser;
  if (!user || user.uid !== uid) return;
  try {
    await user.reload();
  } catch (error) {
    if ((error as {code?: string}).code !== "auth/user-not-found") return;
    try { localStorage.removeItem("track.event.v1." + uid); } catch { /* Storage unavailable */ }
    if (!auth.currentUser || auth.currentUser.uid === uid) await logout();
  }
});

// Observe Firebase Authentication State & sync Admin real-time context.
// Sequence counter (`authStateSeq`) guarantees out-of-order async checks cannot overwrite newer auth transitions.
let authStateSeq = 0;
let lastSyncedUid: string | null = null;

onAuthStateChanged(auth, async (user) => {
  const seq = ++authStateSeq;
  const workspaceGate = document.getElementById("workspace-auth-gate");
  workspaceGate?.classList.remove("hidden");
  const nextUid = user && user.emailVerified ? user.uid : null;

  // Synchronously detach previous user's Firestore listeners BEFORE any async awaits
  if (!nextUid || nextUid !== lastSyncedUid) {
    clearUserScopedSubscriptions();
    lastSyncedUid = null;
  }

  let isAdmin = false;
  const adminPage = document.querySelector('[data-requires-auth="admin"]');
  if (user && !user.emailVerified && adminPage) {
    await user.reload().catch(() => {});
  }
  if (user?.emailVerified) {
    try {
      isAdmin = await checkAdminAuthorization(user);
    } catch {
      // A token refresh below retries a failed grant read on admin pages.
    }
    if (!isAdmin && adminPage) {
      try {
        await user.getIdToken(true);
        isAdmin = (await getDocFromServer(doc(db, "admins", user.uid))).exists();
      } catch {
        if (seq !== authStateSeq) return;
        const gate = document.getElementById("workspace-auth-gate");
        if (gate) gate.innerHTML = '<div class="p-6 text-center">Could not verify admin access. Check your connection. <a class="underline" href="/admin">Retry</a> · <a class="underline" href="/login?role=admin">Sign in again</a></div>';
        return;
      }
    }
  }

  if (seq !== authStateSeq) return;

  syncAdminRealtimeContext(user, isAdmin);
  lastSyncedUid = user?.emailVerified ? user.uid : null;
  window.dispatchEvent(new Event("track:auth-ready"));
  updateActiveSessionBanner(user, isAdmin);

  await guardProtectedWorkspace(user, isAdmin);
  if (seq !== authStateSeq) return;

  await hydrateStudentPersonalProfile(user);
  if (seq !== authStateSeq) return;

  await hydrateAdminProfile(user, isAdmin);
});

// Expose `window.TrackAuth` helpers globally for debugging or external scripts.

declare global {
  interface Window {
    TrackAuth?: {
      loginWithGoogle: typeof loginWithGoogle;
      loginWithEmailPassword: typeof loginWithEmailPassword;
      requestPasswordReset: typeof requestPasswordReset;
      logout: typeof logout;
      getIdToken: () => Promise<string | null>;
    };
  }
}

window.TrackAuth = {
  loginWithGoogle,
  loginWithEmailPassword,
  requestPasswordReset,
  logout,
  getIdToken: async () => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return null;
    }
  }
};

if (TRACK_DEMO) {
  for (const role of ['student','admin'] as const) {
    const panel = document.getElementById('panel-'+role+'-auth');
    if (!panel) continue;
    const email = role+'@example.test';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'w-full bg-black text-white rounded-lg p-4 font-bold';
    button.textContent = 'Try as '+(role==='admin'?'admin':'student');
    button.onclick = () => loginWithEmailPassword(role,{email,password:'TrackDemo1!',mode:'login' as AuthMode});
    const note = document.createElement('p');
    note.className = 'my-4 text-sm';
    note.textContent = 'Local demo. Use fictional information only. Data stays in this browser.';
    panel.replaceChildren(note,button);
  }
}
