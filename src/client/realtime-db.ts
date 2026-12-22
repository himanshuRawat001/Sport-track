/**
 * ============================================================================
 * FILE SUMMARY: src/client/realtime-db.ts
 * ============================================================================
 * 1. File Name & Purpose:
 *    src/client/realtime-db.ts — The real-time Cloud Firestore data layer and
 *    in-browser state store for Track. It listens to live database updates,
 *    maintains `state`, notifies the UI renderer, and exposes `window.TrackDB`.
 *
 * 2. Responsibilities:
 *    - Subscribe to public collections (`sports`, `students`, `matches`, `posts`,
 *      `performanceHistory`, `leaderboard`) via Firestore `onSnapshot` listeners.
 *    - Dynamically manage nested subcollection listeners for `/posts/{id}/teams`
 *      and `/posts/{id}/enrollments`, plus private user-scoped listeners
 *      (`/users/{uid}`, `/users/{uid}/practiceLogs`, `/studentContacts`).
 *    - Provide safe, Firestore-rule-compliant CRUD functions for Events & Teams,
 *      Team/Individual Student Enrollment (`runTransaction`), Participant Removal,
 *      One-Time Result Finalization & Points Scoring (`finalizeEventResults`),
 *      Students, Practice Logs, Sports, and Matches.
 *    - Publish the `window.TrackDB` API so `/public/js/app.js` (vanilla JS) can
 *      trigger typed Firestore operations.
 *
 * 3. Important Exports & Variables:
 *    - `state` (live in-memory store), `subscribeLiveState()`, `getLiveState()`
 *    - `startRealtimeSubscriptions()`, `syncAdminRealtimeContext()`,
 *      `clearUserScopedSubscriptions()`
 *    - `createPost()`, `updatePost()`, `updateEventStatus()`, `togglePostPin()`,
 *      `deletePost()`, `enrollInEvent()`, `withdrawFromEvent()`,
 *      `removeEventParticipant()`, `finalizeEventResults()`
 *    - `createStudent()`, `updateStudent()`, `deleteStudent()`, `toggleEnrollment()`,
 *      `addPerformanceLog()`, `savePersonalPracticeLog()`, `deletePersonalPracticeLog()`
 *    - `scheduleMatch()`,
 *      `recordMatchResult()`, `deleteMatch()`
 *    - `window.TrackDB`
 *
 * 4. Connected Files:
 *    - Imports `db`, `auth`, sanitizers, and `handleFirestoreError` from
 *      `/src/client/firebase-app.ts`.
 *    - Imports TypeScript types and `DEMO_DOC_IDS_TO_PRUNE` from
 *      `/src/client/seed-data.ts`.
 *    - Called by `/src/client/auth.ts` (boots listeners on startup and updates
 *      auth/admin context), `/src/client/live-render.ts` (reads `state` on every
 *      change), and `/public/js/app.js` (calls `window.TrackDB.*` on user actions).
 *    - All writes are validated server-side by `/firestore.rules`.
 *
 * 5. Data Flow (In & Out):
 *    - In: Real-time snapshots pushed by Cloud Firestore + user form/action
 *      arguments passed from `public/js/app.js` and `auth.ts`.
 *    - Out: Normalized TypeScript records stored in `state` and pushed to
 *      registered `StateListener` callbacks (`live-render.ts`), plus Promises
 *      resolving/rejecting back to `app.js`.
 *
 * 6. Position in Overall Application Flow:
 *    Central data engine of the live frontend. Instead of polling Express REST
 *    APIs on every click, Track streams updates straight from Firestore here.
 *
 * 7. Simple Explanation:
 *    Think of this file as the app's live control tower for data: whenever a
 *    sport, match, event, team seat, or score changes in Cloud Firestore, this
 *    file hears about it instantly, updates `state`, and tells `live-render.ts`
 *    to repaint the page.
 * ============================================================================
 */

import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  where,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  runTransaction,
  serverTimestamp,
  type Unsubscribe,
  type Timestamp
} from "firebase/firestore";
import type { User } from "firebase/auth";
import {
  db,
  auth,
  OperationType,
  handleFirestoreError,
  sanitizeShortId,
  sanitizeOptionalId,
  sanitizeId,
  sanitizeText,
  generateShortId
} from "./firebase-app";
import {
  DEMO_DOC_IDS_TO_PRUNE,
  type SportRecord,
  type StudentRecord,
  type MatchRecord,
  type AdminPostRecord,
  type AdminPostCategory,
  type EventStatus,
  type ParticipationType,
  type EventTeamRecord,
  type EventEnrollmentRecord,
  type PerformanceRecord,
  type LeaderboardEntryRecord,
  type SplitLogRecord,
  type PersonalPracticeLogRecord
} from "./seed-data";

// Central live state snapshot consumed by `src/client/live-render.ts` and `public/js/app.js`.
export interface LiveDatabaseState {
  sports: SportRecord[];
  students: StudentRecord[];
  contacts: Record<string, string>;
  matches: MatchRecord[];
  posts: AdminPostRecord[];
  teamsByPost: Record<string, EventTeamRecord[]>;
  myEventEnrollments: Record<string, boolean>;
  myEnrollmentDetails: Record<string, EventEnrollmentRecord | null>;
  applicationErrors: Record<string, boolean>;
  eventEnrollmentsByPost: Record<string, EventEnrollmentRecord[]>;
  performanceHistory: PerformanceRecord[];
  leaderboard: LeaderboardEntryRecord[];
  personalPracticeLogs: PersonalPracticeLogRecord[];
  mySportsPlayed: string[];
  hasLoadedSports: boolean;
  hasLoadedStudents: boolean;
  hasLoadedMatches: boolean;
  hasLoadedPosts: boolean;
  hasLoadedPerformance: boolean;
  hasLoadedLeaderboard: boolean;
  hasLoadedPracticeLogs: boolean;
  isAuthenticated: boolean;
  currentUserUid: string | null;
  isAdmin: boolean;
}

type StateListener = (state: LiveDatabaseState) => void;

// Singleton reactive store in memory; mutated whenever Firestore snapshots arrive.
const state: LiveDatabaseState = {
  sports: [],
  students: [],
  contacts: {},
  matches: [],
  posts: [],
  teamsByPost: {},
  myEventEnrollments: {},
  myEnrollmentDetails: {},
  applicationErrors: {},
  eventEnrollmentsByPost: {},
  performanceHistory: [],
  leaderboard: [],
  personalPracticeLogs: [],
  mySportsPlayed: [],
  hasLoadedSports: false,
  hasLoadedStudents: false,
  hasLoadedMatches: false,
  hasLoadedPosts: false,
  hasLoadedPerformance: false,
  hasLoadedLeaderboard: false,
  hasLoadedPracticeLogs: false,
  isAuthenticated: false,
  currentUserUid: null,
  isAdmin: false
};

// Observer pattern: UI renderers register callbacks in `listeners` via `subscribeLiveState()`.
const listeners = new Set<StateListener>();
// Unsubscribe functions returned by Firestore `onSnapshot()` so we can cleanly tear down listeners.
let coreUnsubs: Unsubscribe[] = [];
let contactsUnsub: Unsubscribe | null = null;
let practiceLogsUnsub: Unsubscribe | null = null;
let userProfileUnsub: Unsubscribe | null = null;
let postTeamUnsubs: Unsubscribe[] = [];
let enrollmentUnsubs: Unsubscribe[] = [];
let currentAuthUser: User | null = null;
let pruningInProgress = false;
let initializedCore = false;

/**
 * Purpose: Notifies every subscribed UI listener (e.g., `renderLivePage`) that `state` changed.
 * When/Where Called: Executed at the end of every Firestore `onSnapshot` callback or context reset.
 * Parameters: None (reads module-level `listeners` and `state`).
 * Returns: void. Errors in one subscriber are caught so other subscribers still run.
 */
function notify(): void {
  listeners.forEach((cb) => {
    try {
      cb(state);
    } catch (err) {
      console.error("Live render error:", err);
    }
  });
}

/**
 * Purpose: Converts a Firestore `Timestamp` or `Date` into Unix epoch milliseconds for sorting.
 * When/Where Called: Called while mapping `posts`, `teams`, `enrollments`, `performanceHistory`, `leaderboard`, and `practiceLogs`.
 * Parameters: `val` — unknown field from Firestore document data.
 * Returns: Number of milliseconds since 1970 (defaults to `Date.now()` if server timestamp is still pending locally).
 */
function timestampToMs(val: unknown): number {
  if (typeof val === "number") return val;
  if (!val) return Date.now();
  if (typeof (val as Timestamp).toMillis === "function") {
    return (val as Timestamp).toMillis();
  }
  if (val instanceof Date) return val.getTime();
  return Date.now();
}

/**
 * Purpose: Calculates a readable duration string (e.g., `"2h 30m"` or `"45 min"`) from 24-hour start/end times.
 * When/Where Called: Called when creating/updating events (`sanitizeOptionalEventFields`) and rendering event cards (`live-render.ts`).
 * Parameters:
 *   - `startTime`: `"HH:MM"` start time.
 *   - `endTime`: `"HH:MM"` end time.
 *   - `fallbackDuration`: Optional fallback text if start/end times are incomplete.
 * Returns: Formatted duration string.
 */
export function computeDurationLabel(
  startTime?: string,
  endTime?: string,
  fallbackDuration?: string
): string {
  const start = (startTime || "").trim();
  const end = (endTime || "").trim();
  const startMatch = /^(\d{1,2}):(\d{2})$/.exec(start);
  const endMatch = /^(\d{1,2}):(\d{2})$/.exec(end);
  if (startMatch && endMatch) {
    const startMin = parseInt(startMatch[1], 10) * 60 + parseInt(startMatch[2], 10);
    const endMin = parseInt(endMatch[1], 10) * 60 + parseInt(endMatch[2], 10);
    const diff = endMin - startMin;
    if (diff > 0) {
      const hrs = Math.floor(diff / 60);
      const mins = diff % 60;
      if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
      if (hrs > 0) return `${hrs} ${hrs === 1 ? "hr" : "hrs"}`;
      return `${mins} min`;
    }
  }
  return (fallbackDuration || "").trim();
}

/**
 * Purpose: Determines whether an event is `"Upcoming"`, `"Ongoing"`, or `"Finished"`.
 * When/Where Called: Used during event creation (`sanitizeOptionalEventFields`), enrollment/withdrawal validation, and UI rendering (`live-render.ts`).
 * Parameters: `post` — partial `AdminPostRecord` containing `resultsFinalized`, `eventStatus`, `eventDate`, `eventTime`, and `endTime`.
 * Returns: `"Upcoming" | "Ongoing" | "Finished"`.
 * Step-by-step:
 *   1. If `resultsFinalized` is true or `eventStatus` is `"Finished"`, honors that explicit status immediately.
 *   2. Otherwise parses `eventDate` + `eventTime` / `endTime` into timestamps and compares against `Date.now()`.
 */
