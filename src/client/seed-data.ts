/**
 * ============================================================================
 * FILE SUMMARY: src/client/seed-data.ts
 * ============================================================================
 * 1. File Name & Purpose:
 *    src/client/seed-data.ts — Central TypeScript data contracts (interfaces and
 *    union types) for every Cloud Firestore collection in Track, plus the list
 *    of legacy demo document IDs pruned on admin sign-in.
 *
 * 2. Responsibilities:
 *    - Define strict TypeScript shapes for Sports, Students, Matches, Events
 *      (`AdminPostRecord`), Event Teams, Event Enrollments, Performance History,
 *      Leaderboard entries, and Personal Practice Logs.
 *    - Export `DEMO_DOC_IDS_TO_PRUNE` so leftover sample records are deleted once
 *      when an administrator connects, keeping production views clean.
 *
 * 3. Important Exports:
 *    - `SportRecord`, `SplitLogRecord`, `PersonalPracticeLogRecord`,
 *      `StudentRecord`, `MatchRecord`, `AdminPostCategory`, `EventStatus`,
 *      `ParticipationType`, `AdminPostRecord`, `EventTeamRecord`,
 *      `EventEnrollmentRecord`, `PerformanceRecord`, `LeaderboardEntryRecord`
 *    - `DEMO_DOC_IDS_TO_PRUNE`
 *
 * 4. Connected Files:
 *    - Imported by `/src/client/realtime-db.ts` (to type Firestore snapshots and
 *      mutations) and `/src/client/live-render.ts` (to type UI renderers).
 *    - Mirrors the schemas defined in `/firebase-blueprint.json` and validated
 *      by `/firestore.rules`.
 *
 * 5. Data Flow (In & Out):
 *    - Primarily compile-time TypeScript types (erased after esbuild bundling),
 *      plus the `DEMO_DOC_IDS_TO_PRUNE` constant consumed at runtime by
 *      `pruneAllDemoDocs()` in `realtime-db.ts`.
 *
 * 6. Position in Overall Application Flow:
 *    Shared schema contract between Firestore data management (`realtime-db.ts`)
 *    and DOM rendering (`live-render.ts`).
 *
 * 7. Simple Explanation:
 *    Think of this file as the blueprint of every record in the app. Just like
 *    a form defines what boxes exist before you fill it out, these TypeScript
 *    interfaces tell the editor and compiler exactly what fields a Sport,
 *    Event, Team, Enrollment, or Leaderboard entry must have.
 * ============================================================================
 */

// Represents a college sport program stored in the `/sports/{sportId}` Firestore collection.
export interface SportRecord {
  id: string;
  name: string;
  category: "Team Court" | "Field & Pitch" | "Track & Field" | "Aquatics";
  coach: string;
  venue: string;
  season: string;
  schedule: string;
  maxRoster: number;
  status: "Active" | "Off-Season";
  wins: number;
  losses: number;
  pointsFor: number;
  pointsAgainst: number;
  image: string;
  summary: string;
  visibility: "public";
}

// Embedded training/split entry stored inside a `StudentRecord.logs` array.
export interface SplitLogRecord {
  id: string;
  date: string;
  metric: string;
  value: string;
  note: string;
}

// Private self-tracked practice log saved by a student under `/users/{uid}/practiceLogs/{logId}`.
export interface PersonalPracticeLogRecord {
  id: string;
  uid: string;
  sport: string;
  metric: string;
  value: string;
  date: string;
  note: string;
  createdAtMs?: number;
  updatedAtMs?: number;
}

// Public athletic roster/profile record stored in `/students/{studentId}` (kept free of PII like email).
export interface StudentRecord {
  id: string;
  name: string;
  studentCode: string;
  department: string;
  year: "Freshman" | "Sophomore" | "Junior" | "Senior" | "Graduate";
  jersey: number;
  primarySportId: string;
  enrolledSports: string[];
  position: string;
  matchesPlayed: number;
  wins: number;
  points: number;
  rating: number;
  personalBest: string;
  bio: string;
  logs: SplitLogRecord[];
  ownerUid?: string;
  visibility: "public";
}

