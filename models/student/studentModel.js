/**
 * ============================================================================
 * FILE SUMMARY: /models/student/studentModel.js
 * ============================================================================
 *
 * 1. File Name & Purpose:
 *    `models/student/studentModel.js` manages server-side student athlete records,
 *    sport enrollments, profile edits, and training logs in `store.students`.
 *
 * 2. Responsibilities:
 *    - Enriches student records with `primarySportName`, `enrolledSportNames`, and `winRate`.
 *    - Enforces roster capacity checks when toggling a student's sport enrollment.
 *    - Supports creating, updating, and deleting students and appending practice logs.
 *
 * 3. Important Functions:
 *    - `getAllStudents()` / `getStudentById(id)`: Read & enrich student records.
 *    - `toggleEnrollment(studentId, sportId)`: Joins or leaves a sport with max-roster check.
 *    - `updateStudentProfile(studentId, payload)`: Updates profile details safely.
 *    - `addPerformanceLog(studentId, entry)`: Records a training log and adjusts points/rating.
 *    - `createStudent(payload)` / `deleteStudent(id)`: Creates or deletes a student record.
 *
 * 4. Connected Files:
 *    - `../store.js` (provides `store` and `nextId`)
 *    - `../sports/sportModel.js` (provides `getSportById`)
 *    - `../../controllers/student/studentController.js` (page & `/api/*` handlers)
 *    - `../../controllers/sports/sportController.js` (reads roster via `getAllStudents`)
 *    - `../../controllers/admin/adminController.js`, `../admin/adminModel.js`
 *
 * 5. Data Flow (In & Out):
 *    - IN: Payloads from `studentController.js` and `store.students` / `store.sports`.
 *    - OUT: Enriched student objects and action results returned to controllers.
 *      (Note: In live usage, student profiles, practice logs, and event enrollments live
 *      in Cloud Firestore via `src/client/realtime-db.ts`.)
 *
 * 6. Position in Overall Application Flow:
 *    Server-side Model layer for students inside the Express MVC pattern.
 *
 * 7. Simple Contribution Explanation:
 *    Manages the server's in-memory student records, calculating win rates, checking team
 *    capacity when joining sports, and storing training logs.
 * ============================================================================
 */

import { store, nextId } from "../store.js";
import { getSportById } from "../sports/sportModel.js";

/**
 * Returns all students in `store.students` enriched with sport names and computed win rate.
 *
 * - Purpose: Translates raw sport IDs into readable names and computes `winRate` percentage.
 * - When & Where Called: Called by `studentController.js`, `sportController.js`, `adminController.js`,
 *   `adminModel.js`, and internally by `getStudentById()`.
 * - Parameters: None.
 * - Returns: {Array<object>} Enriched student objects.
 */
export function getAllStudents() {
  const sportMap = Object.fromEntries(store.sports.map((s) => [s.id, s]));
  return store.students.map((student) => ({
    ...student,
    primarySportName: sportMap[student.primarySportId]?.name || "Unassigned",
    enrolledSportNames: student.enrolledSports.map((id) => sportMap[id]?.name).filter(Boolean),
    winRate: student.matchesPlayed > 0 ? Math.round((student.wins / student.matchesPlayed) * 100) : 0
  }));
}

/**
 * Looks up a student by ID, falling back to the first student if none matches.
 *
 * - Purpose: Resolves an active student object for server-rendered templates and API responses.
 * - When & Where Called: Called by `resolveActiveStudent` in `studentController.js` and internally
 *   after mutations (`toggleEnrollment`, `updateStudentProfile`, `addPerformanceLog`, `createStudent`).
 * - Parameters:
 *   @param {string} id - Student ID to look up.
 * - Returns: {object|null} Matching student, first student in list, or `null` if store is empty.
 */
export function getStudentById(id) {
  const all = getAllStudents();
  return all.find((s) => s.id === id) || all[0] || null;
}

/**
 * Joins or removes a student from a sport roster in the server store.
 *
 * - Purpose: Toggles enrollment while enforcing `sport.maxRoster` capacity limits.
 * - When & Where Called: Called by `enrollSport` (`POST /api/enroll`) in `studentController.js`.
 * - Parameters:
 *   @param {string} studentId - Target student ID.
 *   @param {string} sportId - Target sport ID.
 * - Step-by-step execution:
 *   1. Locates both student and sport; returns `null` if either is missing.
 *   2. If already enrolled, removes `sportId` from `enrolledSports` and updates `primarySportId`.
 *   3. Otherwise checks current roster size against `sport.maxRoster`; returns `{ error }` if full.
 *   4. Otherwise pushes `sportId` and returns `{ enrolled, student, sport }`.
 * - Returns: {object|null}
 */
export function toggleEnrollment(studentId, sportId) {
  const student = store.students.find((s) => s.id === studentId);
  const sport = store.sports.find((sp) => sp.id === sportId);
  if (!student || !sport) return null;

  const exists = student.enrolledSports.includes(sportId);
  if (exists) {
    student.enrolledSports = student.enrolledSports.filter((id) => id !== sportId);
    if (student.primarySportId === sportId) {
      student.primarySportId = student.enrolledSports[0] || sportId;
    }
  } else {
    const currentRoster = store.students.filter((s) => s.enrolledSports.includes(sportId)).length;
    if (currentRoster >= sport.maxRoster) {
      return { error: `${sport.name} roster is currently at capacity (${sport.maxRoster}/${sport.maxRoster}).` };
    }
    student.enrolledSports.push(sportId);
  }
  return { enrolled: !exists, student: getStudentById(studentId), sport: getSportById(sportId) };
}