export function computeEffectiveEventStatus(post: Partial<AdminPostRecord>): EventStatus {
  if (post.resultsFinalized) return "Finished";
  if (post.eventStatus === "Finished") return "Finished";


  const dateStr = (post.eventDate || "").trim();
  if (!dateStr) return post.eventStatus || "Upcoming";

  const startStr = (post.eventTime || "").trim();
  const endStr = (post.endTime || "").trim();
  const startIso = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    ? `${dateStr}T${/^\d{1,2}:\d{2}/.test(startStr) ? startStr.padStart(5, "0") : "00:00"}:00`
    : "";

  if (!startIso) return post.eventStatus || "Upcoming";
  const startDt = new Date(startIso);
  if (Number.isNaN(startDt.getTime())) return post.eventStatus || "Upcoming";

  let endDt: Date;
  if (/^\d{1,2}:\d{2}/.test(endStr)) {
    endDt = new Date(`${dateStr}T${endStr.padStart(5, "0")}:00`);
    if (Number.isNaN(endDt.getTime()) || endDt.getTime() <= startDt.getTime()) {
      endDt = new Date(startDt.getTime() + 2 * 60 * 60 * 1000);
    }
  } else {
    endDt = new Date(`${dateStr}T23:59:59`);
  }

  const now = Date.now();
  if (now >= endDt.getTime()) return "Finished";
  if (post.eventStatus === "Ongoing") return "Ongoing";
  if (now >= startDt.getTime() && now <= endDt.getTime()) return "Ongoing";
  return "Upcoming";
}

/**
 * Purpose: Resolves a human-readable sport name for an event post (from `post.sportName`, matching `/sports` record, or `"Campus Athletics"` fallback).
 * Parameters: `post` (partial post object), `sports` (defaults to `state.sports`).
 * Returns: Displayable sport name string.
 */
export function resolveEventSportName(
  post: Partial<AdminPostRecord>,
  sports: SportRecord[] = state.sports
): string {
  if (post.sportName && post.sportName.trim()) return post.sportName.trim();
  if (post.sportId && post.sportId !== "all") {
    const found = sports.find((s) => s.id === post.sportId);
    if (found) return found.name;
  }
  return "Campus Athletics";
}

/**
 * Purpose: Subscribes a UI callback to real-time `state` changes; immediately replays `state` if data already loaded.
 * When/Where Called: Called by `initLiveRenderer()` in `src/client/live-render.ts`.
 * Parameters: `cb` — function receiving `LiveDatabaseState`.
 * Returns: An unsubscribe function to stop receiving updates.
 */
export function subscribeLiveState(cb: StateListener): () => void {
  listeners.add(cb);
  if (
    state.hasLoadedSports ||
    state.hasLoadedStudents ||
    state.hasLoadedMatches ||
    state.hasLoadedPosts ||
    state.hasLoadedPerformance ||
    state.hasLoadedLeaderboard
  ) {
    cb(state);
  }
  return () => listeners.delete(cb);
}

/**
 * Purpose: Returns the current in-memory `LiveDatabaseState` synchronously.
 * When/Where Called: Called via `window.TrackDB.getState()` from `public/js/app.js` for modals and client-side checks.
 */
export function getLiveState(): LiveDatabaseState {
  return state;
}

/**
 * Purpose: Unsubscribes all active `/posts/{postId}/teams` Firestore listeners to prevent memory leaks or duplicate listeners.
 */
function clearTeamSubscriptions(): void {
  postTeamUnsubs.forEach((unsub) => {
    try {
      unsub();
    } catch {
      // Ignore cleanup errors
    }
  });
  postTeamUnsubs = [];
}

/**
 * Purpose: Unsubscribes all active `/posts/{postId}/enrollments` Firestore listeners.
 */
function clearEnrollmentSubscriptions(): void {
  enrollmentUnsubs.forEach((unsub) => {
    try {
      unsub();
    } catch {
      // Ignore cleanup errors
    }
  });
  enrollmentUnsubs = [];
}

/**
 * Purpose: Attaches live `onSnapshot` listeners to `/posts/{postId}/teams` for every current event post.
 * When/Where Called: Triggered automatically whenever the root `posts` snapshot updates.
 * Step-by-step:
 *   1. Tears down existing team listeners and prunes deleted posts from `state.teamsByPost`.
 *   2. For each post, listens to public team docs, sorts them chronologically/alphabetically, stores them in `state.teamsByPost[post.id]`, and calls `notify()`.
 */
function syncPostTeamListeners(): void {
  clearTeamSubscriptions();

  const validPostIds = new Set(state.posts.map((p) => p.id));
  Object.keys(state.teamsByPost).forEach((pid) => {
    if (!validPostIds.has(pid)) delete state.teamsByPost[pid];
  });

  state.posts.forEach((post) => {
    const teamsQuery = query(
      collection(db, "posts", post.id, "teams"),
      where("visibility", "==", "public")
    );
    postTeamUnsubs.push(
      onSnapshot(
        teamsQuery,
        (snap) => {
          const teams: EventTeamRecord[] = snap.docs
            .map((d) => {
              const raw = d.data() as Record<string, unknown>;
              return {
                id: String(raw.id || d.id),
                postId: String(raw.postId || post.id),
                name: String(raw.name || "Team"),
                maxCapacity: typeof raw.maxCapacity === "number" ? raw.maxCapacity : 10,
                enrolledCount: typeof raw.enrolledCount === "number" ? raw.enrolledCount : 0,
                visibility: "public" as const,
                createdAtMs: timestampToMs(raw.createdAt)
              };
            })
            .sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0) || a.name.localeCompare(b.name));

          state.teamsByPost = {
            ...state.teamsByPost,
            [post.id]: teams
          };
          notify();
        },
        () => {
          // Non-fatal during concurrent post delete
        }
      )
    );
  });
}

/**
 * Purpose: Normalizes a raw Firestore enrollment document into a typed `EventEnrollmentRecord`.
 * Parameters: `dId` (document ID, equal to student UID), `postId` (parent event ID), `raw` (Firestore map).
 * Returns: Typed `EventEnrollmentRecord` with safe defaults.
 */
function mapEnrollmentDoc(dId: string, postId: string, raw: Record<string, unknown>): EventEnrollmentRecord {
  return {
    uid: String(raw.uid || dId),
    postId: String(raw.postId || postId),
    studentId: String(raw.studentId || ""),
    teamId: typeof raw.teamId === "string" ? raw.teamId : "",
    teamName: typeof raw.teamName === "string" ? raw.teamName : "",
    studentName: String(raw.studentName || "Student"),
    email: typeof raw.email === "string" ? raw.email : "",
    college: typeof raw.college === "string" ? raw.college : "",
    course: typeof raw.course === "string" ? raw.course : "",
    duration: typeof raw.duration === "string" ? raw.duration : "",
    age: typeof raw.age === "number" ? raw.age : undefined,
    height: typeof raw.height === "string" ? raw.height : "",
    weight: typeof raw.weight === "string" ? raw.weight : "",
    sportsPlayed: Array.isArray(raw.sportsPlayed)
      ? raw.sportsPlayed.map((s) => String(s)).filter(Boolean)
      : [],
    bio: typeof raw.bio === "string" ? raw.bio : "",
    createdAtMs: timestampToMs(raw.createdAt)
  };
}

/**
 * Purpose: Subscribes to event enrollment subcollections based on who is signed in.
 * When/Where Called: Called when `posts` updates OR when `syncAdminRealtimeContext()` switches auth state.
 * Interactions:
 *   - For any verified user, listens to `/posts/{postId}/enrollments/{uid}` (own enrollment status + selected team).
 *   - For verified admins (`state.isAdmin`), ALSO listens to the entire `/posts/{postId}/enrollments` collection
 *     so admin dashboards and `/admin/events/:id` show live participant rosters.
 *   - Signed-out or unverified users clear enrollment state immediately to respect PII rules.
 */
function syncEventEnrollmentListeners(): void {
  clearEnrollmentSubscriptions();

  if (
    !currentAuthUser ||
    !currentAuthUser.emailVerified ||
    auth.currentUser?.uid !== currentAuthUser.uid
  ) {
    state.myEventEnrollments = {};
    state.myEnrollmentDetails = {};
    state.eventEnrollmentsByPost = {};
    notify();
    return;
  }

  const uid = currentAuthUser.uid;
  const canViewAllEnrollments = state.isAdmin;

  const validPostIds = new Set(state.posts.map((p) => p.id));
  Object.keys(state.myEventEnrollments).forEach((pid) => {
    if (!validPostIds.has(pid)) delete state.myEventEnrollments[pid];
  });
  Object.keys(state.myEnrollmentDetails).forEach((pid) => {
    if (!validPostIds.has(pid)) delete state.myEnrollmentDetails[pid];
  });
  Object.keys(state.eventEnrollmentsByPost).forEach((pid) => {
    if (!state.isAdmin || !state.posts.some(p => p.id === pid && p.authorUid === uid)) delete state.eventEnrollmentsByPost[pid];
  });

  state.posts.forEach((post) => {
    const selfRef = doc(db, "posts", post.id, "enrollments", uid);
    enrollmentUnsubs.push(
      onSnapshot(
        selfRef,
        (snap) => {
          if (state.currentUserUid !== uid) return;
          if (!state.isAdmin) delete state.applicationErrors[post.id];
          state.myEventEnrollments = {
            ...state.myEventEnrollments,
            [post.id]: snap.exists()
          };
          state.myEnrollmentDetails = {
            ...state.myEnrollmentDetails,
            [post.id]: snap.exists()
              ? mapEnrollmentDoc(snap.id, post.id, snap.data() as Record<string, unknown>)
              : null
          };
          notify();
        },
        () => {
          if (state.currentUserUid !== uid || state.isAdmin) return;
          state.applicationErrors[post.id] = true;
          state.myEventEnrollments[post.id] = false;
          state.myEnrollmentDetails[post.id] = null;
          notify();
        }
      )
    );

    if (canViewAllEnrollments && post.authorUid === uid) {
      const colRef = collection(db, "posts", post.id, "enrollments");
      enrollmentUnsubs.push(
        onSnapshot(
          colRef,
          (snap) => {
            if (!state.isAdmin || state.currentUserUid !== uid) return;
            delete state.applicationErrors[post.id];
            const attendees: EventEnrollmentRecord[] = snap.docs
              .map((d) => mapEnrollmentDoc(d.id, post.id, d.data() as Record<string, unknown>))
              .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

            state.eventEnrollmentsByPost = {
              ...state.eventEnrollmentsByPost,
              [post.id]: attendees
            };
            notify();
          },
          () => {
            if (!state.isAdmin || state.currentUserUid !== uid) return;
            state.applicationErrors[post.id] = true;
            notify();
          }
        )
      );
    }
  });
}

/**
 * Purpose: Starts the six core public Cloud Firestore `onSnapshot` listeners once per page load.
 * When/Where Called: Called by `src/client/auth.ts` immediately when the DOM boots.
 * Interactions: Queries `sports`, `students`, `matches`, `posts`, `performanceHistory`, and `leaderboard`
 * (filtered by `visibility == "public"` so `firestore.rules` list checks pass for both guests and signed-in users).
 * Notes on Real-Time Listeners: `onSnapshot` pushes an initial result set and then automatically pushes
 * deltas whenever any client creates, updates, or deletes a document in Firestore—no manual page refresh needed.
 */