// Scheduled or completed sports fixture stored in `/matches/{matchId}`.
export interface MatchRecord {
  id: string;
  sportId: string;
  title: string;
  homeTeam: string;
  awayTeam: string;
  date: string;
  time: string;
  venue: string;
  round: string;
  status: "Scheduled" | "Postponed" | "Completed";
  homeScore: number | null;
  awayScore: number | null;
  mvp: string;
  notes: string;
  visibility: "public";
}

// Allowed category labels for admin-published events and notices in `/posts/{postId}`.
export type AdminPostCategory =
  | "Sports Event"
  | "Tournament"
  | "Tryouts & Roster"
  | "Schedule Update"
  | "General Notice"
  | "Match Alert";

// Lifecycle state of a campus event (either computed from date/time or overridden by an admin).
export type EventStatus = "Upcoming" | "Ongoing" | "Finished";

// Determines whether students enroll directly (`individual`) or pick an admin-defined squad (`team`).
export type ParticipationType = "individual" | "team";

// Represents a campus sports event, tournament, or tryout document in `/posts/{postId}`.
export interface AdminPostRecord {
  id: string;
  title: string;
  category: AdminPostCategory;
  priority: "Normal" | "Urgent";
  sportId: string;
  sportName?: string;
  body?: string;
  eventDate?: string;
  eventTime?: string;
  endTime?: string;
  eventStatus?: EventStatus;
  participationType?: ParticipationType;
  place?: string;
  duration?: string;
  prize?: string;
  criteria?: string;
  registrationDeadline?: string;
  teamSize?: string;
  contactInfo?: string;
  otherDetails?: string;
  resultsFinalized?: boolean;
  resultSummary?: string;
  bonusPlayerUids?: string[];
  authorUid: string;
  authorName: string;
  pinned: boolean;
  visibility: "public";
  createdAtMs?: number;
}

// Represents one selectable team inside a team-based event at `/posts/{postId}/teams/{teamId}`.
export interface EventTeamRecord {
  id: string;
  postId: string;
  name: string;
  maxCapacity: number;
  enrolledCount: number;
  visibility: "public";
  createdAtMs?: number;
}

// Represents a student's enrollment in an event at `/posts/{postId}/enrollments/{uid}`.
export interface EventEnrollmentRecord {
  uid: string;
  postId: string;
  studentId?: string;
  teamId?: string;
  teamName?: string;
  studentName: string;
  email?: string;
  college?: string;
  course?: string;
  duration?: string;
  age?: number;
  height?: string;
  weight?: string;
  sportsPlayed?: string[];
  bio?: string;
  createdAtMs?: number;
}

// Immutable performance award created when an admin finalizes an event (`/performanceHistory/{recordId}`).
export interface PerformanceRecord {
  id: string;
  studentUid: string;
  studentName: string;
  postId: string;
  eventName: string;
  sportName: string;
  eventDate?: string;
  participationType: ParticipationType;
  teamName?: string;
  matchScore?: string;
  basePoints: number;
  bonusPoints: number;
  totalPoints: number;
  isBonusPlayer: boolean;
  visibility: "public";
  createdAtMs?: number;
}

// Aggregate student standing shown on public leaderboards (`/leaderboard/{studentUid}`).
export interface LeaderboardEntryRecord {
  uid: string;
  studentName: string;
  college?: string;
  course?: string;
  sportsPlayed?: string[];
  totalPoints: number;
  eventsParticipated: number;
  bonusAwards: number;
  visibility: "public";
  createdAtMs?: number;
  updatedAtMs?: number;
}

/**
 * Previously seeded sample document IDs removed once from Firestore on admin sign-in
 * so only real admin-created and student-created data remains.
 */
export const DEMO_DOC_IDS_TO_PRUNE = {
  sports: ["spt-basketball", "spt-soccer", "spt-track", "spt-swimming", "spt-rowing", "spt-tennis"],
  students: ["stu-1", "stu-2", "stu-3", "stu-4", "stu-5", "stu-6", "stu-7", "stu-8", "stu-9", "stu-10"],
  matches: ["mat-101", "mat-102", "mat-103", "mat-104", "mat-105", "mat-201", "mat-202", "mat-203", "mat-204", "mat-205"],
  posts: ["post-101", "post-102", "post-103"]
};
