/**
 * ============================================================================
 * FILE SUMMARY: src/client/live-render.ts
 * ============================================================================
 * 1. File Name & Purpose:
 *    src/client/live-render.ts — Reactive DOM renderer that converts the live
 *    in-memory Firestore `state` from `realtime-db.ts` into HTML inside each
 *    EJS page's mount containers whenever data changes.
 *
 * 2. Responsibilities:
 *    - Safely HTML-escape every database string (`esc()`) before injecting it
 *      into template literals (XSS prevention).
 *    - Compute time ranges, and
 *      role-aware enrollment action buttons (`getEnrollmentActionHtml()`).
 *    - Render live content for every public, student, and admin route:
 *      `/` (`renderHomePage`), `/sports` (`renderHomePage`),
 *      `/student` (`renderStudentDashboard`), `/student/profile`
 *      (`renderStudentProfileSummary`), `/admin` (`renderAdminDashboard`),
 *      `/admin/events/:id` (`renderAdminEventDetails`), `/admin/postings`
 *      (`renderAdminPostingsPage`), `/admin/students` (`renderAdminStudentsPage`),
 *      and `/admin/sports-matches` (`renderAdminSportsMatches`).
 *    - Dispatch `"track:reapply-filters"` after re-rendering lists so active
 *      search inputs and category tabs in `public/js/app.js` stay applied.
 *
 * 3. Important Functions:
 *    - `initLiveRenderer()`, `renderLivePage()` (route dispatcher)
 *    - `renderHomePage()`, `renderAdminDashboard()`,
 *      `renderAdminEventDetails()`, `renderResultsScoringSection()`,
 *      `renderStudentDashboard()`, `renderStudentProfileSummary()`,
 *      `renderAdminPostingsPage()`,
 *      `renderAdminStudentsPage()`, `renderAdminSportsMatches()`
 *
 * 4. Connected Files:
 *    - Subscribes to `subscribeLiveState()` and helpers in `/src/client/realtime-db.ts`.
 *    - Uses interfaces from `/src/client/seed-data.ts`.
 *    - Initialized during startup by `/src/client/auth.ts`.
 *    - Targets container IDs and `data-*` attributes rendered in `/views/<section>/*.ejs`.
 *    - Cooperates with `/public/js/app.js` via delegated `data-*` attributes and
 *      the `"track:reapply-filters"` CustomEvent.
 *
 * 5. Data Flow (In & Out):
 *    - In: `LiveDatabaseState` pushed from `realtime-db.ts`.
 *    - Out: Updated `innerHTML` and `textContent` on DOM nodes, plus
 *      `"track:reapply-filters"` browser events.
 *
 * 6. Position in Overall Application Flow:
 *    The View-hydration layer for live data. Express renders the page frame
 *    (EJS), and `live-render.ts` keeps every list, KPI counter, chart, and
 *    roster synchronized in real time as Firestore changes arrive.
 *
 * 7. Simple Explanation:
 *    When Express sends a page to the browser, the page starts as an empty
 *    frame. Whenever `realtime-db.ts` gets fresh data from Firestore, this file
 *    takes that data and paints the event cards, charts, tables, and scores
 *    directly onto the screen.
 * ============================================================================
 */

import {
  subscribeLiveState,
  applicationsClosed,
  computeEffectiveEventStatus,
  computeDurationLabel,
  resolveEventSportName,
  type LiveDatabaseState
} from "./realtime-db";
import type {
  AdminPostRecord,
  EventEnrollmentRecord,
  EventStatus,
  EventTeamRecord,
  MatchRecord,
  SportRecord,
  StudentRecord
} from "./seed-data";

/**
 * Purpose: Escapes HTML special characters (`&`, `<`, `>`, `"`, `'`) to prevent Cross-Site Scripting (XSS)
 * when embedding user-entered Firestore strings inside HTML template literals.
 */
function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Purpose: Formats numeric points consistently (e.g., `2` -> `"2.0"`, `1.5` -> `"1.5"`).
 */
function formatPoints(pts: number): string {
  return Number.isInteger(pts) ? `${pts.toFixed(1)}` : `${pts}`;
}

/**
 * Purpose: Builds a display time range (`"16:00 – 18:00"`) and computed duration label for event cards.
 */
function formatTimeRange(startTime?: string, endTime?: string, fallbackDuration?: string): {
  timeText: string;
  durationText: string;
} {
  const s = (startTime || "").trim();
  const e = (endTime || "").trim();
  const durationText = computeDurationLabel(s, e, fallbackDuration);
  if (s && e) return { timeText: `${s} – ${e}`, durationText };
  if (s) return { timeText: s, durationText };
  return { timeText: "TBD", durationText };
}

/**
 * Purpose: Looks up a sport's display name by `sportId` from `state.sports`.
 */
function getSportName(sports: SportRecord[], sportId: string): string {
  return sports.find((s) => s.id === sportId)?.name || "Sports";
}

/**
 * Purpose: Finds the active `/students` roster record based on URL `?studentId=`, `sessionStorage`, or `ownerUid`.
 * Used on `/sports` so signed-in students see Join/Joined status on sport directory cards.
 */
function getSelectedStudent(state: LiveDatabaseState): StudentRecord | undefined {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("studentId") || params.get("id");
  let fromSession: string | null = null;
  try {
    fromSession = sessionStorage.getItem("track_linked_student_id");
  } catch {
    fromSession = null;
  }
  const targetId = fromUrl || fromSession;
  if (targetId) {
    const found = state.students.find((s) => s.id === targetId);
    if (found) return found;
  }
  if (state.currentUserUid) {
    const owned = state.students.find((s) => s.ownerUid === state.currentUserUid);
    if (owned) return owned;
  }
  return state.students[0];
}

/**
 * Purpose: Generates the context-aware action button or badge for an event card.
 * Behavior by state:
 *   - Finished event -> shows `"Participated"` (if enrolled) or `"Event Finished"`.
 *   - Signed-out visitor -> `"Sign in to apply"` link redirecting back after login.
 *   - Admin user -> `"Manage Event ->"` link to `/admin/events/:id`.
 *   - Enrolled student -> `"Enrolled"` badge + `"Withdraw"` button.
 *   - Open team event -> `"Choose Team & Enroll"` (or `"All Teams Full"` if capacity reached).
 *   - Open individual event -> `"Apply now"` button.
 */
function getEnrollmentActionHtml(
  post: AdminPostRecord,
  state: LiveDatabaseState,
  loginNextPath: string
): string {
  const status = computeEffectiveEventStatus(post);
  const teams = state.teamsByPost[post.id] || [];
  const isTeamEvent = post.participationType === "team" || teams.length > 0;
  const isEnrolled = Boolean(state.myEventEnrollments[post.id]);
  const myDetail = state.myEnrollmentDetails[post.id] || null;

  if (status === "Finished" || post.resultsFinalized) {
    if (isEnrolled) {
      return `
        <span class="inline-flex items-center px-1 py-2 text-xs font-mono font-bold uppercase tracking-[0.08em] text-[#15803D] whitespace-nowrap">
          Participated${myDetail?.teamName ? ` · ${esc(myDetail.teamName)}` : ""}
        </span>
      `;
    }
    return `
      <span class="inline-flex items-center px-1 py-2 text-xs font-mono font-semibold uppercase tracking-[0.08em] text-[#858585] whitespace-nowrap">
        Finished
      </span>
    `;
  }

  if (!state.isAuthenticated) {
    return `
      <a
        href="/login?role=student&next=${encodeURIComponent(loginNextPath)}"
        class="inline-flex items-center justify-center rounded-lg bg-[#3157E8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2446C8] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
      >
        Sign in to apply
      </a>
    `;
  }

  if (state.isAdmin) {
    if (post.authorUid !== state.currentUserUid) return "";
    return `
      <a
        href="/admin/events/${esc(post.id)}"
        class="inline-flex items-center justify-center rounded-lg border border-[#242424] bg-white px-4 py-2 text-xs font-semibold text-[#242424] hover:bg-[#FAF9F6] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
      >
        View students →
      </a>
    `;
  }

  if (isEnrolled) {
    return `
      <div class="flex flex-wrap items-center gap-2.5">
        <span class="inline-flex items-center text-xs font-mono font-bold uppercase tracking-[0.08em] text-[#15803D] whitespace-nowrap">
          Applied${myDetail?.teamName ? ` · ${esc(myDetail.teamName)}` : ""}
        </span>
        <button
          type="button"
          data-event-withdraw-btn
          data-post-id="${esc(post.id)}"
          data-post-title="${esc(post.title)}"
          class="rounded-lg border border-[#E6E3DC] bg-white px-3 py-2 text-xs font-semibold text-[#858585] hover:border-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626] transition-colors whitespace-nowrap min-h-[38px]"
        >
          Withdraw
        </button>
      </div>
    `;
  }

  if (applicationsClosed(post)) return '<span class="text-xs font-semibold">Applications closed</span>';

  if (isTeamEvent) {
    const hasOpenTeam = teams.some((t) => t.enrolledCount < t.maxCapacity);
    if (teams.length > 0 && !hasOpenTeam) {
      return `
        <button
          type="button"
          disabled
          class="rounded-lg border border-[#E6E3DC] bg-[#FAF9F6] px-4 py-2 text-xs font-semibold text-[#858585] cursor-not-allowed whitespace-nowrap min-h-[40px]"
        >
          All Teams Full
        </button>
      `;
    }
    return `
      <button
        type="button"
        data-open-team-enroll="${esc(post.id)}"
        class="rounded-lg bg-[#3157E8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2446C8] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
      >
        Choose team &amp; apply
      </button>
    `;
  }

  return `
    <button
      type="button"
      data-event-enroll-btn
      data-post-id="${esc(post.id)}"
      class="rounded-lg bg-[#3157E8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2446C8] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
    >
      Apply now
    </button>
  `;
}