export function startRealtimeSubscriptions(): void {
  if (initializedCore) return;
  initializedCore = true;

  // Clock transitions do not emit Firestore snapshots. Refresh only on a boundary.
  let lastStatus = "";
  const fingerprint = () => state.posts.map(p =>
    p.id + computeEffectiveEventStatus(p) + applicationsClosed(p)).join("|");
  subscribeLiveState(() => { lastStatus = fingerprint(); });
  const refreshSchedule = () => {
    if (fingerprint() !== lastStatus) notify();
  };
  window.setInterval(refreshSchedule, 1000);
  document.addEventListener("visibilitychange", refreshSchedule);
  window.addEventListener("pageshow", refreshSchedule);

  const sportsQuery = query(collection(db, "sports"), where("visibility", "==", "public"));
  const matchesQuery = query(collection(db, "matches"), where("visibility", "==", "public"));
  const postsQuery = query(collection(db, "posts"), where("visibility", "==", "public"));

  coreUnsubs.push(
    onSnapshot(
      sportsQuery,
      (snap) => {
        state.sports = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<SportRecord, "id">) }))
          .sort((a, b) => a.name.localeCompare(b.name));
        state.hasLoadedSports = true;
        notify();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "sports");
      }
    )
  );

  coreUnsubs.push(
    onSnapshot(
      matchesQuery,
      (snap) => {
        state.matches = snap.docs.map((d) => {
          const raw = d.data() as Partial<MatchRecord>;
          return {
            id: d.id,
            sportId: raw.sportId || "",
            title: raw.title || "",
            homeTeam: raw.homeTeam || "",
            awayTeam: raw.awayTeam || "",
            date: raw.date || "",
            time: raw.time || "",
            venue: raw.venue || "",
            round: raw.round || "",
            status: raw.status || "Scheduled",
            homeScore: typeof raw.homeScore === "number" ? raw.homeScore : null,
            awayScore: typeof raw.awayScore === "number" ? raw.awayScore : null,
            mvp: raw.mvp || "",
            notes: raw.notes || "",
            visibility: "public" as const
          };
        });
        state.hasLoadedMatches = true;
        notify();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "matches");
      }
    )
  );

  coreUnsubs.push(
    onSnapshot(
      postsQuery,
      (snap) => {
        state.posts = snap.docs
          .map((d) => {
            const raw = d.data() as Record<string, unknown>;
            const eventStatusRaw = String(raw.eventStatus || "");
            const eventStatus: EventStatus | undefined =
              eventStatusRaw === "Upcoming" || eventStatusRaw === "Ongoing" || eventStatusRaw === "Finished"
                ? eventStatusRaw
                : undefined;
            const partRaw = String(raw.participationType || "");
            const participationType: ParticipationType = partRaw === "team" ? "team" : "individual";
            return {
              id: d.id,
              title: String(raw.title || ""),
              category: (raw.category as AdminPostCategory) || "Sports Event",
              priority: (raw.priority as AdminPostRecord["priority"]) || "Normal",
              sportId: String(raw.sportId || "all"),
              sportName: String(raw.sportName || ""),
              body: String(raw.body || ""),
              eventDate: String(raw.eventDate || ""),
              eventTime: String(raw.eventTime || ""),
              endTime: String(raw.endTime || ""),
              eventStatus,
              participationType,
              place: String(raw.place || ""),
              duration: String(raw.duration || ""),
              prize: String(raw.prize || ""),
              criteria: String(raw.criteria || ""),
              registrationDeadline: String(raw.registrationDeadline || ""),
              teamSize: String(raw.teamSize || ""),
              contactInfo: String(raw.contactInfo || ""),
              otherDetails: String(raw.otherDetails || ""),
              resultsFinalized: Boolean(raw.resultsFinalized),
              resultSummary: String(raw.resultSummary || ""),
              bonusPlayerUids: Array.isArray(raw.bonusPlayerUids)
                ? raw.bonusPlayerUids.map((u) => String(u)).filter(Boolean)
                : [],
              authorUid: String(raw.authorUid || ""),
              authorName: String(raw.authorName || "Admin"),
              pinned: Boolean(raw.pinned),
              visibility: "public" as const,
              createdAtMs: timestampToMs(raw.createdAt)
            };
          })
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            return (b.createdAtMs || 0) - (a.createdAtMs || 0);
          });
        state.hasLoadedPosts = true;
        syncPostTeamListeners();
        syncEventEnrollmentListeners();
        notify();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "posts");
      }
    )
  );


}


const privateUnsubs: Unsubscribe[] = [];
function subscribePrivateRecords(uid: string, admin: boolean) {
  const scoped = (name: string, owner: string) => admin
    ? collection(db, name)
    : query(collection(db, name), where(owner, "==", uid));
  const studentsQuery = scoped("students","ownerUid");
  const perfQuery = scoped("performanceHistory","studentUid");
  const leaderboardQuery = scoped("leaderboard","uid");
  privateUnsubs.push(
    onSnapshot(
      studentsQuery,
      (snap) => {
        state.students = snap.docs
          .map((d) => {
            const raw = d.data() as Partial<StudentRecord>;
            return {
              id: d.id,
              name: raw.name || "",
              studentCode: raw.studentCode || "",
              department: raw.department || "",
              year: raw.year || "Freshman",
              jersey: typeof raw.jersey === "number" ? raw.jersey : 0,
              primarySportId: raw.primarySportId || "",
              enrolledSports: Array.isArray(raw.enrolledSports) ? raw.enrolledSports : [],
              position: raw.position || "",
              matchesPlayed: typeof raw.matchesPlayed === "number" ? raw.matchesPlayed : 0,
              wins: typeof raw.wins === "number" ? raw.wins : 0,
              points: typeof raw.points === "number" ? raw.points : 0,
              rating: typeof raw.rating === "number" ? raw.rating : 80,
              personalBest: raw.personalBest || "",
              bio: raw.bio || "",
              logs: Array.isArray(raw.logs) ? (raw.logs as SplitLogRecord[]) : [],
              ownerUid: raw.ownerUid || "",
              visibility: "public" as const
            };
          })
          .sort((a, b) => b.points - a.points || b.rating - a.rating);
        state.hasLoadedStudents = true;
        notify();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "students");
      }
    )
  );

  privateUnsubs.push(
    onSnapshot(
      perfQuery,
      (snap) => {
        state.performanceHistory = snap.docs
          .map((d) => {
            const raw = d.data() as Record<string, unknown>;
            return {
              id: String(raw.id || d.id),
              studentUid: String(raw.studentUid || ""),
              studentName: String(raw.studentName || "Student"),
              postId: String(raw.postId || ""),
              eventName: String(raw.eventName || ""),
              sportName: String(raw.sportName || ""),
              eventDate: String(raw.eventDate || ""),
              participationType: (raw.participationType === "team" ? "team" : "individual") as ParticipationType,
              teamName: String(raw.teamName || ""),
              matchScore: String(raw.matchScore || ""),
              basePoints: typeof raw.basePoints === "number" ? raw.basePoints : 1,
              bonusPoints: typeof raw.bonusPoints === "number" ? raw.bonusPoints : 0,
              totalPoints: typeof raw.totalPoints === "number" ? raw.totalPoints : 1,
              isBonusPlayer: Boolean(raw.isBonusPlayer),
              visibility: "public" as const,
              createdAtMs: timestampToMs(raw.createdAt)
            };
          })
          .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
        state.hasLoadedPerformance = true;
        notify();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "performanceHistory");
      }
    )
  );

  privateUnsubs.push(
    onSnapshot(
      leaderboardQuery,
      (snap) => {
        state.leaderboard = snap.docs
          .map((d) => {
            const raw = d.data() as Record<string, unknown>;
            return {
              uid: String(raw.uid || d.id),
              studentName: String(raw.studentName || "Student"),
              college: String(raw.college || ""),
              course: String(raw.course || ""),
              sportsPlayed: Array.isArray(raw.sportsPlayed)
                ? raw.sportsPlayed.map((s) => String(s)).filter(Boolean)
                : [],
              totalPoints: typeof raw.totalPoints === "number" ? raw.totalPoints : 0,
              eventsParticipated: typeof raw.eventsParticipated === "number" ? raw.eventsParticipated : 0,
              bonusAwards: typeof raw.bonusAwards === "number" ? raw.bonusAwards : 0,
              visibility: "public" as const,
              createdAtMs: timestampToMs(raw.createdAt),
              updatedAtMs: timestampToMs(raw.updatedAt)
            };
          })
          .sort(
            (a, b) =>
              b.totalPoints - a.totalPoints ||
              b.bonusAwards - a.bonusAwards ||
              b.eventsParticipated - a.eventsParticipated
          );
        state.hasLoadedLeaderboard = true;
        notify();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "leaderboard");
      }
    )
  );
}

/**
 * Purpose: Tears down all private, user-specific Firestore listeners (`studentContacts`, `practiceLogs`, `users/{uid}`, and `enrollments`).
 * When/Where Called: Called before switching users, signing out, or updating auth context.
 */
function detachUserScopedListeners(): void {
  privateUnsubs.splice(0).forEach(stop => stop());
  state.students = [];
  state.performanceHistory = [];
  state.leaderboard = [];
  state.hasLoadedStudents = false;
  state.hasLoadedLeaderboard = false;
  if (contactsUnsub) {
    try {
      contactsUnsub();
    } catch {
      // Ignore cleanup errors
    }
    contactsUnsub = null;
  }
  if (practiceLogsUnsub) {
    try {
      practiceLogsUnsub();
    } catch {
      // Ignore cleanup errors
    }
    practiceLogsUnsub = null;
  }
  if (userProfileUnsub) {
    try {
      userProfileUnsub();
    } catch {
      // Ignore cleanup errors
    }
    userProfileUnsub = null;
  }
  clearEnrollmentSubscriptions();
}

/**
 * Purpose: Immediately unsubscribes private listeners and wipes private user/admin data from `state`.
 * When/Where Called: Called by `logout()` in `src/client/auth.ts` BEFORE signing out of Firebase Auth
 * so active listeners don't emit permission-denied errors mid-logout.
 */
export function clearUserScopedSubscriptions(): void {
  detachUserScopedListeners();
  currentAuthUser = null;
  state.isAuthenticated = false;
  state.currentUserUid = null;
  state.isAdmin = false;
  state.personalPracticeLogs = [];
  state.mySportsPlayed = [];
  state.hasLoadedPracticeLogs = false;
  state.contacts = {};
  state.myEventEnrollments = {};
  state.myEnrollmentDetails = {};
  state.applicationErrors = {};
  state.eventEnrollmentsByPost = {};
  notify();
}

/**
 * Purpose: Synchronizes private user/admin Firestore listeners with the currently authenticated Firebase user.
 * When/Where Called: Called by `onAuthStateChanged` and post-login handlers in `src/client/auth.ts`.
 * Parameters:
 *   - `user`: Current Firebase `User` object (or `null` when signed out).
 *   - `isAdmin`: Whether admin authorization (`checkAdminAuthorization`) passed for this user.
 * Step-by-step:
 *   1. Synchronously detaches any old user-scoped listeners and rejects stale user callbacks.
 *   2. Updates auth flags (`state.isAuthenticated`, `state.currentUserUid`, `state.isAdmin`).
 *   3. If email-verified, subscribes to `/users/{uid}/practiceLogs` and `/users/{uid}`.
 *   4. If admin, also subscribes to `/studentContacts` and schedules `pruneAllDemoDocs()`.
 *   5. Refreshes event enrollment listeners and calls `notify()` so the UI re-renders.
 */