/**
 * Updates editable profile fields on a student in `store.students`.
 *
 * - Purpose: Validates and updates student details such as name, department, jersey number, and bio.
 * - When & Where Called: Called by `updateStudentAction` (`POST /api/students/:id`) in `studentController.js`.
 * - Parameters:
 *   @param {string} studentId - Target student ID.
 *   @param {object} payload - Fields to update.
 * - Returns: {object|null} Updated student record or `null` if not found.
 */
export function updateStudentProfile(studentId, payload) {
  const student = store.students.find((s) => s.id === studentId);
  if (!student) return null;
  if (payload.name && payload.name.trim()) student.name = payload.name.trim();
  if (payload.email && payload.email.trim()) student.email = payload.email.trim();
  if (payload.department && payload.department.trim()) student.department = payload.department.trim();
  if (payload.year && payload.year.trim()) student.year = payload.year.trim();
  if (payload.position && payload.position.trim()) student.position = payload.position.trim();
  if (payload.personalBest !== undefined) student.personalBest = String(payload.personalBest).trim();
  if (payload.bio !== undefined) student.bio = String(payload.bio).trim();
  if (payload.jersey !== undefined && !Number.isNaN(Number(payload.jersey))) {
    student.jersey = Math.max(0, Math.min(99, Number(payload.jersey)));
  }
  if (payload.primarySportId && store.sports.some((s) => s.id === payload.primarySportId)) {
    student.primarySportId = payload.primarySportId;
    if (!student.enrolledSports.includes(payload.primarySportId)) {
      student.enrolledSports.push(payload.primarySportId);
    }
  }
  return getStudentById(studentId);
}

/**
 * Appends a training log entry to a student's server record and increments points/rating.
 *
 * - Purpose: Records a drill/split entry inside `student.logs`.
 * - When & Where Called: Called by `addLogAction` (`POST /api/students/:id/logs`) in `studentController.js`.
 * - Parameters:
 *   @param {string} studentId - Target student ID.
 *   @param {object} entry - `{ date, metric, value, note }`.
 * - Returns: {{ log: object, student: object }|null}
 */
export function addPerformanceLog(studentId, entry) {
  const student = store.students.find((s) => s.id === studentId);
  if (!student) return null;
  const log = {
    id: nextId("log"),
    date: entry.date || new Date().toISOString().slice(0, 10),
    metric: String(entry.metric || "Training Split").trim(),
    value: String(entry.value || "").trim(),
    note: String(entry.note || "").trim()
  };
  student.logs.unshift(log);
  student.points += 8;
  student.rating = Number(Math.min(99.9, student.rating + 0.2).toFixed(1));
  return { log, student: getStudentById(studentId) };
}

/**
 * Creates a new student athlete record in `store.students`.
 *
 * - Purpose: Implements the "Create" operation for server-side student profiles.
 * - When & Where Called: Called by `createStudentAction` (`POST /api/students`) in `studentController.js`.
 * - Parameters:
 *   @param {object} payload - Student creation fields.
 * - Returns: {object|null} Newly created enriched student record.
 */
export function createStudent(payload) {
  const primarySportId = store.sports.some((s) => s.id === payload.primarySportId)
    ? payload.primarySportId
    : store.sports[0]?.id || "";
  const count = store.students.length + 1;
  const student = {
    id: nextId("stu"),
    name: String(payload.name || "New Student").trim(),
    studentCode: `TRK-2026-${String(count).padStart(3, "0")}`,
    email: String(payload.email || "").trim(),
    department: String(payload.department || "General Studies").trim(),
    year: String(payload.year || "Freshman").trim(),
    jersey: Number(payload.jersey) || 0,
    primarySportId,
    enrolledSports: primarySportId ? [primarySportId] : [],
    position: String(payload.position || "Player").trim(),
    matchesPlayed: Math.max(0, Number(payload.matchesPlayed) || 0),
    wins: Math.max(0, Number(payload.wins) || 0),
    points: Math.max(0, Number(payload.points) || 0),
    rating: Math.min(99.9, Math.max(60, Number(payload.rating) || 80.0)),
    personalBest: String(payload.personalBest || "Not set yet").trim(),
    bio: String(payload.bio || "").trim(),
    logs: []
  };
  store.students.unshift(student);
  return getStudentById(student.id);
}

/**
 * Deletes a student record from `store.students`.
 *
 * - Purpose: Implements the "Delete" operation for server-side student records.
 * - When & Where Called: Called by `deleteStudentAction` (`DELETE /api/students/:id`) in `studentController.js`.
 * - Parameters:
 *   @param {string} id - Student ID to delete.
 * - Returns: {boolean} `true` if deleted, `false` if not found.
 */
export function deleteStudent(id) {
  const idx = store.students.findIndex((s) => s.id === id);
  if (idx === -1) return false;
  store.students.splice(idx, 1);
  return true;
}