// Multi-sport posts share a generated prefix, while legacy posts stand alone.
function groupSports(posts: AdminPostRecord[]) {
  const groups = new Map<string, AdminPostRecord[]>();
  for (const post of posts) {
    const key = JSON.stringify([post.authorUid, post.id.replace(/_sport[0-9]+$/, "")]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(post);
  }
  return Array.from(groups.values());
}

function renderFeed(container: HTMLElement, state: LiveDatabaseState) {
  const expanded = new Set(Array.from(container.querySelectorAll("details[open]"), el => el.id));
  const path = window.location.pathname;
  container.innerHTML = groupSports(state.posts).map(sports => {
    const first = sports[0];
    const id = "sports-" + first.id;
    const match = first.id.startsWith("mat-");
    const kind = match ? "Match" : "Event";
    const category = groupStatus(sports);
    const names = sports.map(p => resolveEventSportName(p, state.sports));
    const search = [kind, ...names, ...sports.flatMap(p => [p.title,p.criteria,p.place,p.body,p.participationType,p.eventDate])].join(" ").toLowerCase();
    const icon = match
      ? "M3 5h4l10 14h4m-4-4 4 4-4 4M3 19h4l3-4m4-6 3-4h4m-4-4 4 4-4 4"
      : "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-12 5h2m4 0h2";
    const commonSchedule = sports.every(p => schedule(p) === schedule(first));
    return `
      <details id="${esc(id)}" ${expanded.has(id) ? "open" : ""}
        data-home-event-card data-kind="${kind}" data-category="${category}" data-search="${esc(search)}"
        class="listing surface-card">
        <summary>
          <span class="listing-bar">
            <span class="listing-kind">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icon}"/></svg>
              ${kind}
            </span>
            <span class="fixture-status" data-stage="${category}">${category}</span>
          </span>
          <strong class="listing-title">${esc(first.title)}</strong>
          <span class="fixture-tags">${names.map(name => `<span>${esc(name)}</span>`).join("")}</span>
          <span class="fixture-meta">${commonSchedule ? esc(schedule(first)) : "See timings and venues for each sport"}</span>
          <span class="listing-bar listing-footer">
            <span>${match ? (first.participationType === "team" ? "Team match" : "Solo match") : sports.length + (sports.length === 1 ? " sport" : " sports")}</span>
            <span class="listing-action"><span class="listing-more">${match ? "View match" : "View sports"}</span><span class="listing-less">Close</span>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>
            </span>
          </span>
        </summary>
        <div class="listing-body">
        <p class="my-3 text-sm whitespace-pre-line">${esc(first.body)}</p>
        <p class="my-3 text-xs">Applying shares your student profile and email with ${esc(first.authorName || "the organizer")}.</p>
        ${sports.map(p => `
          <section class="flex flex-wrap items-center justify-between gap-3 border-t border-[#E6E3DC] py-4">
            <div class="min-w-0 space-y-1">
              <h3 class="font-bold">${esc(resolveEventSportName(p, state.sports))} · ${p.participationType === "team" ? "Team" : "Solo"}</h3>
              <p class="text-sm whitespace-pre-line">Eligibility: ${esc(p.criteria || "Not specified")}</p>
              <p class="text-xs text-[#858585]">${esc(schedule(p))}</p>
              <p class="text-xs">Apply by ${esc(p.registrationDeadline ? indianDate(p.registrationDeadline) : "the start time")}</p>
            </div>
            ${getEnrollmentActionHtml(p,state,path)}
          </section>`).join("")}
        </div>
      </details>`;
  }).join("");
}

// ==========================================
// 1. HOME PAGE (/)
// ==========================================

/**
 * Purpose: Hydrates KPI counters, the hero spotlight event banner, and the live `#home-posts-list` feed on `/`.
 * Interactions: Updates `#home-kpi-events`, `#home-kpi-sports`, `#home-kpi-matches`, `#hero-featured-event`,
 * and `#home-posts-list` inside `/views/home/index.ejs`, then fires `"track:reapply-filters"`.
 */
function renderHomePage(state: LiveDatabaseState): void {
  // Always hydrate editorial index bar counters as data arrives
  if (state.hasLoadedPosts) {
    const kpiEv = document.getElementById("home-kpi-events");
    if (kpiEv) kpiEv.textContent = String(groupSports(state.posts.filter(p => !p.id.startsWith("mat-"))).length);
  }
  if (state.hasLoadedSports || state.hasLoadedPosts) {
    const uniqueSports = new Set<string>();
    state.sports.forEach((s) => {
      if (s.name && s.name.trim()) uniqueSports.add(s.name.trim().toLowerCase());
    });
    state.posts.forEach((p) => {
      const sName = resolveEventSportName(p, state.sports);
      if (sName && sName !== "Campus Athletics") uniqueSports.add(sName.toLowerCase());
    });
    const kpiSp = document.getElementById("home-kpi-sports");
    if (kpiSp) kpiSp.textContent = String(uniqueSports.size);
  }
  if (state.hasLoadedMatches) {
    const kpiMa = document.getElementById("home-kpi-matches");
    if (kpiMa) kpiMa.textContent = String(state.matches.length);
  }

  const postsList = document.getElementById("home-posts-list");
  if (!postsList || !state.hasLoadedPosts) return;

  const heroFeatured = document.getElementById("hero-featured-event");
  if (heroFeatured) {
    const feat =
      state.posts.find((p) => computeEffectiveEventStatus(p) === "Ongoing") ||
      state.posts.find((p) => computeEffectiveEventStatus(p) === "Upcoming") ||
      state.posts[0];

    if (feat) {
      const featuredSports = groupSports(state.posts).find(group => group.includes(feat)) || [feat];
      const sportName = featuredSports.map(p => resolveEventSportName(p, state.sports)).join(" · ");
      const status = computeEffectiveEventStatus(feat);
      const { timeText, durationText } = formatTimeRange(feat.eventTime, feat.endTime, feat.duration);
      const metaParts = [feat.eventDate, timeText !== "TBD" ? timeText : "", durationText, feat.place].filter(Boolean);

      heroFeatured.innerHTML = `
        <p class="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#FF7849]">
          <span>${esc(status)} ${feat.id.startsWith("mat-") ? "Match" : "Event"}</span>
          <span aria-hidden="true" class="text-white/40"> · </span>
          <span class="text-white/90">${esc(sportName)}</span>
        </p>
        <h2 class="font-display text-3xl sm:text-4xl font-extrabold uppercase tracking-tight text-white mt-1.5 text-balance leading-[0.98]">
          ${esc(feat.title)}
        </h2>
        <p class="text-xs sm:text-sm text-white/80 mt-2.5 tabular-nums">
          ${esc(metaParts.join(" · ") || "See full event schedule and registration details below.")}
        </p>
        <div class="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-view-event-detail="${esc(featuredSports[0].id)}"
            class="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-[#242424] hover:bg-[#E8E3FA] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
          >
            View details
          </button>
          <a href="#events" class="rounded-lg border border-white/40 bg-[#242424]/50 px-4 py-2 text-xs font-semibold text-white hover:bg-[#242424]/75 transition-colors whitespace-nowrap shrink-0 min-h-[40px] inline-flex items-center">
            All Events ↓
          </a>
        </div>
      `;
    } else {
      heroFeatured.innerHTML = `

        <h2 class="font-display text-3xl sm:text-4xl font-extrabold uppercase tracking-tight text-white mt-1.5 leading-none">
          College Sports
        </h2>
        <p class="text-xs sm:text-sm text-white/80 mt-2">
          Check back for new events and matches.
        </p>
      `;
    }
  }

  if (state.posts.length === 0) {
    postsList.innerHTML = `
      <div class="surface-card rounded-2xl p-10 text-center">
        <p class="font-display text-3xl font-extrabold uppercase tracking-tight text-[#242424]">No events yet</p>
        <p class="text-sm text-[#858585] mt-2 max-w-md mx-auto">
          New events will appear here.
        </p>
      </div>
    `;
  } else {
    renderFeed(postsList, state);
  }

  window.dispatchEvent(new CustomEvent("track:reapply-filters"));
}

// ==========================================
// 2. ADMIN DASHBOARD (/admin)
// ==========================================

function indianDate(value?: string, withYear = true) {
  if (!value) return "Date to be announced";
  const date = new Date(value + "T00:00:00");
  return isNaN(date.getTime()) ? value : date.toLocaleDateString("en-IN", {
    day: "numeric", month: "short", year: withYear ? "numeric" : undefined
  });
}

function schedule(p: AdminPostRecord, showDate = true) {
  const clock = (time?: string) => {
    if (!time || !/^\d\d:\d\d$/.test(time)) return time;
    const hour = Number(time.slice(0, 2));
    return (hour % 12 || 12) + time.slice(2) + (hour < 12 ? " am" : " pm");
  };
  return [showDate && indianDate(p.eventDate), [clock(p.eventTime), clock(p.endTime)].filter(Boolean).join(" – "), p.place].filter(Boolean).join(" · ");
}

function applicationsLabel(n: number) {
  return n === 1 ? "1 application" : n + " applications";
}

function groupStatus(group: AdminPostRecord[]): EventStatus {
  const statuses = group.map(computeEffectiveEventStatus);
  return statuses.includes("Ongoing") ? "Ongoing" : statuses.includes("Upcoming") ? "Upcoming" : "Finished";
}

function eventCard(group: AdminPostRecord[], state: LiveDatabaseState, match?: MatchRecord) {
  const first = group[0];
  const status = match?.status === "Completed" ? "Finished" : groupStatus(group);
  const names = group.map(p => resolveEventSportName(p, state.sports));
  const total = group.reduce((n,p) => n + (state.eventEnrollmentsByPost[p.id]?.length || 0), 0);
  const count = group.some(p => state.applicationErrors?.[p.id]) ? "Count unavailable"
    : group.some(p => !state.eventEnrollmentsByPost[p.id]) ? "Loading…" : applicationsLabel(total);
  const date = indianDate(first.eventDate, false).split(" ");
  const search = group.flatMap(p => [p.title, p.sportName, p.place, p.eventDate]).join(" ").toLowerCase();
  return `<a class="fixture-card" href="/admin/events/${esc(first.id)}" data-admin-post-row data-category="${status}" data-search="${esc(search)}">
    <div class="fixture-top">
      <span class="fixture-date">${first.eventDate ? `<b>${esc(date[0])}</b>${esc(date[1])}` : "TBA"}</span>
      <div class="fixture-title">
        <span class="fixture-status" data-stage="${status}">${status}</span>
        <h3>${esc(match?.title || first.title)}</h3>
      </div>
    </div>
    <p class="fixture-meta">${esc(schedule(first, false))}</p>
    <div class="fixture-tags">${names.slice(0,3).map(name => `<span>${esc(name)}</span>`).join("")}
      ${names.length > 3 ? `<span>+${names.length-3} more</span>` : ""}
      ${match && match.homeScore != null && match.awayScore != null ? `<strong>${match.homeScore} – ${match.awayScore}</strong>` : ""}
    </div>
    <div class="fixture-bottom"><span>${count}</span><strong>View students <span aria-hidden="true">→</span></strong></div>
  </a>`;
}

function eventMembersForView(post: AdminPostRecord, state: LiveDatabaseState) {
  return groupSports(state.posts).find(group => group.includes(post)) || [post];
}

function eventActions(p: AdminPostRecord, scope: "event" | "sport" | "single") {
  const whole = scope === "event" ? "data-whole-event" : "";
  const label = scope === "sport" ? "sport" : "event";
  const title = scope === "sport" ? p.sportName : p.title;
  return `<div class="flex gap-4 py-2 text-xs font-semibold">
    <button type="button" ${whole} data-edit-post-id="${esc(p.id)}" class="text-[#3157E8]">Edit ${label}</button>
    <button type="button" ${whole} data-redirect-after="/admin" data-delete-post="${esc(p.id)}" data-post-title="${esc(title)}" class="text-rose-600">Delete ${label}</button>
  </div>`;
}

function matchFinished(m: MatchRecord, state: LiveDatabaseState) {
  const entry = state.posts.find(p => p.id === m.id);
  return m.status === "Completed" || Boolean(entry && computeEffectiveEventStatus(entry) === "Finished");
}

function renderAdminDashboard(state: LiveDatabaseState): void {
  const upcomingList = document.querySelector<HTMLElement>('[data-admin-events-list="Upcoming"]');
  const ongoingList = document.querySelector<HTMLElement>('[data-admin-events-list="Ongoing"]');
  const finishedList = document.querySelector<HTMLElement>('[data-admin-events-list="Finished"]');
  const matchesList = document.getElementById("admin-dashboard-matches-list");
  if (!upcomingList || !ongoingList || !finishedList) return;
  if (!state.hasLoadedPosts) return;

  const grouped: Record<EventStatus, AdminPostRecord[]> = {
    Upcoming: [],
    Ongoing: [],
    Finished: []
  };

  for (const group of groupSports(state.posts.filter(p => !p.id.startsWith("mat-")))) {
    grouped[groupStatus(group)].push(...group);
  }

  grouped.Upcoming.sort((a, b) => (a.eventDate || "9999").localeCompare(b.eventDate || "9999"));
  grouped.Ongoing.sort((a, b) => (a.eventDate || "9999").localeCompare(b.eventDate || "9999"));
  grouped.Finished.sort((a, b) => (b.eventDate || "").localeCompare(a.eventDate || ""));

  // Compute live summary metrics for Admin Dashboard
  const eventsPosted = groupSports(state.posts.filter(p => !p.id.startsWith("mat-"))).length;
  const applications = state.posts.reduce((n,p) => n + (state.eventEnrollmentsByPost[p.id]?.length || 0), 0);

  const uniqueSports = new Set<string>();
  state.sports.forEach((s) => {
    if (s.name && s.name.trim()) uniqueSports.add(s.name.trim().toLowerCase());
  });
  state.posts.forEach((p) => {
    const sName = resolveEventSportName(p, state.sports);
    if (sName && sName !== "Campus Athletics") uniqueSports.add(sName.toLowerCase());
  });
  const sportsCount = uniqueSports.size;

  const ongoingCount = groupSports(grouped.Ongoing).length;
  const completedMatchesCount = state.matches.filter((m) => matchFinished(m, state)).length;
  const finishedCount = groupSports(grouped.Finished).length + completedMatchesCount;

  const setKpi = (id: string, val: number) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setKpi("admin-kpi-events", eventsPosted);
  setKpi("admin-kpi-sports", sportsCount);
  setKpi("admin-kpi-applications", applications);
  setKpi("admin-kpi-ongoing", ongoingCount);
  setKpi("admin-kpi-finished", finishedCount);



  const counts: Record<string, number> = {
    all: groupSports(grouped.Upcoming).length + groupSports(grouped.Ongoing).length + groupSports(grouped.Finished).length + state.matches.length,
    Upcoming: groupSports(grouped.Upcoming).length,
    Ongoing: groupSports(grouped.Ongoing).length,
    Finished: groupSports(grouped.Finished).length,
    Matches: state.matches.length
  };

  Object.entries(counts).forEach(([key, count]) => {
    document.querySelectorAll(`[data-admin-count="${key}"]`).forEach((el) => {
      el.textContent = String(count);
    });
    const unit = key === "Matches" ? (count === 1 ? "match" : "matches") : count === 1 ? "event" : "events";
    document.querySelectorAll(`[data-admin-section-count="${key}"]`).forEach((el) => {
      el.textContent = `${count} ${unit}`;
    });
  });

  const containers: Array<{ status: EventStatus; el: HTMLElement; emptyMsg: string }> = [
    {
      status: "Upcoming",
      el: upcomingList,
      emptyMsg: 'No upcoming events scheduled. Click "+ Post New Event" to publish one.'
    },
    {
      status: "Ongoing",
      el: ongoingList,
      emptyMsg: "No events are currently ongoing."
    },
    {
      status: "Finished",
      el: finishedList,
      emptyMsg: "No finished events yet."
    }
  ];

  containers.forEach(({ status, el, emptyMsg }) => {
    const items = grouped[status];
    if (items.length === 0) {
      el.innerHTML = `
        <div class="sm:col-span-2 xl:col-span-3 surface-card rounded-2xl p-8 text-center text-sm text-[#858585]">
          ${esc(emptyMsg)}
        </div>
      `;
    } else {
      el.innerHTML = groupSports(items).map(group => eventCard(group, state)).join("");
    }
  });

  // Render Matches section
  if (matchesList && state.hasLoadedMatches) {
    if (state.matches.length === 0) {
      matchesList.innerHTML = `
        <div class="sm:col-span-2 xl:col-span-3 surface-card rounded-2xl p-8 text-center text-sm text-[#858585]">
          No matches posted yet. Click "+ Post New Match" to schedule one.
        </div>
      `;
    } else {
      const sortedMatches = [...state.matches].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
      matchesList.innerHTML = sortedMatches.map(m => {
        const post = state.posts.find(p => p.id === m.id);
        if (post) return eventCard([post], state, m);
        return `<a href="/admin/sports-matches#match-scores" class="fixture-card"><h3>${esc(m.title)}</h3>
          <p class="fixture-meta">${esc(indianDate(m.date))} · ${esc(m.venue)}</p>
          <strong>View match schedule →</strong></a>`;
      }).join("");
    }
  }
}

// ==========================================
// 3. ADMIN EVENT DETAILS (/admin/events/:id)
// ==========================================

/**
 * Purpose: Renders a single registered student row with "View Profile" (`data-open-student-detail`) and optional "Remove" actions.
 */
function renderParticipantRow(att: EventEnrollmentRecord, post: AdminPostRecord, sport: string, directory = false) {
  const initials = att.studentName.trim().split(/\s+/).slice(0,2).map(w => w[0]).join("").toUpperCase();
  const applied = att.createdAtMs ? new Date(att.createdAtMs).toLocaleString("en-IN", {
    day:"numeric", month:"short", year:"numeric", hour:"numeric", minute:"2-digit", hour12:true
  }) : "Just now";
  return `<article class="entry-row" data-admin-student-row data-entry>
    <button type="button" class="entry-person" data-open-student-detail="${esc(att.uid)}" data-post-id="${esc(post.id)}">
      <span class="entry-avatar" aria-hidden="true">${esc(initials)}</span>
      <span><b>${esc(att.studentName)}</b><small>${esc(att.email || att.studentId)}</small></span>
    </button>
    <div>${directory ? `<a class="entry-link" href="/admin/events/${esc(post.id)}?sport=1">${esc(sport)}</a>` : `<b>${esc(sport)}</b>`}<small>${esc(att.teamName || (post.participationType === "team" ? "Team" : "Solo"))}</small></div>
    <div>${esc([att.course,att.duration].filter(Boolean).join(" · ") || "Course not provided")}<small>${esc(att.college)}</small></div>
    <div><small>Applied ${esc(applied)}</small>
      <button type="button" class="entry-link" data-open-student-detail="${esc(att.uid)}" data-post-id="${esc(post.id)}">View profile →</button>
    </div>
    ${post.resultsFinalized ? "" : `<button type="button" class="entry-remove" data-remove-participant data-post-id="${esc(post.id)}"
      data-participant-uid="${esc(att.uid)}" data-participant-name="${esc(att.studentName)}">Remove</button>`}
  </article>`;
}

// Only mount the selected sport's page of applications. Keep controls intact on live updates.
function mountApplications(root: HTMLElement, posts: AdminPostRecord[], state: LiveDatabaseState, directory: boolean) {
  if (!root.querySelector("#entry-search")) {
    root.innerHTML = `
      <div class="entry-tools">
        <div><h2 id="roster-name"></h2><p id="roster-count" aria-live="polite"></p></div>
        <input id="entry-search" type="search" aria-label="Search students" placeholder="Name, student ID, college or team">
      </div>
      <div class="roster-options">
        <label id="event-choice">Event <select id="entry-event"></select></label>
        <label>Sort by <select id="entry-sort">
          <option value="name">Name A–Z</option><option value="reverse">Name Z–A</option>
          <option value="recent">Latest first</option><option value="oldest">Earliest first</option>
          <option value="team">Team</option><option value="course">Course</option><option value="college">College</option>
        </select></label>
        <label>Rows <select id="entry-limit"><option>25</option><option>50</option><option>100</option></select></label>
      </div>
      <div id="entry-rows"></div>
      <div id="entry-pages" class="roster-pages"></div>`;
  }
  const get = (id: string) => root.querySelector<HTMLElement>("#"+id)!;
  const input = get("entry-search") as HTMLInputElement;
  const event = get("entry-event") as HTMLSelectElement;
  const sort = get("entry-sort") as HTMLSelectElement;
  const limit = get("entry-limit") as HTMLSelectElement;
  const previous = event.value;
  get("event-choice").hidden = posts.length < 2;
  event.innerHTML = '<option value="">All events</option>' + posts.map(p =>
    `<option value="${esc(p.id)}">${esc(p.title)} · ${esc(indianDate(p.eventDate))}</option>`).join("");
  if (posts.some(p => p.id === previous)) event.value = previous;
  const name = resolveEventSportName(posts[0],state.sports);
  get("roster-name").textContent = name;
  const entries = posts.flatMap(p => (state.eventEnrollmentsByPost[p.id] || []).map(att => ({att,p})));
  const failed = posts.some(p => state.applicationErrors[p.id]);
  const waiting = posts.some(p => !state.eventEnrollmentsByPost[p.id]);
  const compare = new Intl.Collator("en-IN",{numeric:true,sensitivity:"base"}).compare;

  function draw(page = 1) {
    const query = input.value.trim().toLowerCase();
    const filtered = entries.filter(({att,p}) => (!event.value || event.value === p.id) &&
      [att.studentName,att.studentId,att.email,att.teamName,att.college,att.course,p.title].join(" ").toLowerCase().includes(query));
    filtered.sort(({att:a},{att:b}) => {
      const byName = compare(a.studentName,b.studentName);
      const recent = (b.createdAtMs || 0) - (a.createdAtMs || 0);
      switch (sort.value) {
        case "recent": return recent || byName;
        case "oldest": return -recent || byName;
        case "reverse": return -byName;
        case "team": return compare(a.teamName || "",b.teamName || "") || byName;
        case "college": return compare(a.college || "",b.college || "") || byName;
        case "course": return compare(a.course || "",b.course || "") || byName;
        default: return byName || recent;
      }
    });
    const n = new Set(filtered.map(row => row.att.uid)).size;
    get("roster-count").textContent = failed ? "Some applications could not load." : waiting ? "Loading applications…" :
      `${n} ${n === 1 ? "student" : "students"} · ${applicationsLabel(filtered.length)}`;
    const size = Number(limit.value);
    const pages = Math.max(1,Math.ceil(filtered.length/size));
    page = Math.min(Math.max(page,1),pages);
    root.dataset.page = String(page);
    const start = (page-1)*size;
    get("entry-rows").innerHTML = filtered.slice(start,start+size).map(({att,p}) =>
      renderParticipantRow(att,p,directory ? p.title : name,directory)).join("") ||
      `<p class="entry-empty">${failed || waiting ? "" : query || event.value ? "No matching students." : "No applications yet."}</p>`;
    const nav = get("entry-pages");
    nav.hidden = pages === 1;
    nav.innerHTML = `<button ${page===1?"disabled":""}>Previous</button>
      <span>${start+1}–${Math.min(start+size,filtered.length)} of ${filtered.length}</span>
      <button ${page===pages?"disabled":""}>Next</button>`;
    nav.querySelectorAll("button").forEach((btn,i) => btn.onclick = () => {
      draw(page+(i ? 1 : -1));
      root.scrollIntoView?.({block:"start"});
    });
  }
  input.oninput = () => draw();
  event.onchange = sort.onchange = limit.onchange = () => draw();
  draw(Number(root.dataset.page || 1));
}

/**
 * Purpose: Renders the Results & Scoring panel on `/admin/events/:id` according to the event's lifecycle stage:
 *   1. Already finalized -> read-only table of awarded `performanceHistory` points (1.0 base + 0.5 bonus).
 *   2. Not yet finished -> prompt with a "Mark Event as Finished" button.
 *   3. Finished but not finalized -> `#finalize-results-form` where admin picks standout bonus players and submits once.
 */
function renderResultsScoringSection(
  post: AdminPostRecord,
  effectiveStatus: EventStatus,
  participants: EventEnrollmentRecord[],
  teams: EventTeamRecord[],
  state: LiveDatabaseState
): string {
  if (post.resultsFinalized) {
    const records = state.performanceHistory.filter((r) => r.postId === post.id);
    const bonusCount = records.filter((r) => r.isBonusPlayer).length;

    return `
      <section class="surface-card rounded-2xl p-6 sm:p-7 space-y-5 border-t-2 border-t-[#15803D]">
        <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-[#E6E3DC]">
          <div>

            <h2 class="font-display text-3xl font-extrabold uppercase tracking-tight text-[#242424] mt-0.5 leading-none">
              Points Awarded
            </h2>
          </div>
          <span class="font-mono text-xs font-semibold text-[#15803D] tabular-nums">
            Locked · ${records.length} students · ${bonusCount} bonus
          </span>
        </div>

        ${
          post.resultSummary
            ? `<div class="rounded-xl border border-[#E6E3DC] bg-[#FAF9F6] px-4 py-3.5 text-sm text-[#242424]">
                <span class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#858585] block">Match Score / Result Summary</span>
                <p class="mt-1 font-semibold text-[#242424]">${esc(post.resultSummary)}</p>
              </div>`
            : ""
        }

        ${
          records.length > 0
            ? `<div class="overflow-x-auto">
                <table class="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr class="border-b border-[#E6E3DC] font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[#858585]">
                      <th class="py-2.5 pr-4">Participant</th>
                      ${post.participationType === "team" ? '<th class="py-2.5 px-4">Team</th>' : ""}
                      <th class="py-2.5 px-4 text-right">Base</th>
                      <th class="py-2.5 px-4 text-right">Bonus</th>
                      <th class="py-2.5 pl-4 text-right">Total Awarded</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-[#E6E3DC]">
                    ${records
                      .map(
                        (r) => `
                      <tr>
                        <td class="py-3 pr-4">
                          <button
                            type="button"
                            data-open-student-detail="${esc(r.studentUid)}"
                            data-post-id="${esc(post.id)}"
                            class="font-semibold text-[#242424] hover:text-[#3157E8] underline decoration-[#E6E3DC] underline-offset-4"
                          >
                            ${esc(r.studentName)}
                          </button>
                        </td>
                        ${
                          post.participationType === "team"
                            ? `<td class="py-3 px-4 text-[#858585]">${esc(r.teamName || "—")}</td>`
                            : ""
                        }
                        <td class="py-3 px-4 text-right font-mono tabular-nums text-[#858585]">${formatPoints(r.basePoints)}</td>
                        <td class="py-3 px-4 text-right font-mono tabular-nums ${
                          r.isBonusPlayer ? "text-[#FF7849] font-bold" : "text-[#858585]"
                        }">${r.isBonusPlayer ? `+${formatPoints(r.bonusPoints)}` : "—"}</td>
                        <td class="py-3 pl-4 text-right font-mono tabular-nums font-bold text-[#3157E8]">${formatPoints(r.totalPoints)} pts</td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
            : `<p class="text-sm text-[#858585]">Performance records are saved in student histories and the leaderboard.</p>`
        }
      </section>
    `;
  }

  if (effectiveStatus !== "Finished") {
    return `
      <section class="surface-lavender rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>

          <h2 class="font-display text-3xl font-extrabold uppercase tracking-tight text-[#242424] mt-0.5 leading-none">
            Results pending
          </h2>
          <p class="text-sm text-[#242424]/75 mt-1.5">
            Mark this event as <strong>Finished</strong> to finalize results, select top-performing players (+0.5 bonus), and award performance points (1.0 base / 1.5 total).
          </p>
        </div>
        <button
          type="button"
          data-set-event-status="${esc(post.id)}"
          data-status="Finished"
          class="rounded-lg bg-[#15803D] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#166534] transition-colors whitespace-nowrap shrink-0 min-h-[42px]"
        >
          Mark Event as Finished
        </button>
      </section>
    `;
  }

  const isTeamEvent = post.participationType === "team" || teams.length > 0;

  const renderBonusCheckboxRow = (att: EventEnrollmentRecord) => `
    <label class="flex items-center justify-between gap-3 rounded-xl border border-[#E6E3DC] bg-[#FAF9F6] px-4 py-3 cursor-pointer hover:border-[#3157E8] hover:bg-white transition-colors">
      <div class="flex items-center gap-3 min-w-0">
        <input
          type="checkbox"
          name="bonusPlayerUids"
          value="${esc(att.uid)}"
          data-bonus-checkbox="${esc(att.uid)}"
          class="h-4 w-4 rounded border-[#E6E3DC] text-[#3157E8] focus:ring-[#3157E8]"
        />
        <div class="min-w-0">
          <span class="block text-sm font-semibold text-[#242424] truncate">${esc(att.studentName)}</span>
          <span class="block text-xs text-[#858585] truncate">${esc(
            [att.teamName, att.college, att.course].filter(Boolean).join(" · ") || "Participating Student"
          )}</span>
        </div>
      </div>
      <span
        data-points-preview="${esc(att.uid)}"
        class="font-mono text-xs font-semibold text-[#242424] tabular-nums shrink-0"
      >
        1.0 pt
      </span>
    </label>
  `;

  let playersSelectionHtml = "";
  if (participants.length === 0) {
    playersSelectionHtml = `
      <div class="rounded-xl border border-[#E6E3DC] bg-[#FAF9F6] p-5 text-sm text-[#858585] text-center">
        No students enrolled in this event, so there are no participants to score.
      </div>
    `;
  } else if (isTeamEvent && teams.length > 0) {
    const assignedUids = new Set<string>();
    const teamGroups = teams
      .map((tm) => {
        const members = participants.filter((p) => p.teamId === tm.id);
        members.forEach((m) => assignedUids.add(m.uid));
        if (members.length === 0) return "";
        return `
          <div class="space-y-2">
            <p class="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[#858585]">
              ${esc(tm.name)} (${members.length} ${members.length === 1 ? "member" : "members"} · 1.0 base pt each)
            </p>
            <div class="space-y-2">
              ${members.map(renderBonusCheckboxRow).join("")}
            </div>
          </div>
        `;
      })
      .filter(Boolean);

    const unassigned = participants.filter((p) => !assignedUids.has(p.uid));
    if (unassigned.length > 0) {
      teamGroups.push(`
        <div class="space-y-2">
          <p class="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[#858585]">Other Participants</p>
          <div class="space-y-2">
            ${unassigned.map(renderBonusCheckboxRow).join("")}
          </div>
        </div>
      `);
    }
    playersSelectionHtml = teamGroups.join("");
  } else {
    playersSelectionHtml = `
      <div class="space-y-2">
        ${participants.map(renderBonusCheckboxRow).join("")}
      </div>
    `;
  }

  return `
    <section class="surface-card rounded-2xl p-6 sm:p-7 space-y-5 border-t-2 border-t-[#3157E8]">
      <div class="pb-4 border-b border-[#E6E3DC]">

        <h2 class="font-display text-3xl font-extrabold uppercase tracking-tight text-[#242424] mt-0.5 leading-none">
          Award Points
        </h2>
        <p class="text-sm text-[#858585] mt-1.5">
          Every participating student receives <strong class="text-[#242424]">1.0 base point</strong> automatically. Check standout players below to grant an additional <strong class="text-[#FF7849]">+0.5 bonus point (1.5 pts total)</strong>. Points can only be awarded once.
        </p>
      </div>

      <form id="finalize-results-form" data-post-id="${esc(post.id)}" class="space-y-5">
        <div>
          <label for="finalize-result-summary" class="block text-xs font-semibold text-[#242424] mb-1.5">
            Match Score / Result Summary (Optional)
          </label>
          <input
            id="finalize-result-summary"
            name="resultSummary"
            type="text"
            maxlength="300"
            placeholder="e.g. Team Alpha 74 – 68 Team Beta · Finals Completed"
            class="w-full rounded-lg border border-[#E6E3DC] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#242424] placeholder:text-[#858585] focus:bg-white focus:border-[#3157E8] focus:outline-none"
          />
        </div>

        <div class="space-y-4">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold text-[#242424]">
              Select players for bonus points
            </span>
            <span class="font-mono text-xs text-[#858585] tabular-nums">
              ${participants.length} total ${participants.length === 1 ? "participant" : "participants"}
            </span>
          </div>
          ${playersSelectionHtml}
        </div>

        <div class="pt-4 border-t border-[#E6E3DC] flex flex-wrap items-center justify-between gap-3">
          <p class="text-xs text-[#858585]">
            Saves points to each student's performance history and updates the leaderboard immediately.
          </p>
          <button
            type="submit"
            ${participants.length === 0 ? "disabled" : ""}
            class="rounded-lg bg-[#3157E8] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#2446C8] disabled:bg-[#E6E3DC] disabled:text-[#858585] disabled:cursor-not-allowed transition-colors min-h-[42px]"
          >
            Finalize Results &amp; Award Points
          </button>
        </div>
      </form>
    </section>
  `;
}

/**
 * Purpose: Hydrates `/admin/events/:id` (`#admin-event-details-root`) with complete event metadata, status switcher,
 * team-grouped or individual participant roster, and the results/scoring workflow.
 */
function renderAdminEventDetails(state: LiveDatabaseState): void {
  const pageEl = document.querySelector<HTMLElement>("[data-admin-event-details-page]");
  const root = document.getElementById("admin-event-details-root");
  if (!pageEl || !root) return;
  if (!state.isAdmin) {
    root.replaceChildren();
    return;
  }
  if (!state.hasLoadedPosts) return;

  const eventId = pageEl.dataset.eventId || "";
  const post = state.posts.find((p) => p.id === eventId);

  if (!post) {
    root.innerHTML = `
      <div class="surface-card rounded-2xl p-10 text-center space-y-3">
        <p class="font-display text-4xl font-extrabold uppercase tracking-tight text-[#242424]">Event Not Found</p>
        <p class="text-sm text-[#858585]">This event may have been deleted or does not exist.</p>
        <div class="pt-2">
          <a href="/admin" class="inline-flex items-center rounded-lg bg-[#3157E8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2446C8]">
            ← Back to Dashboard
          </a>
        </div>
      </div>
    `;
    return;
  }

  const group = eventMembersForView(post, state);
  const all = group.length > 1 && !new URLSearchParams(window.location.search).has("sport");
  const selection = all ? group : [post];
  const isMatch = post.id.startsWith("mat-");
  const match = state.matches.find(m => m.id === post.id);
  const sport = (p: AdminPostRecord) => resolveEventSportName(p, state.sports);
  const entries = (p: AdminPostRecord) => state.eventEnrollmentsByPost[p.id] || [];
  const teams = state.teamsByPost[post.id] || [];
  const status = groupStatus(selection);
  const total = group.reduce((count,p) => count + entries(p).length,0);
  const previousRoster = root.querySelector<HTMLElement>("#event-roster");
  const oldInput = previousRoster?.querySelector<HTMLInputElement>("#entry-search");
  const focused = oldInput && document.activeElement === oldInput;
  const cursor = oldInput?.selectionStart;
  const openPanels = new Set(Array.from(root.querySelectorAll("details[open]"), el => el.id));
  const score = match && match.homeScore != null && match.awayScore != null
    ? `<b>${match.homeScore} – ${match.awayScore}</b>` : "";
  const controls = isMatch
    ? `<div class="flex gap-4 py-2 text-xs font-semibold">
        ${match && match.status !== "Completed" ? `<button type="button" class="entry-link" data-record-result='${esc(JSON.stringify(match))}'>Add score</button>` : score}
        <button type="button" class="entry-remove" data-delete-post="${esc(post.id)}" data-post-title="${esc(post.title)}" data-redirect-after="/admin">Delete match</button>
      </div>`
    : eventActions(post, all ? "event" : group.length > 1 ? "sport" : "single");

  root.innerHTML = `
    <header class="entries-heading">
      <div>
        <span class="fixture-status" data-stage="${status}">${status}</span>
        <h1>${esc(post.title)}</h1>
        <p>${esc(schedule(post))}</p>
      </div>
      ${controls}
    </header>
    ${group.length > 1 ? `<nav class="sport-tabs" aria-label="Filter by sport">
      <a href="/admin/events/${esc(group[0].id)}" ${all ? 'aria-current="page"' : ""}>Overview <b>${total}</b></a>
      ${group.map(p => `<a href="/admin/events/${esc(p.id)}?sport=1" ${!all && post.id===p.id ? 'aria-current="page"' : ""}>${esc(sport(p))} <b>${entries(p).length}</b></a>`).join("")}
    </nav>` : ""}
    ${all ? '<p class="text-sm text-slate-600">Select a sport to view its students.</p>' : '<section class="entry-panel" id="event-roster"></section>'}
    <details class="entry-panel entry-info" id="entry-info" ${openPanels.has("entry-info") ? "open" : ""}>
      <summary>${isMatch ? "Match" : "Event"} details</summary>
      <p class="whitespace-pre-line">${esc(post.body)}</p>
      ${selection.map(p => `<div class="entry-facts">
        <b>${esc(sport(p))} · ${p.participationType === "team" ? "Team" : "Solo"}</b>
        <p>${esc(schedule(p))}</p><p>Eligibility: ${esc(p.criteria)}</p>
        ${p.registrationDeadline ? `<p>Last date to apply: ${esc(indianDate(p.registrationDeadline))}</p>` : ""}
        ${(state.teamsByPost[p.id] || []).map(t => `<p>${esc(t.name)} · ${t.enrolledCount}/${t.maxCapacity} players</p>`).join("")}
      </div>`).join("")}
      ${!all && !isMatch && !post.resultsFinalized ? `<div class="sport-tabs">${(["Upcoming","Ongoing","Finished"] as EventStatus[]).map(s =>
        `<button type="button" data-set-event-status="${esc(post.id)}" data-status="${s}" ${status===s?'disabled aria-current="page"':""}>${s}</button>`).join("")}</div>` : ""}
    </details>
    ${all ? "" : `<details id="entry-results" class="entry-panel entry-info" ${openPanels.has("entry-results") ? "open" : ""}>
      <summary>Results and points</summary>
      ${renderResultsScoringSection(post,status,entries(post),teams,state)}
    </details>`}`;
  if (!all) {
    const panel = root.querySelector<HTMLElement>("#event-roster")!;
    if (previousRoster) panel.replaceWith(previousRoster);
    mountApplications(previousRoster || panel,selection,state,false);
    if (focused) {
      oldInput.focus({preventScroll:true});
      oldInput.setSelectionRange(cursor ?? 0,cursor ?? 0);
    }
  }
}

// ==========================================
// 4. STUDENT DASHBOARD (/student)
// ==========================================

function studentApplications(state: LiveDatabaseState) {
  return state.posts.filter(p => state.myEventEnrollments[p.id] &&
    state.myEnrollmentDetails[p.id]?.uid === state.currentUserUid);
}

function renderStudentDashboard(state: LiveDatabaseState): void {
  const summary = document.getElementById("personal-summary");
  const list = document.getElementById("personal-list");
  const uid = state.currentUserUid;
  if (!summary || !list) return;
  if (!uid || state.isAdmin) {
    summary.replaceChildren();
    list.replaceChildren();
    document.getElementById("performance-log-list")?.replaceChildren();
    return;
  }
  const applied = studentApplications(state);
  const sports = new Set(applied.map(p => resolveEventSportName(p, state.sports).trim().toLowerCase()));
  const history = state.performanceHistory.filter(r => r.studentUid === uid);
  const points = state.leaderboard.find(r => r.uid === uid)?.totalPoints ??
    history.reduce((sum, record) => sum + record.totalPoints, 0);
  const results = new Map<string, {name: string; sport: string; date: string; score: string; points?: number}>();
  for (const r of history) {
    results.set(r.postId, { name:r.eventName, sport:r.sportName, date:r.eventDate || "",
      score:r.matchScore || "", points:r.totalPoints });
  }
  const matches = new Map(state.matches.map(m => [m.id, m]));
  for (const p of applied) {
    const match = matches.get(p.id);
    const score = match?.status === "Completed" && match.homeScore != null && match.awayScore != null
      ? [match.homeTeam, match.homeScore, "–", match.awayScore, match.awayTeam].join(" ") : "";
    if (score || p.resultsFinalized) {
      const award = results.get(p.id);
      results.set(p.id, {name:p.title, sport:resolveEventSportName(p,state.sports), date:p.eventDate || "",
        score:score || award?.score || p.resultSummary || "", points:award?.points});
    }
  }
  const failed = state.posts.some(p => state.applicationErrors[p.id]);
  const loading = failed || !state.hasLoadedPosts || state.posts.some(p => state.myEventEnrollments[p.id] === undefined);
  const resultsLoading = loading || !state.hasLoadedPerformance || !state.hasLoadedMatches;
  const stats = [
    ["Events applied for", loading ? "—" : groupSports(applied).length],
    ["Sports applied for", loading ? "—" : sports.size],
    ["Results", resultsLoading ? "—" : results.size],
    ["Points", state.hasLoadedPerformance || state.hasLoadedLeaderboard ? formatPoints(points) : "—"]
  ];
  summary.innerHTML = stats.map(([label,number]) => `<div><span>${label}</span><b>${number}</b></div>`).join("");
  if (failed) summary.insertAdjacentHTML("beforeend", '<p class="col-span-full text-sm">Some applications could not load. Please refresh.</p>');
  const buttons = document.querySelectorAll<HTMLButtonElement>("[data-personal-view]");
  const show = (view: string) => {
    buttons.forEach(btn => btn.setAttribute("aria-pressed", String(btn.dataset.personalView === view)));
    if (view === "results") {
      list.innerHTML = [...results.values()].sort((a,b) => b.date.localeCompare(a.date)).map(r => `
        <article class="personal-row">
          <div><h2>${esc(r.name)}</h2><p>${esc(r.sport)} · ${esc(indianDate(r.date))}</p>
            ${r.score ? `<strong>${esc(r.score)}</strong>` : ""}</div>
          <span class="personal-pill">${r.points == null ? "Final score" : "+" + formatPoints(r.points) + " pts"}</span>
        </article>`).join("") || `<p class="entry-empty">${resultsLoading ? "Loading results…" : "Your scores and points will appear here when published."}</p>`;
      return;
    }
    const order = { Ongoing:0, Upcoming:1, Finished:2 };
    const registered = applied.map(p => ({p, status:computeEffectiveEventStatus(p)}));
    registered.sort((a,b) => order[a.status] - order[b.status] ||
      (a.status === "Finished" ? -1 : 1) * (a.p.eventDate || "").localeCompare(b.p.eventDate || ""));
    list.innerHTML = registered.map(({p,status}) => {
      const team = state.myEnrollmentDetails[p.id]?.teamName;
      const label = results.has(p.id) ? "Result published" : status === "Finished" ? "Result pending" : status;
      return `<article class="personal-row">
        <div><h2>${esc(p.title)}</h2>
          <strong>${esc(resolveEventSportName(p,state.sports))}${team ? " · " + esc(team) : ""}</strong>
          <p>${esc(schedule(p))}</p>
        </div>
        <div class="personal-actions"><span class="personal-pill" data-status="${status}">${label}</span>
          ${status==="Upcoming" && !results.has(p.id) ? `<button type="button" data-event-withdraw-btn data-post-id="${esc(p.id)}"
            data-post-title="${esc(p.title + " · " + p.sportName)}">Withdraw</button>` : ""}
        </div>
      </article>`;
    }).join("") || `<p class="entry-empty">${loading ? "Loading applications…" : "You haven’t applied for any events yet."}</p>`;
  };
  buttons.forEach(btn => btn.onclick = () => show(btn.dataset.personalView!));
  show(document.querySelector<HTMLButtonElement>('[data-personal-view][aria-pressed="true"]')?.dataset.personalView || "applications");

  const practiceLogCountEl = document.getElementById("practice-log-count");
  if (practiceLogCountEl) {
    const n = state.personalPracticeLogs.length;
    practiceLogCountEl.textContent = `${n} ${n === 1 ? "log" : "logs"}`;
  }

  // Render Personal Practice Sessions
  const logListEl = document.getElementById("performance-log-list");
  if (logListEl) {
    if (!state.hasLoadedPracticeLogs) {
      logListEl.innerHTML = `
        <p class="text-sm text-[#858585] py-3">Loading your practice logs...</p>
      `;
    } else if (state.personalPracticeLogs.length === 0) {
      logListEl.innerHTML = `
        <div class="rounded-xl bg-[#FAF9F6] border border-[#E6E3DC] p-5 text-center">
          <p class="font-display text-2xl font-extrabold uppercase tracking-tight text-[#242424]">No Practice Sessions Yet</p>
          <p class="text-xs text-[#858585] mt-1">Record your first workout, drill, or timed split above.</p>
        </div>
      `;
    } else {
      logListEl.innerHTML = state.personalPracticeLogs
        .map((log) => {
          const searchStr = `${log.metric} ${log.sport} ${log.value} ${log.note} ${log.date}`.toLowerCase();
          return `
            <article data-practice-log-row data-search="${esc(searchStr)}" class="rounded-xl border border-[#E6E3DC] bg-[#FAF9F6] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em]">
                  ${log.sport ? `<span class="font-bold text-[#FF7849]">${esc(log.sport)}</span><span class="text-[#C8C3B8]">·</span>` : ""}
                  <span class="text-[#858585] tabular-nums">${esc(log.date)}</span>
                </div>
                <p class="text-sm font-bold text-[#242424]">
                  ${esc(log.metric)}
                  <span class="ml-2 font-mono text-[#3157E8] font-bold tabular-nums">${esc(log.value)}</span>
                </p>
                ${log.note ? `<p class="text-xs text-[#858585]">${esc(log.note)}</p>` : ""}
              </div>

              <div class="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-edit-practice-log='${esc(JSON.stringify(log))}'
                  class="rounded-lg border border-[#E6E3DC] bg-white px-3 py-1.5 text-xs font-semibold text-[#242424] hover:border-[#242424] transition-colors min-h-[34px]"
                >
                  Edit
                </button>
                <button
                  type="button"
                  data-delete-practice-log="${esc(log.id)}"
                  data-log-metric="${esc(log.metric)}"
                  class="rounded-lg border border-[#DC2626]/30 bg-white px-3 py-1.5 text-xs font-semibold text-[#DC2626] hover:bg-[#FEF2F2] transition-colors min-h-[34px]"
                >
                  Delete
                </button>
              </div>
            </article>
          `;
        })
        .join("");
    }
  }

  window.dispatchEvent(new CustomEvent("track:reapply-filters"));
}

// ==========================================
// 5. STUDENT PROFILE (/student/profile)
// ==========================================

/**
 * Purpose: Updates the summary KPIs (points, joined events count, personal practice logs preview) on `/student/profile`.
 */
function renderStudentProfileSummary(state: LiveDatabaseState): void {
  const myUid = state.currentUserUid;
  const myLeaderboard = myUid ? state.leaderboard.find((l) => l.uid === myUid) : undefined;
  const myHistory = myUid ? state.performanceHistory.filter((r) => r.studentUid === myUid) : [];
  const totalPoints = myLeaderboard
    ? myLeaderboard.totalPoints
    : myHistory.reduce((s, r) => s + r.totalPoints, 0);

  const ptsEl = document.getElementById("prof-summary-points");
  if (ptsEl) ptsEl.textContent = formatPoints(totalPoints);

  const evCountEl = document.getElementById("prof-summary-events-count");
  if (evCountEl) {
    const enrolledCount = groupSports(studentApplications(state)).length;
    evCountEl.textContent = String(enrolledCount);
  }

  const logsCountEl = document.getElementById("prof-summary-logs-count");
  if (logsCountEl) logsCountEl.textContent = String(state.personalPracticeLogs.length);

  const logsBox = document.getElementById("prof-summary-logs");
  if (logsBox) {
    if (state.personalPracticeLogs.length === 0) {
      logsBox.innerHTML = `<p class="text-xs text-[#858585]">No personal practice logs recorded yet.</p>`;
    } else {
      logsBox.innerHTML = state.personalPracticeLogs
        .slice(0, 6)
        .map(
          (log) => `
          <div class="flex items-center justify-between gap-3 rounded-xl border border-[#E6E3DC] bg-[#FAF9F6] px-3.5 py-2.5 text-xs">
            <div class="min-w-0">
              <p class="font-semibold text-[#242424] truncate">${esc(log.metric)}</p>
              <p class="text-[#858585] truncate">${esc([log.sport, log.date].filter(Boolean).join(" · "))}</p>
            </div>
            <span class="font-mono font-bold text-[#3157E8] tabular-nums shrink-0">${esc(log.value)}</span>
          </div>`
        )
        .join("");
    }
  }
}

// ==========================================
// 6. ADMIN SUB-PAGES
// ==========================================

/**
 * Purpose: Renders the filterable list of all admin-created events/tryouts on `/admin/postings`.
 */
function renderAdminPostingsPage(state: LiveDatabaseState): void {
  const list =
    document.getElementById("admin-postings-list") ||
    document.getElementById("admin-posts-list");
  if (!list || !state.hasLoadedPosts) return;

  if (state.posts.length === 0) {
    list.innerHTML = `
      <div class="surface-card rounded-2xl p-10 text-center text-sm text-[#858585]">
        No events posted yet. Click "+ Post New Event" to create one.
      </div>
    `;
  } else {
    list.className = "fixture-grid";
    list.innerHTML = groupSports(state.posts).map(group => eventCard(group, state, state.matches.find(m => m.id === group[0].id))).join("");
  }

  window.dispatchEvent(new CustomEvent("track:reapply-filters"));
}

function renderAdminStudentsPage(state: LiveDatabaseState): void {
  const root = document.getElementById("sport-directory");
  if (!root) return;
  if (!state.isAdmin || !state.hasLoadedPosts) {
    root.replaceChildren();
    delete root.dataset.selected;
    return;
  }
  const groups = new Map<string, AdminPostRecord[]>();
  for (const p of state.posts) {
    const key = resolveEventSportName(p,state.sports).trim().toLowerCase();
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(p);
  }
  const selection = groups.get(root.dataset.selected || "");
  if (selection) {
    if (!root.querySelector("#sport-roster")) {
      root.innerHTML = `<button type="button" class="entry-link mb-3">← All sports</button>
        <section id="sport-roster" class="entry-panel"></section>`;
    }
    root.querySelector("button")!.onclick = () => {
      const key = root.dataset.selected;
      delete root.dataset.selected;
      renderAdminStudentsPage(state);
      Array.from(root.querySelectorAll<HTMLButtonElement>("[data-sport-key]")).find(b => b.dataset.sportKey === key)?.focus();
    };
    mountApplications(root.querySelector("#sport-roster")!,selection,state,true);
    return;
  }
  delete root.dataset.selected;
  root.innerHTML = groups.size ? `<div class="sport-choices">${[...groups].sort(([a],[b]) => a.localeCompare(b,"en-IN")).map(([key,posts]) => {
    const people = new Set(posts.flatMap(p => (state.eventEnrollmentsByPost[p.id] || []).map(a => a.uid)));
    const count = posts.some(p => state.applicationErrors[p.id]) ? "Count unavailable" :
      posts.some(p => !state.eventEnrollmentsByPost[p.id]) ? "Loading…" : `${people.size} ${people.size === 1 ? "student" : "students"}`;
    return `<button type="button" data-sport-key="${esc(key)}">
      <span><b>${esc(resolveEventSportName(posts[0],state.sports))}</b><small>${count}</small></span>
      <span aria-hidden="true">→</span></button>`;
  }).join("")}</div>` : '<p class="entry-empty">No sports posted yet.</p>';
  root.querySelectorAll<HTMLButtonElement>("[data-sport-key]").forEach(btn => btn.onclick = () => {
    root.dataset.selected = btn.dataset.sportKey;
    renderAdminStudentsPage(state);
    root.querySelector("button")?.focus();
  });
}

/**
 * Purpose: Hydrates `/admin/sports-matches` with tables for upcoming and finished matches.
 */
function renderAdminSportsMatches(state: LiveDatabaseState): void {
  const fixturesBody = document.getElementById("admin-fixtures-tbody");
  const resultsBody = document.getElementById("admin-results-tbody");

  const fixturesHeading = document.getElementById("admin-fixtures-heading");
  const resultsHeading = document.getElementById("admin-results-heading");

  if (state.hasLoadedMatches && (fixturesBody || resultsBody)) {
    const upcoming = state.matches.filter((m) => !matchFinished(m, state));
    const completed = state.matches.filter((m) => matchFinished(m, state));

    if (fixturesHeading) fixturesHeading.textContent = `Upcoming Matches (${upcoming.length})`;
    if (resultsHeading) resultsHeading.textContent = `Finished Matches (${completed.length})`;

    if (fixturesBody) {
      fixturesBody.innerHTML =
        upcoming.length === 0
          ? `<tr><td colspan="6" class="py-8 px-5 text-center text-[#858585]">No upcoming matches yet.</td></tr>`
          : upcoming
              .map(
                (m) => `
              <tr class="hover:bg-[#FAF9F6] transition-colors">
                <td class="py-3.5 px-5">
                  ${state.posts.some(p => p.id === m.id) ? `<a href="/admin/events/${esc(m.id)}" class="font-semibold text-[#3157E8] hover:underline">${esc(m.title)} →</a>` : esc(m.title)}
                  ${m.round ? `<p class="text-xs text-[#858585]">${esc(m.round)}</p>` : ""}
                </td>
                <td class="py-3.5 px-5 text-xs font-semibold text-[#3157E8]">${esc(getSportName(state.sports, m.sportId))}</td>
                <td class="py-3.5 px-5 font-mono text-xs text-[#242424] tabular-nums">${esc(m.date)} · ${esc(m.time)}</td>
                <td class="py-3.5 px-5 text-xs text-[#858585]">${esc(m.venue)}</td>
                <td class="py-3.5 px-5 font-mono text-xs font-bold uppercase text-[#FF7849]">${esc(m.status)}</td>
                <td class="py-3.5 px-5 text-right whitespace-nowrap space-x-2">
                  <button type="button" data-record-result='${esc(JSON.stringify(m))}' class="rounded-lg bg-[#3157E8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2446C8]">Record Score</button>
                  <button type="button" data-delete-match="${esc(m.id)}" data-match-title="${esc(m.title)}" class="rounded-lg border border-[#DC2626]/30 bg-white px-3 py-1.5 text-xs font-semibold text-[#DC2626] hover:bg-[#FEF2F2]">Delete</button>
                </td>
              </tr>`
              )
              .join("");
    }

    if (resultsBody) {
      resultsBody.innerHTML =
        completed.length === 0
          ? `<tr><td colspan="6" class="py-8 px-5 text-center text-[#858585]">No finished matches yet.</td></tr>`
          : completed
              .map(
                (m) => `
              <tr class="hover:bg-[#FAF9F6] transition-colors">
                <td class="py-3.5 px-5">
                  ${state.posts.some(p => p.id === m.id) ? `<a href="/admin/events/${esc(m.id)}" class="font-semibold text-[#3157E8] hover:underline">${esc(m.title)} →</a>` : esc(m.title)}
                  ${m.round ? `<p class="text-xs text-[#858585]">${esc(m.round)}</p>` : ""}
                </td>
                <td class="py-3.5 px-5 text-xs font-semibold text-[#3157E8]">${esc(getSportName(state.sports, m.sportId))}</td>
                <td class="py-3.5 px-5 font-mono text-xs text-[#858585] tabular-nums">${esc(m.date)}</td>
                <td class="py-3.5 px-5 text-xs font-medium text-[#242424]">${esc(m.mvp || "—")}</td>
                <td class="py-3.5 px-5 text-right font-mono text-sm font-bold text-[#15803D] tabular-nums">${
                  m.homeScore !== null && m.awayScore !== null ? `${m.homeScore} – ${m.awayScore}` : "—"
                }</td>
                <td class="py-3.5 px-5 text-right whitespace-nowrap">
                  ${m.status !== "Completed" ? `<button type="button" data-record-result='${esc(JSON.stringify(m))}' class="mr-3 text-xs text-[#3157E8]">Record score</button>` : ""}
                  <button type="button" data-delete-match="${esc(m.id)}" data-match-title="${esc(m.title)}" class="rounded-lg border border-[#DC2626]/30 bg-white px-3 py-1.5 text-xs font-semibold text-[#DC2626] hover:bg-[#FEF2F2]">Delete</button>
                </td>
              </tr>`
              )
              .join("");
    }
  }
}

// ==========================================
// DISPATCHER
// ==========================================

/**
 * Purpose: Routes each Firestore state update to the page-specific renderer matching `window.location.pathname`.
 * When/Where Called: Invoked automatically by `subscribeLiveState()` inside `initLiveRenderer()`.
 */
export function renderLivePage(state: LiveDatabaseState): void {
  const path = window.location.pathname;
  if (path === "/" && state.isAuthenticated && !state.isAdmin && document.getElementById("home-posts-list")) {
    document.getElementById("events")?.setAttribute("hidden", "");
    document.getElementById("hero-featured-event")?.replaceChildren();
    document.querySelectorAll<HTMLAnchorElement>('a[href="#events"]').forEach(link => link.href = "/sports");
    return;
  }
  if (path.startsWith("/admin")) {
    const posts = state.posts.filter(p => p.authorUid === state.currentUserUid);
    const matches = state.matches.filter(m => !state.posts.some(p => p.id === m.id && p.authorUid !== state.currentUserUid));
    state = { ...state, posts, matches };
  }
  if (path === "/" || path === "/sports") {
    // Retire the old listing from public surfaces only, preserving student history.
    const posts = state.posts.filter(p => !(
      !p.id.startsWith("event-") && !p.id.startsWith("mat-") &&
      p.eventDate === "2026-11-24" && p.title.trim().toLowerCase() === "tarang"
    ));
    renderHomePage({ ...state, posts });
  } else if (path === "/student") {
    renderStudentDashboard(state);
  } else if (path === "/student/profile") {
    renderStudentProfileSummary(state);
  } else if (path === "/admin") {
    renderAdminDashboard(state);
  } else if (path.startsWith("/admin/events/")) {
    renderAdminEventDetails(state);
  } else if (path === "/admin/postings" || path === "/admin/sports-matches") {
    renderAdminSportsMatches(state);
    renderAdminPostingsPage(state);
  } else if (path === "/admin/students") {
    renderAdminStudentsPage(state);

  }
}

/**
 * Purpose: Connects `renderLivePage` to `realtime-db.ts` so every Firestore snapshot triggers an automatic DOM update.
 * When/Where Called: Called once on startup by `src/client/auth.ts`.
 */
export function initLiveRenderer(): void {
  subscribeLiveState((state) => {
    renderLivePage(state);
  });
}