export function syncAdminRealtimeContext(user: User | null, isAdmin: boolean): void {
  // Always tear down prior user-scoped listeners synchronously before switching context
  detachUserScopedListeners();

  // Never attach listeners for a stale user object superseded by a newer auth transition
  if (user && auth.currentUser && auth.currentUser.uid !== user.uid) {
    return;
  }
  const activeUser = user && auth.currentUser?.uid === user.uid ? user : null;
  const activeIsAdmin = Boolean(activeUser && activeUser.emailVerified && isAdmin);

  currentAuthUser = activeUser;
  state.isAuthenticated = Boolean(activeUser && activeUser.emailVerified);
  state.currentUserUid = activeUser?.uid || null;
  state.isAdmin = activeIsAdmin;

  if (activeUser && activeUser.emailVerified) {
    const uid = activeUser.uid;
    subscribePrivateRecords(uid, activeIsAdmin);
    const logsQuery = query(
      collection(db, "users", uid, "practiceLogs"),
      where("uid", "==", uid)
    );
    practiceLogsUnsub = onSnapshot(
      logsQuery,
      (snap) => {
        if (auth.currentUser?.uid !== uid) return;
        state.personalPracticeLogs = snap.docs
          .map((d) => {
            const raw = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              uid: String(raw.uid || uid),
              sport: String(raw.sport || ""),
              metric: String(raw.metric || ""),
              value: String(raw.value || ""),
              date: String(raw.date || ""),
              note: String(raw.note || ""),
              createdAtMs: timestampToMs(raw.createdAt),
              updatedAtMs: timestampToMs(raw.updatedAt)
            };
          })
          .sort((a, b) => {
            const dateCmp = b.date.localeCompare(a.date);
            if (dateCmp !== 0) return dateCmp;
            return (b.createdAtMs || 0) - (a.createdAtMs || 0);
          });
        state.hasLoadedPracticeLogs = true;
        notify();
      },
      (error) => {
        // Ignore permission errors caused by an in-flight sign-out or account switch
        if (!auth.currentUser || auth.currentUser.uid !== uid || !auth.currentUser.emailVerified) {
          if (practiceLogsUnsub) {
            try {
              practiceLogsUnsub();
            } catch {
              // Ignore cleanup errors
            }
            practiceLogsUnsub = null;
          }
          return;
        }
        handleFirestoreError(error, OperationType.LIST, `users/${uid}/practiceLogs`);
      }
    );

    userProfileUnsub = onSnapshot(
      doc(db, "users", uid),
      (snap) => {
        if (auth.currentUser?.uid !== uid) return;
        if (snap.exists()) {
          const raw = snap.data() as { sportsPlayed?: unknown };
          state.mySportsPlayed = Array.isArray(raw.sportsPlayed)
            ? raw.sportsPlayed.map((s) => String(s))
            : [];
        } else {
          state.mySportsPlayed = [];
          if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) {
            window.dispatchEvent(new CustomEvent("track:profile-missing", {detail: uid}));
          }
        }
        notify();
      },
      () => {
        // Non-fatal while profile initializes
      }
    );
  } else {
    state.personalPracticeLogs = [];
    state.mySportsPlayed = [];
    state.hasLoadedPracticeLogs = false;
  }

  state.contacts = {}; // Applicant details come only from authorised event rosters.
  syncEventEnrollmentListeners();
  notify();


}

// ==========================================
// ADMIN EVENTS & TEAMS CRUD (/posts & /posts/{id}/teams)
// ==========================================

const VALID_POST_CATEGORIES: readonly AdminPostCategory[] = [
  "Sports Event",
  "Tournament",
  "Tryouts & Roster",
  "Schedule Update",
  "General Notice",
  "Match Alert"
];
const VALID_POST_PRIORITIES = ["Normal", "Urgent"] as const;
const VALID_EVENT_STATUSES: readonly EventStatus[] = ["Upcoming", "Ongoing", "Finished"];

export interface TeamInputPayload {
  id?: string;
  name: string;
  maxCapacity: number;
}

export interface PostFormPayload {
  additionalSports?: Pick<PostFormPayload, "sportName" | "criteria" | "participationType" | "teams">[];
  title: string;
  category?: string;
  priority?: string;
  sportId?: string;
  sportName?: string;
  body?: string;
  eventDate?: string;
  eventTime?: string;
  endTime?: string;
  eventStatus?: string;
  participationType?: string;
  place?: string;
  duration?: string;
  prize?: string;
  criteria?: string;
  registrationDeadline?: string;
  teamSize?: string;
  contactInfo?: string;
  otherDetails?: string;
  pinned?: boolean;
  teams?: TeamInputPayload[];
}

/**
 * Purpose: Cleans and computes optional metadata fields from the Admin Event modal before writing to Firestore.
 * Parameters: `payload` — raw form values from `#admin-post-form`.
 * Returns: Normalized object matching `isValidPost()` field limits in `firestore.rules`.
 */
function sanitizeOptionalEventFields(payload: PostFormPayload) {
  const eventTime = sanitizeText(payload.eventTime, 40);
  const endTime = sanitizeText(payload.endTime, 40);
  const computedDuration = computeDurationLabel(eventTime, endTime, payload.duration);
  const participationType: ParticipationType =
    payload.participationType === "team" ? "team" : "individual";

  const sportNameRaw = sanitizeText(payload.sportName, 100);
  const sportObj =
    payload.sportId && payload.sportId !== "all"
      ? state.sports.find((s) => s.id === payload.sportId)
      : undefined;
  const sportName = sportNameRaw || sportObj?.name || "";

  const eventDate = sanitizeText(payload.eventDate, 40);
  const explicitStatus = VALID_EVENT_STATUSES.includes(payload.eventStatus as EventStatus)
    ? (payload.eventStatus as EventStatus)
    : undefined;
  const resolvedStatus =
    explicitStatus ||
    computeEffectiveEventStatus({
      eventDate,
      eventTime,
      endTime
    });

  return {
    sportName,
    body: sanitizeText(payload.body, 2000),
    eventDate,
    eventTime,
    endTime,
    eventStatus: resolvedStatus,
    participationType,
    place: sanitizeText(payload.place, 160),
    duration: sanitizeText(computedDuration, 80),
    prize: sanitizeText(payload.prize, 160),
    criteria: sanitizeText(payload.criteria, 600),
    registrationDeadline: sanitizeText(payload.registrationDeadline, 40),
    teamSize: sanitizeText(payload.teamSize, 80),
    contactInfo: sanitizeText(payload.contactInfo, 160),
    otherDetails: sanitizeText(payload.otherDetails, 600)
  };
}

/**
 * Purpose: Validates and clamps Team Builder rows (max 32 teams, capacity clamped between 1 and 200).
 * Parameters: `rawTeams` — array of team definitions from `public/js/app.js`.
 * Returns: Array of clean team objects with non-empty names.
 */
function normalizeTeamInputs(rawTeams?: TeamInputPayload[]): Array<{ id?: string; name: string; maxCapacity: number }> {
  if (!Array.isArray(rawTeams)) return [];
  return rawTeams
    .map((t) => ({
      id: t.id ? sanitizeOptionalId(t.id, 64) : undefined,
      name: sanitizeText(t.name, 100),
      maxCapacity: Math.max(1, Math.min(200, Math.trunc(Number(t.maxCapacity) || 1)))
    }))
    .filter((t) => t.name.length >= 1)
    .slice(0, 32);
}

/**
 * Purpose: Creates a new campus event post (and any configured teams) atomically in Cloud Firestore.
 * When/Where Called: Called by `#admin-post-form` submit handler in `public/js/app.js` when creating a new event.
 * Parameters: `payload` (`PostFormPayload`) — title, category, schedule, criteria, participationType, and optional `teams`.
 * Returns: Promise resolving to the created `AdminPostRecord`.
 * Interactions & Async Flow:
 *   - Verifies an email-verified admin is signed in.
 *   - Uses `writeBatch(db)` so the parent `/posts/{id}` doc and all `/posts/{id}/teams/{teamId}` subdocs
 *     either succeed together or fail together (important because `firestore.rules` uses `existsAfter()`).
 */
export async function createPost(payload: PostFormPayload): Promise<AdminPostRecord> {
  const sports = [payload, ...(payload.additionalSports || [])];
  const names = sports.map(s => sanitizeText(s.sportName, 100).toLowerCase());
  if (new Set(names).size !== names.length) throw new Error("Each sport needs a different name.");
  if (payload.registrationDeadline && payload.eventDate && payload.registrationDeadline > payload.eventDate)
    throw new Error("The application deadline must be on or before the event date.");

  const batch = writeBatch(db);
  const group = generateShortId("event");
  const records = sports.map((sport, index) =>
    stagePost(batch, { ...payload, ...sport }, group + "_sport" + index));
  await batch.commit();
  return records[0];
}

// One enrollment path per sport lets students apply once to each sport in a shared event.
function stagePost(batch: ReturnType<typeof writeBatch>, payload: PostFormPayload, id: string) {
  const user = auth.currentUser;
  if (!user?.emailVerified || !state.isAdmin) throw new Error("Only signed-in admins can publish.");
  if (!payload.sportName?.trim() || !payload.criteria?.trim())
    throw new Error("Enter a sport name and eligibility for every sport.");
  const title = sanitizeText(payload.title, 140);
  if (!title) throw new Error("Please enter an event name.");

  const category = (VALID_POST_CATEGORIES.includes(payload.category as AdminPostCategory)
    ? payload.category
    : "Sports Event") as AdminPostCategory;
  const priority = (VALID_POST_PRIORITIES.includes(payload.priority as AdminPostRecord["priority"])
    ? payload.priority
    : "Normal") as AdminPostRecord["priority"];
  const sportId = sanitizeShortId(payload.sportId || "all");
  const authorName = sanitizeText(user.displayName || user.email?.split("@")[0], 100, "Admin");
  const optionalFields = sanitizeOptionalEventFields(payload);

  const cleanTeams =
    optionalFields.participationType === "team" ? normalizeTeamInputs(payload.teams) : [];
  if (optionalFields.participationType === "team" && cleanTeams.length === 0) {
    throw new Error("Please create at least one team with a team name and member capacity.");
  }

  if (optionalFields.participationType === "team" && !optionalFields.teamSize) {
    optionalFields.teamSize = `${cleanTeams.length} ${cleanTeams.length === 1 ? "team" : "teams"}`;
  }

  const docData = {
    id,
    title,
    category,
    priority,
    sportId,
    ...optionalFields,
    resultsFinalized: false,
    resultSummary: "",
    bonusPlayerUids: [] as string[],
    authorUid: user.uid,
    authorName,
    pinned: Boolean(payload.pinned),
    visibility: "public" as const,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  if (new Set(cleanTeams.map(t => t.name.toLowerCase())).size !== cleanTeams.length)
    throw new Error("Team names must be unique within each sport.");
  batch.set(doc(db, "posts", id), docData);

  cleanTeams.forEach((team) => {
    const teamId = generateShortId("tm");
    batch.set(doc(db, "posts", id, "teams", teamId), {
      id: teamId,
      postId: id,
      name: team.name,
      maxCapacity: team.maxCapacity,
      enrolledCount: 0,
      visibility: "public",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });

  return {
    ...docData,
    createdAtMs: Date.now()
  };
}

/**
 * Purpose: Updates an existing event's details and synchronizes team rosters (updating/creating/deleting empty teams).
 * When/Where Called: Called by `#admin-post-form` submit handler in `public/js/app.js` when `postId` is set.
 * Parameters: `postId` (existing event ID), `payload` (updated fields & optional `teams` array).
 * Returns: Promise<void>. Protects finalized events from being reopened and prevents shrinking capacity below `enrolledCount`.
 */
export async function updatePost(postId: string, payload: PostFormPayload, wholeEvent = false): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error("Only signed-in admins can edit events.");
  }

  const id = sanitizeShortId(postId);
  const existingPost = state.posts.find((p) => p.id === id);
  const title = sanitizeText(payload.title, 140);
  if (!title) throw new Error("Please enter an event name.");

  if (!existingPost || existingPost.authorUid !== user.uid) throw new Error("Only the organizer can edit this event.");
  if (payload.registrationDeadline && payload.eventDate && payload.registrationDeadline > payload.eventDate)
    throw new Error("The application deadline cannot be after the event.");
  if (wholeEvent) {
    const batch = writeBatch(db);
    const fields = sanitizeOptionalEventFields(payload);
    for (const sport of eventMembers(existingPost)) {
      batch.update(doc(db, "posts", sport.id), {
        title, body: fields.body, place: fields.place, eventDate: fields.eventDate,
        eventTime: fields.eventTime, endTime: fields.endTime, duration: fields.duration,
        eventStatus: sport.resultsFinalized ? "Finished" : fields.eventStatus,
        registrationDeadline: fields.registrationDeadline, updatedAt: serverTimestamp()
      });
    }
    await batch.commit();
    return;
  }
  if (eventMembers(existingPost).some(p => p.id !== id &&
      p.sportName?.toLowerCase() === payload.sportName?.trim().toLowerCase()))
    throw new Error("This event already has a sport with that name.");
  const category = VALID_POST_CATEGORIES.includes(payload.category as AdminPostCategory)
    ? payload.category
    : existingPost?.category || "Sports Event";
  const priority = VALID_POST_PRIORITIES.includes(payload.priority as AdminPostRecord["priority"])
    ? payload.priority
    : existingPost?.priority || "Normal";
  const sportId = sanitizeShortId(payload.sportId || existingPost?.sportId || "all");
  const optionalFields = sanitizeOptionalEventFields({...existingPost, ...payload});
  if (optionalFields.participationType !== existingPost.participationType) {
    const entries = await getDocs(collection(db, "posts", id, "enrollments"));
    if (!entries.empty) throw new Error("Remove current applications before changing the participation type.");
  }

  if (existingPost?.resultsFinalized) {
    optionalFields.eventStatus = "Finished";
  }

  const cleanTeams =
    optionalFields.participationType === "team" ? normalizeTeamInputs(payload.teams) : [];
  if (optionalFields.participationType === "team" && payload.teams !== undefined && cleanTeams.length === 0) {
    throw new Error("Team-based events must have at least one team.");
  }

  const batch = writeBatch(db);
  batch.update(doc(db, "posts", id), {
    title,
    category,
    priority,
    sportId,
    ...optionalFields,
    pinned: payload.pinned ?? existingPost.pinned,
    updatedAt: serverTimestamp()
  });

  if (optionalFields.participationType === "individual" && existingPost.participationType === "team") {
    for (const team of state.teamsByPost[id] || []) batch.delete(doc(db, "posts", id, "teams", team.id));
  }
  if (optionalFields.participationType === "team" && payload.teams !== undefined) {
    const existingTeams = state.teamsByPost[id] || [];
    const existingById = new Map(existingTeams.map((t) => [t.id, t]));
    const keptIds = new Set<string>();

    cleanTeams.forEach((team) => {
      if (team.id && existingById.has(team.id)) {
        const cur = existingById.get(team.id)!;
        const safeCap = Math.max(cur.enrolledCount, team.maxCapacity);
        keptIds.add(team.id);
        batch.update(doc(db, "posts", id, "teams", team.id), {
          name: team.name,
          maxCapacity: safeCap,
          updatedAt: serverTimestamp()
        });
      } else {
        const teamId = generateShortId("tm");
        batch.set(doc(db, "posts", id, "teams", teamId), {
          id: teamId,
          postId: id,
          name: team.name,
          maxCapacity: team.maxCapacity,
          enrolledCount: 0,
          visibility: "public",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      }
    });

    existingTeams.forEach((t) => {
      if (!keptIds.has(t.id) && t.enrolledCount === 0) {
        batch.delete(doc(db, "posts", id, "teams", t.id));
      }
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `posts/${id}`);
  }
}

/**
 * Purpose: Changes an event's status (`"Upcoming"`, `"Ongoing"`, or `"Finished"`) unless results are already finalized.
 * When/Where Called: Called from `/admin/events/:id` status dropdown in `public/js/app.js`.
 */
export async function updateEventStatus(postId: string, nextStatus: EventStatus): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !state.isAdmin) {
    throw new Error("Only signed-in admins can update event status.");
  }
  const id = sanitizeShortId(postId);
  const existingPost = state.posts.find((p) => p.id === id);
  if (existingPost?.resultsFinalized) {
    throw new Error("Event results are already finalized and status is locked to Finished.");
  }
  if (!VALID_EVENT_STATUSES.includes(nextStatus)) {
    throw new Error("Invalid event status.");
  }

  try {
    await updateDoc(doc(db, "posts", id), {
      eventStatus: nextStatus,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `posts/${id}`);
  }
}

/**
 * Purpose: Pins or unpins an event post so important announcements stay at the top of feeds.
 * When/Where Called: Triggered by `[data-toggle-pin]` buttons in admin views (`public/js/app.js`).
 */
export async function togglePostPin(postId: string, pinned: boolean): Promise<void> {
  const id = sanitizeShortId(postId);
  try {
    await updateDoc(doc(db, "posts", id), {
      pinned: Boolean(pinned),
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `posts/${id}`);
  }
}

/**
 * Purpose: Deletes an event post along with its known enrollments and teams in a single `writeBatch`.
 * When/Where Called: Triggered by confirmed `[data-delete-post]` action in `public/js/app.js`.
 */
function eventMembers(post: AdminPostRecord) {
  const group = post.id.replace(/_sport[0-9]+$/, "");
  return state.posts.filter(p => p.authorUid === post.authorUid && p.id.replace(/_sport[0-9]+$/, "") === group);
}

async function stageDeletion(batch: ReturnType<typeof writeBatch>, id: string) {
    const [applications, teams] = await Promise.all([
      getDocs(collection(db, "posts", id, "enrollments")),
      getDocs(query(collection(db, "posts", id, "teams"), where("visibility", "==", "public")))
    ]);
    for (const item of [...applications.docs, ...teams.docs]) batch.delete(item.ref);
    if (id.startsWith("mat-")) batch.delete(doc(db, "matches", id));
    batch.delete(doc(db, "posts", id));
}

export async function deletePost(postId: string, wholeEvent = false): Promise<void> {
  const post = state.posts.find(p => p.id === sanitizeShortId(postId));
  if (!post || post.authorUid !== auth.currentUser?.uid) throw new Error("Only the organizer can delete this event.");
  const batch = writeBatch(db);
  for (const {id} of wholeEvent ? eventMembers(post) : [post]) {
    await stageDeletion(batch, id);
  }
  await batch.commit();
}

// ==========================================
// STUDENT EVENT ENROLLMENT (TEAM & INDIVIDUAL)
// ==========================================

/**
 * Purpose: Enrolls the currently signed-in student in an event (individual or team-based) using an atomic Firestore transaction.
 * When/Where Called: Called by `app.js` when a student clicks Enroll on an individual event or submits `#team-enroll-form`.
 * Parameters:
 *   - `postId`: Target event ID.
 *   - `teamId`: Required if the event is team-based.
 * Returns: Promise<{ enrolled: boolean; postTitle: string; teamName?: string }>.
 * Step-by-step & Transaction Concept:
 *   1. Validates the caller is a verified, non-admin student and the event is not finished.
 *   2. Fetches the student's private `/users/{uid}` profile snapshot to copy athletic info (name, college, course, sportsPlayed) into the enrollment record.
 *   3. Runs `runTransaction(db, ...)`—a database lock-and-retry block ensuring that checking `enrolledCount < maxCapacity`, incrementing `enrolledCount`, and creating `/posts/{pid}/enrollments/{uid}` happen as one indivisible operation (preventing race-condition overbooking).
 */
export function applicationsClosed(post: Partial<AdminPostRecord>) {
  const limit = post.registrationDeadline
    ? new Date(post.registrationDeadline + "T23:59:59.999").getTime() : Infinity;
  const start = post.eventDate && post.eventTime
    ? new Date(post.eventDate + "T" + post.eventTime).getTime() : Infinity;
  return computeEffectiveEventStatus(post) === "Finished" || Date.now() > limit || Date.now() >= start;
}

export async function enrollInEvent(
  postId: string,
  teamId?: string
): Promise<{ enrolled: boolean; postTitle: string; teamName?: string }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error("Please sign in as a student to enroll in events.");
  }
  if (state.isAdmin) {
    throw new Error("Admin accounts cannot enroll in events. Sign in with a student account.");
  }

  const pid = sanitizeShortId(postId);
  const post = state.posts.find((p) => p.id === pid);
  const postTitle = post ? [post.title, post.sportName].filter(Boolean).join(" · ") : "this event";
  if (!post || applicationsClosed(post)) {
    throw new Error("Applications for this sport are closed.");
  }

  const isTeamEvent = post?.participationType === "team" || (state.teamsByPost[pid]?.length || 0) > 0;
  const cleanTeamId = teamId ? sanitizeShortId(teamId) : "";
  if (isTeamEvent && !cleanTeamId) {
    throw new Error("Please select a team before enrolling.");
  }

  let linkedStudentId = "";
  try {
    linkedStudentId = sanitizeOptionalId(sessionStorage.getItem("track_linked_student_id") || "", 64);
  } catch {
    linkedStudentId = "";
  }

  // Read the student's own private profile before entering the transaction
  let profileData: Record<string, unknown> = {};
  try {
    const profileSnap = await getDoc(doc(db, "users", user.uid));
    if (profileSnap.exists()) {
      profileData = profileSnap.data() as Record<string, unknown>;
    }
  } catch {
    // Proceed with verified auth info
  }

  let verifiedEmail = (user.email || "").trim().slice(0, 254);
  try {
    const tokenResult = await user.getIdTokenResult();
    if (typeof tokenResult.claims.email === "string" && tokenResult.claims.email.trim()) {
      verifiedEmail = tokenResult.claims.email.trim().slice(0, 254);
    }
  } catch {
    // Fallback to user.email
  }

  const studentName = sanitizeText(
    profileData.displayName || user.displayName || verifiedEmail.split("@")[0],
    100,
    "Student"
  );

  const basePayload: Record<string, unknown> = {
    uid: user.uid,
    postId: pid,
    studentId: linkedStudentId,
    studentName,
    email: verifiedEmail,
    college: sanitizeText(profileData.college, 120),
    course: sanitizeText(profileData.course, 100),
    duration: sanitizeText(profileData.duration, 60),
    height: sanitizeText(profileData.height, 40),
    weight: sanitizeText(profileData.weight, 40),
    bio: sanitizeText(profileData.bio, 600),
    createdAt: serverTimestamp()
  };

  const parsedAge = typeof profileData.age === "number" ? Math.trunc(profileData.age) : NaN;
  if (Number.isInteger(parsedAge) && parsedAge >= 12 && parsedAge <= 100) {
    basePayload.age = parsedAge;
  }

  if (Array.isArray(profileData.sportsPlayed)) {
    const cleanSports = profileData.sportsPlayed
      .map((s) => sanitizeText(s, 60))
      .filter((s) => s.length >= 1)
      .slice(0, 10);
    if (cleanSports.length > 0) {
      basePayload.sportsPlayed = cleanSports;
    }
  }

  const enrollRef = doc(db, "posts", pid, "enrollments", user.uid);
  let resolvedTeamName = "";

  try {
    await runTransaction(db, async (tx) => {
      const latest = await tx.get(doc(db, "posts", pid));
      if (!latest.exists() || applicationsClosed(latest.data()) ||
          (latest.data().participationType === "team") !== Boolean(cleanTeamId))
        throw new Error("Registration changed. Please reopen the event.");
      const existingEnroll = await tx.get(enrollRef);
      if (existingEnroll.exists()) {
        throw new Error("DUPLICATE_ENROLLMENT");
      }

      if (isTeamEvent && cleanTeamId) {
        const teamRef = doc(db, "posts", pid, "teams", cleanTeamId);
        const teamSnap = await tx.get(teamRef);
        if (!teamSnap.exists()) {
          throw new Error("TEAM_NOT_FOUND");
        }
        const tData = teamSnap.data() as {
          name?: string;
          enrolledCount?: number;
          maxCapacity?: number;
        };
        const currentCount = typeof tData.enrolledCount === "number" ? tData.enrolledCount : 0;
        const maxCap = typeof tData.maxCapacity === "number" ? tData.maxCapacity : 1;
        if (currentCount >= maxCap) {
          throw new Error("TEAM_FULL");
        }
        resolvedTeamName = sanitizeText(tData.name, 100, "Team");
        tx.set(enrollRef, {
          ...basePayload,
          teamId: cleanTeamId,
          teamName: resolvedTeamName
        });
        tx.update(teamRef, {
          enrolledCount: currentCount + 1,
          updatedAt: serverTimestamp()
        });
      } else {
        tx.set(enrollRef, {
          ...basePayload,
          teamId: "",
          teamName: ""
        });
      }
    });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "DUPLICATE_ENROLLMENT") {
        throw new Error("You are already enrolled in this event.");
      }
      if (error.message === "TEAM_NOT_FOUND") {
        throw new Error("The selected team is no longer available.");
      }
      if (error.message === "TEAM_FULL") {
        throw new Error("This team has reached its maximum capacity. Please choose another team.");
      }
    }
    handleFirestoreError(error, OperationType.CREATE, `posts/${pid}/enrollments/${user.uid}`);
  }

  return { enrolled: true, postTitle, teamName: resolvedTeamName };
}

/**
 * Purpose: Withdraws the signed-in student from an event, decrementing their team's `enrolledCount` atomically if applicable.
 * When/Where Called: Called via `toggleEventEnrollment()` or directly when a student clicks "Withdraw".
 * Parameters: `postId` — target event ID.
 * Returns: Promise<{ enrolled: false; postTitle: string }>. Rejects if the event is already finished.
 */
export async function withdrawFromEvent(
  postId: string
): Promise<{ enrolled: boolean; postTitle: string }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error("Please sign in as a student.");
  }

  const pid = sanitizeShortId(postId);
  const post = state.posts.find((p) => p.id === pid);
  const postTitle = post?.title || "this event";
  if (post?.resultsFinalized || (post && computeEffectiveEventStatus(post) === "Finished")) {
    throw new Error("Cannot withdraw from an event that has already finished.");
  }

  const enrollRef = doc(db, "posts", pid, "enrollments", user.uid);

  try {
    await runTransaction(db, async (tx) => {
      const enrollSnap = await tx.get(enrollRef);
      if (!enrollSnap.exists()) return;
      const eData = enrollSnap.data() as { teamId?: string };
      const tId = typeof eData.teamId === "string" ? eData.teamId.trim() : "";
      if (tId) {
        const teamRef = doc(db, "posts", pid, "teams", tId);
        const teamSnap = await tx.get(teamRef);
        if (teamSnap.exists()) {
          const curCount = typeof teamSnap.data().enrolledCount === "number" ? teamSnap.data().enrolledCount : 0;
          if (curCount > 0) {
            tx.update(teamRef, {
              enrolledCount: curCount - 1,
              updatedAt: serverTimestamp()
            });
          }
        }
      }
      tx.delete(enrollRef);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `posts/${pid}/enrollments/${user.uid}`);
  }

  return { enrolled: false, postTitle };
}

/**
 * Purpose: Toggles the current student's enrollment on an event (withdraws if enrolled, otherwise enrolls).
 * When/Where Called: Invoked by `[data-event-enroll]` click handlers in `public/js/app.js`.
 */
export async function toggleEventEnrollment(
  postId: string,
  teamId?: string
): Promise<{ enrolled: boolean; postTitle: string; teamName?: string }> {
  const pid = sanitizeShortId(postId);
  const alreadyEnrolled = Boolean(state.myEventEnrollments[pid]);
  if (alreadyEnrolled) {
    return withdrawFromEvent(pid);
  }
  return enrollInEvent(pid, teamId);
}

// ==========================================
// ADMIN PARTICIPANT REMOVAL & RESULT FINALIZATION
// ==========================================

/**
 * Purpose: Allows an administrator to remove a specific student from an event roster (and free their team slot atomically).
 * When/Where Called: Triggered by the "Remove" button in `/admin/events/:id` (`public/js/app.js`).
 * Parameters: `postId` (event ID), `participantUid` (student Firebase Auth UID).
 * Returns: Promise<void>. Blocked once results are finalized to protect audit/scoring integrity.
 */
export async function removeEventParticipant(
  postId: string,
  participantUid: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !state.isAdmin) {
    throw new Error("Only signed-in admins can remove participants.");
  }

  const pid = sanitizeShortId(postId);
  const uid = sanitizeId(participantUid);
  const post = state.posts.find((p) => p.id === pid);
  if (post?.resultsFinalized) {
    throw new Error("Cannot remove participants after event results have been finalized.");
  }

  const enrollRef = doc(db, "posts", pid, "enrollments", uid);

  try {
    await runTransaction(db, async (tx) => {
      const enrollSnap = await tx.get(enrollRef);
      if (!enrollSnap.exists()) {
        throw new Error("PARTICIPANT_NOT_FOUND");
      }
      const eData = enrollSnap.data() as { teamId?: string };
      const tId = typeof eData.teamId === "string" ? eData.teamId.trim() : "";
      if (tId) {
        const teamRef = doc(db, "posts", pid, "teams", tId);
        const teamSnap = await tx.get(teamRef);
        if (teamSnap.exists()) {
          const curCount = typeof teamSnap.data().enrolledCount === "number" ? teamSnap.data().enrolledCount : 0;
          if (curCount > 0) {
            tx.update(teamRef, {
              enrolledCount: curCount - 1,
              updatedAt: serverTimestamp()
            });
          }
        }
      }
      tx.delete(enrollRef);
    });
  } catch (error) {
    if (error instanceof Error && error.message === "PARTICIPANT_NOT_FOUND") {
      throw new Error("Participant is already removed.");
    }
    handleFirestoreError(error, OperationType.DELETE, `posts/${pid}/enrollments/${uid}`);
  }
}

/**
 * Purpose: Finalizes a completed event ONCE and awards performance points (1.0 base + optional 0.5 bonus) to every enrolled student.
 * When/Where Called: Called by `#finalize-results-form` on `/admin/events/:id` (`public/js/app.js`).
 * Parameters:
 *   - `postId`: Event ID being finalized.
 *   - `payload.bonusPlayerUids`: Array of UIDs selected for the +0.5 standout performer bonus.
 *   - `payload.resultSummary`: Optional final match score / outcome summary.
 * Returns: Promise<{ awardedCount: number; bonusCount: number }>.
 * Step-by-step:
 *   1. Confirms the admin is verified and `resultsFinalized` is not already `true` (enforced both here and in `firestore.rules`).
 *   2. Loads all participants from `/posts/{pid}/enrollments`.
 *   3. Pre-reads existing `/leaderboard/{uid}` and deterministic `/performanceHistory/ph_{pid}_{uid}` docs to prevent duplicate awards.
 *   4. Uses a `writeBatch(db)` to atomically lock the post (`resultsFinalized: true`, `eventStatus: "Finished"`), create immutable
 *      `performanceHistory` records, update or create `leaderboard` totals, and sync any linked legacy `/students` document.
 */
export async function finalizeEventResults(
  postId: string,
  payload: {
    bonusPlayerUids: string[];
    resultSummary?: string;
  }
): Promise<{ awardedCount: number; bonusCount: number }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !state.isAdmin) {
    throw new Error("Only signed-in admins can finalize event results.");
  }

  const pid = sanitizeShortId(postId);
  const postRef = doc(db, "posts", pid);
  const postSnap = await getDoc(postRef);
  if (!postSnap.exists()) {
    throw new Error("Event not found.");
  }
  const postRaw = postSnap.data() as Record<string, unknown>;
  if (postRaw.resultsFinalized === true) {
    throw new Error("Results and performance points have already been finalized for this event.");
  }

  const enrollSnap = await getDocs(collection(db, "posts", pid, "enrollments"));
  const participants = enrollSnap.docs.map((d) =>
    mapEnrollmentDoc(d.id, pid, d.data() as Record<string, unknown>)
  );

  if (participants.length === 0) {
    throw new Error("No registered participants found to award points to.");
  }

  const participantUidSet = new Set(participants.map((p) => p.uid));
  const cleanBonusUids = Array.from(
    new Set(
      (payload.bonusPlayerUids || [])
        .map((u) => sanitizeOptionalId(u, 128))
        .filter((u) => u && participantUidSet.has(u))
    )
  ).slice(0, 50);
  const bonusSet = new Set(cleanBonusUids);

  const resultSummary = sanitizeText(payload.resultSummary, 300);
  const eventName = sanitizeText(postRaw.title, 140, "Sports Event");
  const sportName = resolveEventSportName({
    sportId: String(postRaw.sportId || "all"),
    sportName: String(postRaw.sportName || "")
  });
  const eventDate = sanitizeText(postRaw.eventDate, 40);
  const participationType: ParticipationType =
    postRaw.participationType === "team" ? "team" : "individual";

  // Pre-read existing leaderboard entries and check deterministic history docs
  const existingLeaderboardByUid = new Map<string, Record<string, unknown> | null>();
  const existingHistoryIds = new Set<string>();

  await Promise.all(
    participants.map(async (p) => {
      const recordId = sanitizeId(`ph_${pid}_${p.uid}`.slice(0, 128));
      const [lbSnap, histSnap] = await Promise.all([
        getDoc(doc(db, "leaderboard", p.uid)),
        getDoc(doc(db, "performanceHistory", recordId))
      ]);
      existingLeaderboardByUid.set(p.uid, lbSnap.exists() ? (lbSnap.data() as Record<string, unknown>) : null);
      if (histSnap.exists()) {
        existingHistoryIds.add(recordId);
      }
    })
  );

  const batch = writeBatch(db);
  batch.update(postRef, {
    eventStatus: "Finished",
    resultsFinalized: true,
    resultSummary,
    bonusPlayerUids: cleanBonusUids,
    updatedAt: serverTimestamp()
  });

  let awardedCount = 0;

  participants.forEach((p) => {
    const recordId = sanitizeId(`ph_${pid}_${p.uid}`.slice(0, 128));
    if (existingHistoryIds.has(recordId)) return;

    const isBonus = bonusSet.has(p.uid);
    const basePoints = 1;
    const bonusPoints = isBonus ? 0.5 : 0;
    const totalPoints = isBonus ? 1.5 : 1;

    batch.set(doc(db, "performanceHistory", recordId), {
      id: recordId,
      studentUid: p.uid,
      studentName: sanitizeText(p.studentName, 100, "Student"),
      postId: pid,
      eventName,
      sportName: sanitizeText(sportName, 100),
      eventDate,
      participationType,
      teamName: sanitizeText(p.teamName, 100),
      matchScore: resultSummary,
      basePoints,
      bonusPoints,
      totalPoints,
      isBonusPlayer: isBonus,
      visibility: "public",
      createdAt: serverTimestamp()
    });

    const prevLb = existingLeaderboardByUid.get(p.uid);
    const mergedSports = Array.from(
      new Set([
        ...(Array.isArray(prevLb?.sportsPlayed) ? (prevLb!.sportsPlayed as string[]) : []),
        ...(Array.isArray(p.sportsPlayed) ? p.sportsPlayed : []),
        ...(sportName ? [sportName] : [])
      ])
    )
      .map((s) => sanitizeText(s, 60))
      .filter((s) => s.length >= 1)
      .slice(0, 10);

    if (prevLb) {
      const prevTotal = typeof prevLb.totalPoints === "number" ? prevLb.totalPoints : 0;
      const prevEvents = typeof prevLb.eventsParticipated === "number" ? prevLb.eventsParticipated : 0;
      const prevBonus = typeof prevLb.bonusAwards === "number" ? prevLb.bonusAwards : 0;
      const nextTotal = Math.min(100000, Math.round((prevTotal + totalPoints) * 10) / 10);

      batch.update(doc(db, "leaderboard", p.uid), {
        studentName: sanitizeText(p.studentName || String(prevLb.studentName || "Student"), 100, "Student"),
        college: sanitizeText(p.college || String(prevLb.college || ""), 120),
        course: sanitizeText(p.course || String(prevLb.course || ""), 100),
        sportsPlayed: mergedSports,
        totalPoints: nextTotal,
        eventsParticipated: Math.min(1000, prevEvents + 1),
        bonusAwards: Math.min(1000, prevBonus + (isBonus ? 1 : 0)),
        updatedAt: serverTimestamp()
      });
    } else {
      batch.set(doc(db, "leaderboard", p.uid), {
        uid: p.uid,
        studentName: sanitizeText(p.studentName, 100, "Student"),
        college: sanitizeText(p.college, 120),
        course: sanitizeText(p.course, 100),
        sportsPlayed: mergedSports,
        totalPoints,
        eventsParticipated: 1,
        bonusAwards: isBonus ? 1 : 0,
        visibility: "public",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    }

    // Also keep any matching legacy /students record synchronized
    const matchedLegacyStudent = state.students.find(
      (s) => (s.ownerUid && s.ownerUid === p.uid) || (p.studentId && s.id === p.studentId)
    );
    if (matchedLegacyStudent) {
      const nextStuPoints = Math.min(100000, Math.round((matchedLegacyStudent.points + totalPoints) * 10) / 10);
      batch.update(doc(db, "students", matchedLegacyStudent.id), {
        points: nextStuPoints,
        matchesPlayed: Math.min(500, matchedLegacyStudent.matchesPlayed + 1),
        updatedAt: serverTimestamp()
      });
    }

    awardedCount += 1;
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `posts/${pid}`);
  }

  return { awardedCount, bonusCount: cleanBonusUids.length };
}

// ==========================================
// STUDENTS CRUD + SPORTS + TRAINING LOGS
// ==========================================

const VALID_YEARS = ["Freshman", "Sophomore", "Junior", "Senior", "Graduate"] as const;

// Older deployed rules reject extra fields. Never retry a denied write.
async function creatorFields() {
  const user = auth.currentUser;
  if (!user?.emailVerified || !state.isAdmin) throw new Error("Admin access required.");
  try {
    await getDocFromServer(doc(db, "features", "ownership"));
    return {authorUid: user.uid};
  } catch (error) {
    if ((error as {code?: string}).code === "permission-denied") return {};
    throw error;
  }
}

/**
 * Purpose: Creates a new athletic roster record in `/students/{id}` and isolates its PII email in `/studentContacts/{id}`.
 * When/Where Called: Called by admin student-creation forms via `window.TrackDB.createStudent`.
 * Interactions: Writes both documents together in a `writeBatch` so public student profiles stay free of private emails.
 */
export async function createStudent(payload: {
  name: string;
  email: string;
  department: string;
  year: string;
  jersey: string | number;
  primarySportId: string;
  position?: string;
  personalBest?: string;
}): Promise<void> {
  const id = generateShortId("stu");
  const name = sanitizeText(payload.name, 100);
  const email = sanitizeText(payload.email, 254);
  const department = sanitizeText(payload.department, 80, "General Studies");
  if (!name) throw new Error("Please enter the student's full name.");
  if (!email || !email.includes("@")) throw new Error("Please enter a valid email address.");

  const year = VALID_YEARS.includes(payload.year as StudentRecord["year"])
    ? (payload.year as StudentRecord["year"])
    : "Freshman";
  const jersey = Math.max(0, Math.min(99, parseInt(String(payload.jersey ?? 15), 10) || 0));
  const primarySportId = sanitizeShortId(payload.primarySportId || state.sports[0]?.id || "general");
  const position = sanitizeText(payload.position, 100, "Player");
  const personalBest = sanitizeText(payload.personalBest, 120, "Not set yet");
  const codeNum = String(state.students.length + 1).padStart(3, "0");

  const batch = writeBatch(db);
  batch.set(doc(db, "students", id), {
      ...await creatorFields(),
    id,
    name,
    studentCode: `TRK-2026-${codeNum}`,
    department,
    year,
    jersey,
    primarySportId,
    enrolledSports: primarySportId !== "general" ? [primarySportId] : [],
    position,
    matchesPlayed: 0,
    wins: 0,
    points: 0,
    rating: 80.0,
    personalBest,
    bio: `${year} student in ${department}.`,
    logs: [],
    ownerUid: "",
    visibility: "public",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  batch.set(doc(db, "studentContacts", id), {
    studentId: id,
    email,
    ownerUid: "",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `students/${id}`);
  }
}

/**
 * Purpose: Updates an existing `/students/{studentId}` profile and, if caller is an admin, updates `/studentContacts/{studentId}`.
 * Parameters: `studentId` (target doc ID), `payload` (partial athletic & contact fields).
 */
export async function updateStudent(
  studentId: string,
  payload: {
    name?: string;
    email?: string;
    department?: string;
    year?: string;
    jersey?: string | number;
    primarySportId?: string;
    position?: string;
    personalBest?: string;
    bio?: string;
  }
): Promise<void> {
  const id = sanitizeShortId(studentId);
  const current = state.students.find((s) => s.id === id);
  if (!current) throw new Error("Student not found.");

  const name = sanitizeText(payload.name ?? current.name, 100, current.name);
  const department = sanitizeText(payload.department ?? current.department, 80, current.department);
  const year = VALID_YEARS.includes((payload.year || current.year) as StudentRecord["year"])
    ? ((payload.year || current.year) as StudentRecord["year"])
    : current.year;
  const jersey = Math.max(0, Math.min(99, parseInt(String(payload.jersey ?? current.jersey), 10) || 0));
  const primarySportId = sanitizeShortId(payload.primarySportId || current.primarySportId || "general");
  const enrolledSports =
    primarySportId === "general" || current.enrolledSports.includes(primarySportId)
      ? current.enrolledSports
      : [...current.enrolledSports, primarySportId].slice(0, 10);
  const position = sanitizeText(payload.position ?? current.position, 100);
  const personalBest = sanitizeText(payload.personalBest ?? current.personalBest, 120);
  const bio = sanitizeText(payload.bio ?? current.bio, 600);

  try {
    await updateDoc(doc(db, "students", id), {
      name,
      department,
      year,
      jersey,
      primarySportId,
      enrolledSports,
      position,
      personalBest,
      bio,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `students/${id}`);
  }

  if (state.isAdmin && payload.email && payload.email.includes("@")) {
    const cleanEmail = sanitizeText(payload.email, 254);
    try {
      await updateDoc(doc(db, "studentContacts", id), {
        email: cleanEmail,
        updatedAt: serverTimestamp()
      });
    } catch {
      try {
        await setDoc(doc(db, "studentContacts", id), {
          studentId: id,
          email: cleanEmail,
          ownerUid: sanitizeOptionalId(current.ownerUid, 128),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `studentContacts/${id}`);
      }
    }
  }
}

/**
 * Purpose: Deletes a `/students/{studentId}` record and its paired `/studentContacts/{studentId}` email record atomically.
 */
export async function deleteStudent(studentId: string): Promise<void> {
  const id = sanitizeShortId(studentId);
  const batch = writeBatch(db);
  batch.delete(doc(db, "students", id));
  batch.delete(doc(db, "studentContacts", id));
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `students/${id}`);
  }
}

/**
 * Purpose: Adds or removes a `sportId` from a student's `enrolledSports` roster array while enforcing `sport.maxRoster` and max 10 sports.
 * When/Where Called: Triggered by `[data-enroll-sport]` buttons on `/sports` or `/student` (`public/js/app.js`).
 */
export async function toggleEnrollment(
  studentId: string,
  sportId: string
): Promise<{ enrolled: boolean; sportName: string }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error("Please sign in as a student to join a sport.");
  }

  const sid = sanitizeShortId(studentId);
  const spId = sanitizeShortId(sportId);
  const student = state.students.find((s) => s.id === sid);
  const sport = state.sports.find((sp) => sp.id === spId);
  if (!student || !sport) throw new Error("Student or sport not found.");

  const alreadyEnrolled = student.enrolledSports.includes(spId);
  let nextEnrolled: string[];

  if (alreadyEnrolled) {
    nextEnrolled = student.enrolledSports.filter((x) => x !== spId);
  } else {
    const currentRosterCount = state.students.filter((s) => s.enrolledSports.includes(spId)).length;
    if (currentRosterCount >= sport.maxRoster) {
      throw new Error(`${sport.name} is full right now.`);
    }
    if (student.enrolledSports.length >= 10) {
      throw new Error("You can join up to 10 sports.");
    }
    nextEnrolled = [...student.enrolledSports, spId];
  }

  try {
    await updateDoc(doc(db, "students", sid), {
      enrolledSports: nextEnrolled,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `students/${sid}`);
  }

  return { enrolled: !alreadyEnrolled, sportName: sport.name };
}

/**
 * Purpose: Prepends a training split entry to a `/students/{studentId}` record and awards +8 points / +0.3 rating.
 * When/Where Called: Available on `window.TrackDB.addPerformanceLog` for legacy roster-linked student split logging.
 */
export async function addPerformanceLog(
  studentId: string,
  payload: { metric: string; value: string; date?: string; note?: string }
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error("Please sign in to add a training log.");
  }

  const sid = sanitizeShortId(studentId);
  const student = state.students.find((s) => s.id === sid);
  if (!student) throw new Error("Student profile not found.");

  const metric = sanitizeText(payload.metric, 80, "Practice");
  const value = sanitizeText(payload.value, 60);
  if (!value) throw new Error("Please enter a result or score.");

  const date = sanitizeText(payload.date, 20, new Date().toISOString().slice(0, 10));
  const note = sanitizeText(payload.note, 200);

  const entry: SplitLogRecord = {
    id: generateShortId("log"),
    date,
    metric,
    value,
    note
  };

  const nextLogs = [entry, ...student.logs].slice(0, 50);
  const nextPoints = Math.min(100000, student.points + 8);
  const nextRating = Math.min(99.9, Number((student.rating + 0.3).toFixed(1)));

  try {
    await updateDoc(doc(db, "students", sid), {
      logs: nextLogs,
      points: nextPoints,
      rating: nextRating,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `students/${sid}`);
  }
}

// ==========================================
// PERSONAL STUDENT PRACTICE LOGS (/users/{uid}/practiceLogs)
// ==========================================

/**
 * Purpose: Creates or updates a private practice log entry in `/users/{uid}/practiceLogs/{logId}`.
 * When/Where Called: Submitted from `#practice-log-form` on `/student` (`public/js/app.js`).
 * Parameters: `payload` (`id?` when editing, `sport?`, `metric`, `value`, `date?`, `note?`).
 * Returns: Promise<{ updated: boolean }> indicating whether an existing log was edited or a new one created.
 * Note: Ensures parent `/users/{uid}` exists first because `firestore.rules` requires `exists(/users/{uid})` before creating subcollection logs.
 */
export async function savePersonalPracticeLog(payload: {
  id?: string;
  sport?: string;
  metric: string;
  value: string;
  date?: string;
  note?: string;
}): Promise<{ updated: boolean }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error("Please sign in to save your practice log.");
  }

  const uid = user.uid;
  const metric = sanitizeText(payload.metric, 80);
  const value = sanitizeText(payload.value, 60);
  if (!metric) throw new Error("Please enter the activity or drill.");
  if (!value) throw new Error("Please enter your score, time, or result.");

  const sport = sanitizeText(payload.sport, 60);
  const date = sanitizeText(payload.date, 20, new Date().toISOString().slice(0, 10));
  const note = sanitizeText(payload.note, 240);

  const userRef = doc(db, "users", uid);
  const userSnap = await getDoc(userRef);
  if (!userSnap.exists()) {
    const email = (user.email || "").trim().slice(0, 254);
    const displayName = sanitizeText(user.displayName || email.split("@")[0], 100, "Student");
    try {
      await setDoc(userRef, {
        uid,
        displayName,
        email,
        photoURL: sanitizeText(user.photoURL, 500),
        role: "student",
        linkedStudentId: "",
        profileCompleted: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `users/${uid}`);
    }
  }

  const existingId = payload.id ? sanitizeOptionalId(payload.id, 64) : "";
  if (existingId) {
    const logPath = `users/${uid}/practiceLogs/${existingId}`;
    try {
      await updateDoc(doc(db, "users", uid, "practiceLogs", existingId), {
        sport,
        metric,
        value,
        date,
        note,
        updatedAt: serverTimestamp()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, logPath);
    }
    return { updated: true };
  }

  const logId = generateShortId("plog");
  const logPath = `users/${uid}/practiceLogs/${logId}`;
  try {
    await setDoc(doc(db, "users", uid, "practiceLogs", logId), {
      id: logId,
      uid,
      sport,
      metric,
      value,
      date,
      note,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, logPath);
  }
  return { updated: false };
}

/**
 * Purpose: Deletes one of the signed-in student's private practice logs from `/users/{uid}/practiceLogs/{logId}`.
 * When/Where Called: Triggered by confirmed `[data-delete-practice-log]` click in `public/js/app.js`.
 */
export async function deletePersonalPracticeLog(logId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error("Please sign in to delete a practice log.");
  }

  const uid = user.uid;
  const id = sanitizeShortId(logId);
  const logPath = `users/${uid}/practiceLogs/${id}`;
  try {
    await deleteDoc(doc(db, "users", uid, "practiceLogs", id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, logPath);
  }
}

// ==========================================
// MATCHES & SCORES CRUD (/matches)
// ==========================================

/**
 * Purpose: Schedules a new match fixture in `/matches/{id}` (auto-creating a matching `/sports/{id}` doc if the admin typed a new sport name).
 * When/Where Called: Submitted from `#admin-match-form` modal (`public/js/app.js`).
 * Notes: Uses `writeBatch(db)` when creating a new sport alongside the match because `firestore.rules` checks `existsAfter()` on `/sports/{sportId}`.
 */
export async function scheduleMatch(payload: {
  sportId?: string;
  sportName?: string;
  homeTeam: string;
  awayTeam: string;
  date: string;
  time: string;
  venue: string;
  round?: string;
  criteria: string;
  participationType: ParticipationType;
  capacity?: string;
  endTime?: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !state.isAdmin) {
    throw new Error(!user ? "Your Firebase session expired. Sign in again to publish." :
      !user.emailVerified ? "Verify your email before posting." : "Admin access has not been verified. Reopen the admin dashboard to retry.");
  }

  const id = generateShortId("mat");
  const homeTeam = sanitizeText(payload.homeTeam, 100);
  const awayTeam = sanitizeText(payload.awayTeam, 100);
  const date = sanitizeText(payload.date, 20);
  const time = sanitizeText(payload.time, 20);
  const venue = sanitizeText(payload.venue, 120);
  if (payload.endTime && payload.endTime <= time) throw new Error("End time must be after start time.");
  const round = sanitizeText(payload.round, 80, "Match");
  const sportNameInput = sanitizeText(payload.sportName, 100);

  if (!homeTeam || !awayTeam) throw new Error("Please enter both Home Team and Away Team.");
  if (!date || !time || !venue) throw new Error("Please enter the match date, start time, and venue.");

  let resolvedSportId = "";
  let needsNewSport = false;

  if (payload.sportId && state.sports.some((s) => s.id === payload.sportId)) {
    resolvedSportId = sanitizeShortId(payload.sportId);
  } else if (sportNameInput) {
    const existingSport = state.sports.find(
      (s) => s.name.trim().toLowerCase() === sportNameInput.toLowerCase()
    );
    if (existingSport) {
      resolvedSportId = existingSport.id;
    } else {
      resolvedSportId = generateShortId("spt");
      needsNewSport = true;
    }
  } else if (state.sports.length > 0) {
    resolvedSportId = state.sports[0].id;
  } else {
    throw new Error("Please enter a sport name for this match.");
  }

  const batch = writeBatch(db);
  const creator = await creatorFields();
  if (needsNewSport) {
    batch.set(doc(db, "sports", resolvedSportId), {
      ...creator,
      id: resolvedSportId,
      name: sportNameInput,
      category: "Field & Pitch",
      coach: sanitizeText(user.displayName || "Athletics Coach", 100, "Coach"),
      venue,
      season: "Active Season",
      schedule: "Scheduled Matches",
      maxRoster: 25,
      status: "Active",
      wins: 0,
      losses: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      image: "",
      summary: `${sportNameInput} campus sports program.`,
      visibility: "public",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }

  const capacity = Number(payload.capacity || 1);
  stagePost(batch, {
    title: (homeTeam + " vs. " + awayTeam).slice(0, 140),
    category: "Match Alert", sportId: resolvedSportId,
    sportName: state.sports.find(s => s.id === resolvedSportId)?.name || sportNameInput,
    eventDate: date, eventTime: time, endTime: payload.endTime, place: venue, body: round,
    criteria: payload.criteria, participationType: payload.participationType,
    teams: [homeTeam, awayTeam].map(name => ({ name, maxCapacity: capacity }))
  }, id);

  batch.set(doc(db, "matches", id), {
    ...creator,
    id,
    sportId: resolvedSportId,
    title: `${homeTeam} vs. ${awayTeam}`.slice(0, 160),
    homeTeam,
    awayTeam,
    date,
    time,
    venue,
    round,
    status: "Scheduled",
    homeScore: null,
    awayScore: null,
    mvp: "",
    notes: "",
    visibility: "public",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `matches/${id}`);
  }
}

/**
 * Purpose: Marks a match `"Completed"`, records final scores & MVP, and updates season stats on the parent sport and enrolled students in a `writeBatch`.
 * When/Where Called: Submitted from `#admin-result-form` modal on `/admin` or `/admin/sports-matches`.
 */
export async function recordMatchResult(payload: {
  matchId: string;
  homeScore: string | number;
  awayScore: string | number;
  mvp: string;
  notes?: string;
}): Promise<void> {
  const id = sanitizeShortId(payload.matchId);
  const match = state.matches.find((m) => m.id === id);
  if (!match) throw new Error("Match not found.");

  const homeScore = Math.max(0, Math.min(10000, parseInt(String(payload.homeScore), 10) || 0));
  const awayScore = Math.max(0, Math.min(10000, parseInt(String(payload.awayScore), 10) || 0));
  const mvp = sanitizeText(payload.mvp, 120, "Team");
  const notes = sanitizeText(payload.notes, 600, match.notes || "");
  const homeWon = homeScore >= awayScore;

  const batch = writeBatch(db);
  if (state.posts.some(p => p.id === id)) {
    batch.update(doc(db, "posts", id), {eventStatus: "Finished", updatedAt: serverTimestamp()});
  }
  batch.update(doc(db, "matches", id), {
    status: "Completed",
    homeScore,
    awayScore,
    mvp,
    notes,
    updatedAt: serverTimestamp()
  });

  const sport = state.sports.find((s) => s.id === match.sportId);
  if (sport) {
    batch.update(doc(db, "sports", sport.id), {
      wins: sport.wins + (homeWon ? 1 : 0),
      losses: sport.losses + (homeWon ? 0 : 1),
      pointsFor: Math.min(100000, sport.pointsFor + homeScore),
      pointsAgainst: Math.min(100000, sport.pointsAgainst + awayScore),
      updatedAt: serverTimestamp()
    });
  }

  state.students
    .filter((stu) => stu.enrolledSports.includes(match.sportId))
    .forEach((stu) => {
      batch.update(doc(db, "students", stu.id), {
        matchesPlayed: Math.min(500, stu.matchesPlayed + 1),
        wins: Math.min(500, stu.wins + (homeWon ? 1 : 0)),
        points: Math.min(100000, stu.points + (homeWon ? 14 : 6)),
        updatedAt: serverTimestamp()
      });
    });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `matches/${id}`);
  }
}

/**
 * Purpose: Deletes a match document from `/matches/{matchId}`.
 * When/Where Called: Triggered by confirmed `[data-delete-match]` action on `/admin/sports-matches`.
 */
export async function deleteMatch(matchId: string): Promise<void> {
  const id = sanitizeShortId(matchId);
  try {
    if (state.posts.some(p => p.id === id)) return deletePost(id);
    await deleteDoc(doc(db, "matches", id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `matches/${id}`);
  }
}

// Expose global `window.TrackDB` bridge so non-bundled vanilla JS (`/public/js/app.js`)
// can read live state and invoke Cloud Firestore CRUD functions directly.
declare global {
  interface Window {
    TrackDB?: {
      getState: typeof getLiveState;
      computeEffectiveEventStatus: typeof computeEffectiveEventStatus;
      computeDurationLabel: typeof computeDurationLabel;
      resolveEventSportName: typeof resolveEventSportName;
      createPost: typeof createPost;
      updatePost: typeof updatePost;
      updateEventStatus: typeof updateEventStatus;
      togglePostPin: typeof togglePostPin;
      deletePost: typeof deletePost;
      enrollInEvent: typeof enrollInEvent;
      withdrawFromEvent: typeof withdrawFromEvent;
      toggleEventEnrollment: typeof toggleEventEnrollment;
      removeEventParticipant: typeof removeEventParticipant;
      finalizeEventResults: typeof finalizeEventResults;
      createStudent: typeof createStudent;
      updateStudent: typeof updateStudent;
      deleteStudent: typeof deleteStudent;
      toggleEnrollment: typeof toggleEnrollment;
      addPerformanceLog: typeof addPerformanceLog;
      savePersonalPracticeLog: typeof savePersonalPracticeLog;
      deletePersonalPracticeLog: typeof deletePersonalPracticeLog;
      scheduleMatch: typeof scheduleMatch;
      recordMatchResult: typeof recordMatchResult;
      deleteMatch: typeof deleteMatch;
    };
  }
}

window.TrackDB = {
  getState: getLiveState,
  computeEffectiveEventStatus,
  computeDurationLabel,
  resolveEventSportName,
  createPost,
  updatePost,
  updateEventStatus,
  togglePostPin,
  deletePost,
  enrollInEvent,
  withdrawFromEvent,
  toggleEventEnrollment,
  removeEventParticipant,
  finalizeEventResults,
  createStudent,
  updateStudent,
  deleteStudent,
  toggleEnrollment,
  addPerformanceLog,
  savePersonalPracticeLog,
  deletePersonalPracticeLog,
  scheduleMatch,
  recordMatchResult,
  deleteMatch
};
