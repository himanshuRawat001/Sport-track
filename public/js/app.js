/**
 * ============================================================================
 * FILE SUMMARY: /public/js/app.js
 * ============================================================================
 * 1. File Name & Purpose:
 *    - /public/js/app.js — Global Browser UI Controller (Vanilla JavaScript).
 *    - Loaded on every page via /views/partials/footer.ejs to handle modals,
 *      toast notifications, confirmation dialogs, dynamic search/category
 *      filters, the Admin Team Builder, Team Enrollment modal, Student Detail
 *      panel, and form submissions.
 *
 * 2. Responsibilities:
 *    - Manages toast alerts (`showToast`) and promise-based confirmation modals
 *      (`openConfirmDialog`) instead of native browser `alert()` / `confirm()`.
 *    - Provides client-side filtering for events, sports, students, admin
 *      postings, and student personal practice logs.
 *    - Dynamically builds/edits team rows inside the Admin Event Form modal.
 *    - Opens and populates modals (Event Details, Team Enrollment, Sport Roster,
 *      Student Detail & History, Admin CRUD modals).
 *    - Uses global Event Delegation (`document.addEventListener("click", ...)`
 *      and `"submit"`) so dynamically re-rendered DOM elements from
 *      `/src/client/live-render.ts` automatically work without re-binding listeners.
 *    - Bridges user actions directly to Firestore CRUD operations exposed on
 *      `window.TrackDB` (defined in `/src/client/realtime-db.ts`).
 *
 * 3. Important Functions & Features:
 *    - Utilities: `showToast`, `formatError`, `escHtml`, `formatPoints`,
 *      `openModal`, `closeModal`, `setActiveFilterBtn`, `openConfirmDialog`.
 *    - Team Builder: `createTeamRowEl`, `syncTeamCountInput`, `setTeamRowsFromData`,
 *      `toggleTeamBuilderVisibility`, `collectTeamsFromForm`.
 *    - Modals & Panels: `openPostModalForCreate`, `openPostModalForEdit`,
 *      `renderTeamEnrollModalList`, `openTeamEnrollModal`, `openStudentDetailPanel`.
 *    - Filters: `filterHomeEvents`, `filterAdminStudents`,
 *      `filterAdminPosts`, `filterPracticeLogs`.
 *    - Form Handlers: Team enrollment, Event result finalization, Event create/edit,
 *      Personal practice log, Admin Student/Match/Result CRUD forms.
 *
 * 4. Connected Files:
 *    - Loaded by: `/views/partials/footer.ejs` (on every EJS page).
 *    - Reads/writes data via: `window.TrackDB` (`/src/client/realtime-db.ts`,
 *      bundled inside `/public/js/firebase-auth.js`).
 *    - Interacts with HTML IDs/attributes rendered in `/views/partials/modal-and-toast.ejs`,
 *      `/views/partials/admin-event-form-modal.ejs`, `/views/partials/admin-match-form-modal.ejs`,
 *      and live DOM injected by `/src/client/live-render.ts`.
 *    - Listens for custom browser events `"track:live-state-updated"` and
 *      `"track:reapply-filters"` dispatched by `/src/client/live-render.ts`.
 *
 * 5. Data Flow (In & Out):
 *    - Input: User clicks, typing in search inputs, form submissions (`FormData`),
 *      custom DOM events, and live Firestore state from `window.TrackDB.getState()`.
 *    - Output: DOM class/content updates (show/hide cards, modal HTML injection,
 *      toast banners) and asynchronous calls to `window.TrackDB.*` methods.
 *
 * 6. Position in Overall Application Flow:
 *    - Acts as the interactive Presentation/UI Behavior layer in the browser,
 *      sitting between the HTML/EJS DOM and the `window.TrackDB` Firestore layer.
 *
 * 7. Simple Beginner Explanation:
 *    - While `/src/client/live-render.ts` draws live database lists onto the
 *      screen, `/public/js/app.js` makes all the buttons, search bars, pop-up
 *      windows (modals), and forms actually respond when you click or submit them.
 * ============================================================================
 */

/* IIFE (Immediately Invoked Function Expression): wraps all variables and
   functions in a private scope so they do not pollute the global `window` object.
   `"use strict"` catches common JavaScript mistakes such as undeclared variables. */
(function () {
  "use strict";

  // References to the floating toast notification banner rendered in modal-and-toast.ejs
  const toastEl = document.getElementById("track-toast");
  const toastMsgEl = document.getElementById("track-toast-message");
  const toastCloseBtn = document.getElementById("track-toast-close");
  let toastTimer = null;

  /**
   * Displays a temporary floating notification banner (toast) at the bottom-right.
   *
   * @param {string} message - Plain text feedback to show the user.
   * @returns {void}
   *
   * Step-by-step:
   * 1. Exits safely if toast elements are missing from the page.
   * 2. Updates `textContent` (safe against HTML injection) and removes `hidden`.
   * 3. Clears any previous auto-hide timer and hides the toast after 3.8 seconds.
   */
  function showToast(message) {
    if (!toastEl || !toastMsgEl) return;
    toastMsgEl.textContent = message;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add("hidden");
    }, 3800);
  }

  /**
   * Converts raw JavaScript or Firestore JSON error strings into friendly UI messages.
   *
   * @param {unknown} err - Caught error object from an `async` / `await` call.
   * @returns {string} Human-readable error message.
   */
  function formatError(err) {
    const raw = err && err.message ? String(err.message) : "Something went wrong. Please try again.";
    // Some Firebase wrappers serialize errors as JSON strings containing `"error"`.
    if (raw.startsWith("{") && raw.includes('"error"')) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed.error && String(parsed.error).includes("Missing or insufficient permissions")) {
          return "Permission denied. Please sign in with the right account.";
        }
        return parsed.error || "Could not save changes.";
      } catch {
        return "Could not save changes.";
      }
    }
    return raw;
  }

  /**
   * Escapes special HTML characters (`&`, `<`, `>`, `"`, `'`) to prevent XSS
   * (Cross-Site Scripting) before inserting user-supplied strings into `innerHTML`.
   *
   * @param {unknown} value - Untrusted or dynamic text.
   * @returns {string} HTML-safe string.
   */
  function escHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /**
   * Formats performance points consistently (e.g., whole integers display as `2.0`).
   *
   * @param {number|string} pts - Raw point total.
   * @returns {string} Formatted numeric string.
   */
  function formatPoints(pts) {
    const n = Number(pts) || 0;
    return Number.isInteger(n) ? `${n.toFixed(1)}` : `${n}`;
  }

  /**
   * Shows a Tailwind modal backdrop by removing `hidden` and adding `flex` centering.
   *
   * @param {HTMLElement|null} el - Modal root container element.
   */
  function openModal(el) {
    if (!el) return;
    el.classList.remove("hidden");
    el.classList.add("flex");
  }

  /**
   * Hides a Tailwind modal backdrop by adding `hidden` and removing `flex`.
   *
   * @param {HTMLElement|null} el - Modal root container element.
   */
  function closeModal(el) {
    if (!el) return;
    el.classList.add("hidden");
    el.classList.remove("flex");
  }

  /**
   * Updates CSS utility classes across a group of filter/tab buttons so the
   * currently clicked button appears highlighted in Royal Blue (`#3157E8`).
   *
   * @param {HTMLElement[]} buttons - Array of filter button elements in the group.
   * @param {HTMLElement} activeBtn - The button currently selected.
   */
  function setActiveFilterBtn(buttons, activeBtn) {
    buttons.forEach((b) => {
      const isActive = b === activeBtn;
      b.classList.toggle("bg-[#3157E8]", isActive);
      b.classList.toggle("text-white", isActive);
      b.classList.toggle("font-semibold", isActive);
      b.classList.toggle("text-[#858585]", !isActive);
      b.classList.toggle("font-medium", !isActive);
    });
  }

  if (toastCloseBtn) {
    toastCloseBtn.addEventListener("click", () => {
      toastEl.classList.add("hidden");
    });
  }

  // Confirmation Dialog (non-blocking Promise replacement for browser confirm())
  const confirmModal = document.getElementById("track-confirm-modal");
  const confirmMessageEl = document.getElementById("confirm-message");
  const confirmAcceptBtn = document.getElementById("confirm-accept");
  const confirmCancelBtn = document.getElementById("confirm-cancel");
  // Stores the `resolve` callback of the active Promise until the user clicks Confirm or Cancel
  let confirmResolve = null;

  /**
   * Opens a custom styled confirmation modal and returns a Promise<boolean>.
   * Callers `await openConfirmDialog("...")` to pause execution until the user decides.
   *
   * @param {string} message - Question/warning shown inside the confirmation modal.
   * @returns {Promise<boolean>} Resolves `true` if confirmed, `false` if cancelled.
   */
  function openConfirmDialog(message) {
    return new Promise((resolve) => {
      if (!confirmModal || !confirmMessageEl) {
        resolve(false);
        return;
      }
      confirmResolve = resolve;
      confirmMessageEl.textContent = message;
      openModal(confirmModal);
      if (confirmAcceptBtn) confirmAcceptBtn.focus();
    });
  }

  /**
   * Closes the confirmation modal and resolves the pending Promise with `result`.
   *
   * @param {boolean} result - User choice (`true` = Confirm, `false` = Cancel/Escape).
   */
  function closeConfirmDialog(result) {
    closeModal(confirmModal);
    if (confirmResolve) {
      confirmResolve(result);
      confirmResolve = null;
    }
  }

  if (confirmCancelBtn) {
    confirmCancelBtn.addEventListener("click", () => closeConfirmDialog(false));
  }
  if (confirmAcceptBtn) {
    confirmAcceptBtn.addEventListener("click", () => closeConfirmDialog(true));
  }

  // Mobile Menu & Workspace Drawer toggles (small screen navigation)
  const mobileMenuToggle = document.querySelector("[data-mobile-menu-toggle]");
  const publicMobileNav = document.getElementById("public-mobile-nav");
  if (mobileMenuToggle && publicMobileNav) {
    mobileMenuToggle.addEventListener("click", () => {
      const expanded = mobileMenuToggle.getAttribute("aria-expanded") === "true";
      mobileMenuToggle.setAttribute("aria-expanded", String(!expanded));
      publicMobileNav.classList.toggle("hidden");
    });
  }

  const drawerToggle = document.querySelector("[data-workspace-drawer-toggle]");
  const workspaceDrawer = document.getElementById("workspace-mobile-drawer");
  if (drawerToggle && workspaceDrawer) {
    drawerToggle.addEventListener("click", () => {
      workspaceDrawer.classList.toggle("hidden");
    });
  }

  // Student Switcher
  document.addEventListener("change", (event) => {
    const selectEl = event.target instanceof Element ? event.target.closest("[data-student-switcher]") : null;
    if (!selectEl || !selectEl.value) return;
    const url = new URL(window.location.href);
    const paramName = window.location.pathname.includes("/profile") ? "id" : "studentId";
    url.searchParams.set(paramName, selectEl.value);
    window.location.href = url.toString();
  });

  // DOM references for every modal and form rendered across public, student, and admin views

  const studentModal = document.getElementById("admin-student-modal");
  const studentModalTitle = document.getElementById("student-modal-title");
  const studentForm = document.getElementById("admin-student-form");


  const matchModal = document.getElementById("admin-match-modal");
  const matchForm = document.getElementById("admin-match-form");

  const resultModal = document.getElementById("admin-result-modal");
  const resultForm = document.getElementById("admin-result-form");

  const postModal = document.getElementById("admin-post-modal");
  const postModalTitle =
    document.getElementById("admin-post-modal-title") || document.getElementById("post-modal-title");
  const postForm = document.getElementById("admin-post-form");
  const extraSports = document.getElementById("extra-sports");
  const addSport = document.getElementById("add-sport");
  addSport?.addEventListener("click", () => appendSport());
  function appendSport(saved) {
    const row = document.getElementById("sport-fields").content.firstElementChild.cloneNode(true);
    const mode = row.querySelector("select");
    const builder = row.querySelector("fieldset");
    const teams = row.querySelector("[data-teams]");
    function addTeam(data) {
      if (teams.children.length >= 32) return;
      const team = createTeamRowEl(teams.children.length, data);
      team.querySelectorAll("input").forEach(input => input.required = true);
      team.querySelector("button").onclick = event => { event.stopPropagation(); team.remove(); };
      teams.append(team);
    }
    mode.onchange = () => {
      builder.hidden = builder.disabled = mode.value !== "team";
      if (!builder.hidden && !teams.children.length) { addTeam(); addTeam(); }
    };
    row.querySelector("[data-add-team]").onclick = () => addTeam();
    row.querySelector("[data-remove-sport]").onclick = () => row.remove();
    extraSports.append(row);
    if (saved) {
      row.querySelector("[data-name]").value = saved.sportName;
      row.querySelector("[data-criteria]").value = saved.criteria;
      mode.value = saved.participationType;
      saved.teams.forEach(team => addTeam(team));
      mode.onchange();
    } else row.querySelector("[data-name]").focus();
  }

  function readExtraSports() {
    return Array.from(extraSports.children, row => ({
      sportName: row.querySelector("[data-name]").value.trim(),
      criteria: row.querySelector("[data-criteria]").value.trim(),
      participationType: row.querySelector("select").value,
      teams: Array.from(row.querySelectorAll("[data-team-row]"), team => ({
        name: team.querySelector("[data-team-name]").value.trim(),
        maxCapacity: Number(team.querySelector("[data-team-capacity]").value)
      }))
    }));
  }

  function syncMatchMode() {
    const capacity = matchForm.elements.capacity;
    capacity.disabled = matchForm.elements.participationType.value !== "team";
    capacity.parentElement.hidden = capacity.disabled;
  }
  matchForm?.addEventListener("change", syncMatchMode);
  const postFormError = document.getElementById("post-form-error");
  const postFormSubmitBtn = document.getElementById("post-form-submit-btn");

  const teamEnrollModal = document.getElementById("team-enroll-modal");
  const teamEnrollTitle = document.getElementById("team-enroll-title");
  const teamEnrollSubtitle = document.getElementById("team-enroll-subtitle");
  const teamEnrollForm = document.getElementById("team-enroll-form");
  const teamEnrollPostIdInput = document.getElementById("team-enroll-post-id");
  const teamEnrollList = document.getElementById("team-enroll-list");
  const teamEnrollError = document.getElementById("team-enroll-error");
  const teamEnrollSubmitBtn = document.getElementById("team-enroll-submit");

  const studentDetailModal = document.getElementById("admin-student-detail-modal");
  const studentDetailName = document.getElementById("student-detail-name");
  const studentDetailMeta = document.getElementById("student-detail-meta");
  const studentDetailBody = document.getElementById("student-detail-body");

  // ==========================================
  // DYNAMIC TEAM BUILDER (PART 2 — POST NEW EVENT)
  // ==========================================
  // Used inside /views/partials/admin-event-form-modal.ejs when an admin selects
  // "Team Event" to dynamically configure team names and max capacities.

  const teamBuilderBox = document.getElementById("post-form-team-builder");
  const teamCountInput = document.getElementById("post-form-team-count");
  const addTeamBtn = document.getElementById("post-form-add-team-btn");
  const teamsListEl = document.getElementById("post-form-teams-list");
  const radioIndividual = document.getElementById("post-form-type-individual");
  const radioTeam = document.getElementById("post-form-type-team");

  /**
   * Creates a single DOM row containing a Team Name input, Team size input,
   * and a Delete button for the Admin Event Form modal.
   * Protects already-enrolled teams from being deleted or shrunk below `enrolledCount`.
   *
   * @param {number} index - Zero-based team row index (used for fallback names like "Team 1").
   * @param {{id?: string, name?: string, maxCapacity?: number, enrolledCount?: number}} [team] - Optional existing team object when editing.
   * @returns {HTMLDivElement} Configured row element ready to append to `#post-form-teams-list`.
   */
  function createTeamRowEl(index, team) {
    const row = document.createElement("div");
    row.className = "grid grid-cols-12 gap-2 items-center";
    row.setAttribute("data-team-row", "");
    if (team && team.id) {
      row.dataset.teamId = team.id;
    }
    const enrolledCount = team && typeof team.enrolledCount === "number" ? team.enrolledCount : 0;
    row.dataset.enrolledCount = String(enrolledCount);
    // Capacity cannot drop below the number of students already enrolled in this team
    const minCap = Math.max(1, enrolledCount);
    const defaultCap = team && typeof team.maxCapacity === "number" ? team.maxCapacity : 5;
    const defaultName = team && team.name ? team.name : `Team ${index + 1}`;

    row.innerHTML = `
      <div class="col-span-7">
        <input
          type="text"
          data-team-name
          maxlength="100"
          value="${escHtml(defaultName)}"
          placeholder="Team ${index + 1} name"
          class="w-full rounded-lg border border-[#E6E3DC] bg-white px-3 py-2 text-sm text-[#242424] placeholder:text-[#858585] focus:border-[#3157E8] focus:outline-none"
        />
      </div>
      <div class="col-span-4">
        <input
          type="number"
          data-team-capacity
          min="${minCap}"
          max="200"
          value="${defaultCap}"
          placeholder="Max members"
          title="${enrolledCount > 0 ? `Currently ${enrolledCount} enrolled` : "Maximum members allowed"}"
          class="w-full rounded-lg border border-[#E6E3DC] bg-white px-3 py-2 text-sm text-[#242424] font-mono tabular-nums focus:border-[#3157E8] focus:outline-none"
        />
      </div>
      <div class="col-span-1 flex justify-end">
        <button
          type="button"
          data-remove-team-row
          ${enrolledCount > 0 ? 'disabled title="Cannot remove a team with enrolled members"' : 'title="Remove team"'}
          class="rounded-lg border border-[#E6E3DC] bg-white px-2 py-2 text-xs font-semibold text-[#858585] hover:border-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-35 disabled:cursor-not-allowed"
          aria-label="Remove team"
        >
          ×
        </button>
      </div>
    `;
    return row;
  }

  /**
   * Synchronizes the numeric "Number of Teams" input box with the actual count
   * of team rows currently rendered in `#post-form-teams-list`.
   */
  function syncTeamCountInput() {
    if (!teamsListEl || !teamCountInput) return;
    const count = teamsListEl.querySelectorAll("[data-team-row]").length;
    teamCountInput.value = String(Math.max(1, count));
  }

  /**
   * Replaces all rows in the Team Builder using an array of team definitions.
   * Defaults to Team A (cap 5) and Team B (cap 5) if no teams are supplied.
   *
   * @param {Array<object>} teams - Existing teams for the event.
   */
  function setTeamRowsFromData(teams) {
    if (!teamsListEl) return;
    teamsListEl.innerHTML = "";
    const list = Array.isArray(teams) && teams.length > 0 ? teams : [{ name: "Team A", maxCapacity: 5 }, { name: "Team B", maxCapacity: 5 }];
    list.forEach((tm, idx) => {
      teamsListEl.appendChild(createTeamRowEl(idx, tm));
    });
    syncTeamCountInput();
  }

  /**
   * Shows or hides the Team Builder container depending on whether the
   * "Team" radio button is checked.
   */
  function toggleTeamBuilderVisibility() {
    if (!teamBuilderBox || !radioTeam) return;
    const isTeam = radioTeam.checked;
    teamBuilderBox.classList.toggle("hidden", !isTeam);
    if (isTeam && teamsListEl && teamsListEl.querySelectorAll("[data-team-row]").length === 0) {
      setTeamRowsFromData([]);
    }
  }

  if (radioIndividual) radioIndividual.addEventListener("change", toggleTeamBuilderVisibility);
  if (radioTeam) radioTeam.addEventListener("change", toggleTeamBuilderVisibility);

  // Dynamically add or trim empty team rows when the admin changes the team count input
  if (teamCountInput && teamsListEl) {
    teamCountInput.addEventListener("change", () => {
      const targetCount = Math.max(1, Math.min(32, parseInt(teamCountInput.value, 10) || 1));
      teamCountInput.value = String(targetCount);
      const currentRows = Array.from(teamsListEl.querySelectorAll("[data-team-row]"));
      if (targetCount > currentRows.length) {
        for (let i = currentRows.length; i < targetCount; i += 1) {
          teamsListEl.appendChild(createTeamRowEl(i, { name: `Team ${i + 1}`, maxCapacity: 5 }));
        }
      } else if (targetCount < currentRows.length) {
        for (let i = currentRows.length - 1; i >= targetCount; i -= 1) {
          const enrolled = parseInt(currentRows[i].dataset.enrolledCount || "0", 10);
          if (enrolled === 0) {
            currentRows[i].remove();
          }
        }
        syncTeamCountInput();
      }
    });
  }

  if (addTeamBtn && teamsListEl) {
    addTeamBtn.addEventListener("click", () => {
      const currentCount = teamsListEl.querySelectorAll("[data-team-row]").length;
      if (currentCount >= 32) {
        showToast("Maximum of 32 teams allowed per event.");
        return;
      }
      teamsListEl.appendChild(createTeamRowEl(currentCount, { name: `Team ${currentCount + 1}`, maxCapacity: 5 }));
      syncTeamCountInput();
    });
  }

  /**
   * Reads every `[data-team-row]` inside the modal and returns a sanitized array
   * of `{ id, name, maxCapacity }` objects ready for `TrackDB.createPost/updatePost`.
   *
   * @returns {Array<{id?: string, name: string, maxCapacity: number}>}
   */
  function collectTeamsFromForm() {
    if (!teamsListEl) return [];
    const rows = Array.from(teamsListEl.querySelectorAll("[data-team-row]"));
    return rows.map((row) => {
      const nameInput = row.querySelector("[data-team-name]");
      const capInput = row.querySelector("[data-team-capacity]");
      return {
        id: row.dataset.teamId || undefined,
        name: String(nameInput?.value || "").trim(),
        maxCapacity: Math.max(1, Math.min(200, parseInt(capInput?.value, 10) || 1))
      };
    });
  }

  // Keep an unfinished new event separate from edits and from other accounts.
  const draftBanner = document.getElementById("event-draft");
  const draftStatus = document.getElementById("draft-status");
  const sportSection = document.getElementById("sport-section");
  let activeDraftKey = "";
  function draftKey() {
    const state = window.TrackDB?.getState?.();
    return state?.isAdmin && state.currentUserUid ? "track.event.v1." + state.currentUserUid : "";
  }
  function readDraft() {
    try { return JSON.parse(localStorage.getItem(draftKey()) || "null"); }
    catch { return null; }
  }
  function refreshDraft() {
    if (!draftBanner) return;
    const draft = draftKey() && readDraft();
    draftBanner.hidden = !draft;
    if (draft) document.getElementById("draft-label").textContent =
      "Draft · " + (draft.fields.title || "Untitled event") + " · " + new Date(draft.saved).toLocaleString();
  }
  function saveDraft() {
    if (!activeDraftKey || activeDraftKey !== draftKey() || postForm.elements.postId.value) return;
    try {
      const fields = Object.fromEntries(new FormData(postForm));
      const draft = { fields, teams: collectTeamsFromForm(), sports: readExtraSports(), saved: Date.now() };
      localStorage.setItem(activeDraftKey, JSON.stringify(draft));
      draftStatus.textContent = "Draft saved on this browser";
      refreshDraft();
    } catch {
      draftStatus.textContent = "Draft could not be saved. Check browser storage before leaving.";
    }
  }
  function discardDraft(key) {
    try { if (key) localStorage.removeItem(key); }
    catch { showToast("Could not remove the saved draft."); }
    activeDraftKey = "";
    refreshDraft();
  }
  if (draftBanner) {
    document.querySelector("[data-admin-dashboard], main")?.prepend(draftBanner);
    window.addEventListener("track:auth-ready", () => {
      if (activeDraftKey && activeDraftKey !== draftKey()) {
        activeDraftKey = "";
        postForm.reset();
        extraSports.replaceChildren();
        closeModal(postModal);
      }
      refreshDraft();
    });
    window.addEventListener("storage", refreshDraft);
    postForm.addEventListener("input", saveDraft);
    postForm.addEventListener("change", saveDraft);
    postForm.addEventListener("click", e => {
      if (e.target.closest("#add-sport,[data-remove-sport],[data-add-team],[data-remove-team-row],#post-form-add-team-btn"))
        queueMicrotask(saveDraft);
    }, true);
    document.getElementById("resume-draft").onclick = openPostModalForCreate;
    document.getElementById("discard-draft").onclick = async () => {
      if (await openConfirmDialog("Discard this unpublished event draft?")) discardDraft(draftKey());
    };
    refreshDraft();
  }

  /**
   * Resets and opens `#admin-post-modal` in "Create New Event" mode.
   * Triggered when an admin clicks any `[data-open-post-modal]` button.
   */
  function openPostModalForCreate() {
    if (!postForm || !postModal) return;
    extraSports.replaceChildren();
    addSport.hidden = false;
    sportSection.hidden = sportSection.disabled = false;
    postForm.dataset.scope = "new";
    activeDraftKey = draftKey();
    draftStatus.textContent = activeDraftKey ? "Your draft saves automatically in this browser." : "";
    postForm.reset();
    const idEl = document.getElementById("post-form-id");
    if (idEl) idEl.value = "";
    const sportIdEl = document.getElementById("post-form-sport-id");
    if (sportIdEl) sportIdEl.value = "all";
    if (postFormError) {
      postFormError.textContent = "";
      postFormError.classList.add("hidden");
    }
    if (radioIndividual) radioIndividual.checked = true;
    if (radioTeam) radioTeam.checked = false;
    setTeamRowsFromData([
      { name: "Team A", maxCapacity: 5 },
      { name: "Team B", maxCapacity: 5 }
    ]);
    toggleTeamBuilderVisibility();
    const draft = activeDraftKey && readDraft();
    if (draft) {
      for (const [key, value] of Object.entries(draft.fields)) {
        if (key !== "postId" && postForm.elements.namedItem(key)) postForm.elements.namedItem(key).value = value;
      }
      setTeamRowsFromData(draft.teams);
      toggleTeamBuilderVisibility();
      draft.sports.forEach(appendSport);
      draftStatus.textContent = "Draft restored · Saved on this browser";
    }
    if (postModalTitle) postModalTitle.textContent = draft ? "Resume event draft" : "Post a New Event";
    if (postFormSubmitBtn) postFormSubmitBtn.textContent = "Publish Event";
    openModal(postModal);
  }

  /**
   * Loads an existing event and its teams from `window.TrackDB.getState()` into
   * `#admin-post-modal` so the admin can edit and save updates.
   *
   * @param {string} postId - Firestore ID of the event document in `/posts`.
   */
  function openPostModalForEdit(postId, wholeEvent = false) {
    if (!postForm || !postModal || !window.TrackDB) return;
    const st = window.TrackDB.getState();
    const p = st.posts.find((item) => item.id === postId);
    if (!p) {
      showToast("Event not found.");
      return;
    }

    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val ?? "";
    };

    const resolvedSportName = window.TrackDB.resolveEventSportName(p, st.sports);
    extraSports.replaceChildren();
    addSport.hidden = true;
    activeDraftKey = "";
    postForm.dataset.scope = wholeEvent ? "group" : "sport";
    sportSection.hidden = sportSection.disabled = wholeEvent;
    draftStatus.textContent = wholeEvent ? "Changes apply to all sports in this event." : "";
    setVal("post-form-id", p.id || "");
    setVal("post-form-category", p.category || "Sports Event");
    setVal("post-form-title", p.title || "");
    setVal("post-form-sport-name", p.sportName || (resolvedSportName !== "Campus Athletics" ? resolvedSportName : ""));
    setVal("post-form-sport-id", p.sportId || "all");
    setVal("post-form-place", p.place || "");
    setVal("post-form-body", p.body || "");
    setVal("post-form-date", p.eventDate || "");
    setVal("post-form-time", p.eventTime || "");
    setVal("post-form-end-time", p.endTime || "");
    setVal("post-form-deadline", p.registrationDeadline || "");
    setVal("post-form-status", p.eventStatus || "Upcoming");
    setVal("post-form-criteria", p.criteria || "");

    const existingTeams = st.teamsByPost[p.id] || [];
    const isTeam = p.participationType === "team" || existingTeams.length > 0;
    if (radioTeam) radioTeam.checked = isTeam;
    if (radioIndividual) radioIndividual.checked = !isTeam;
    setTeamRowsFromData(existingTeams);
    toggleTeamBuilderVisibility();

    if (postFormError) {
      postFormError.textContent = "";
      postFormError.classList.add("hidden");
    }
    if (postModalTitle) postModalTitle.textContent = wholeEvent ? "Edit event" : "Edit sport";
    if (postFormSubmitBtn) postFormSubmitBtn.textContent = "Save Changes";
    openModal(postModal);
  }

  // ==========================================
  // STUDENT TEAM ENROLLMENT MODAL (PART 4)
  // ==========================================

  let activeTeamEnrollPostId = "";

  /**
   * Renders the radio-button list of teams inside `#team-enroll-modal`, showing
   * live enrolled counts and remaining seats for each team.
   * Also called automatically on `"track:live-state-updated"` while open so seat
   * counts update in real time if another student enrolls simultaneously.
   *
   * @param {string} postId - Firestore ID of the team-based event.
   */
  function renderTeamEnrollModalList(postId) {
    if (!teamEnrollList || !window.TrackDB) return;
    const st = window.TrackDB.getState();
    const post = st.posts.find((p) => p.id === postId);
    const teams = st.teamsByPost[postId] || [];
    if (!post) return;

    const currentSelected = teamEnrollForm?.querySelector('input[name="teamId"]:checked')?.value || "";

    if (teamEnrollTitle) teamEnrollTitle.textContent = post.title;
    if (teamEnrollSubtitle) {
      const sportName = window.TrackDB.resolveEventSportName(post, st.sports);
      teamEnrollSubtitle.textContent = `${sportName} · Select an available team to apply.`;
    }

    if (teams.length === 0) {
      teamEnrollList.innerHTML = `
        <p class="text-sm text-slate-500 text-center py-4">No teams have been configured for this event yet.</p>
      `;
      if (teamEnrollSubmitBtn) teamEnrollSubmitBtn.disabled = true;
      return;
    }

    let anyAvailable = false;
    let firstAvailableId = "";
    teamEnrollList.innerHTML = teams
      .map((tm) => {
        const enrolled = typeof tm.enrolledCount === "number" ? tm.enrolledCount : 0;
        const cap = typeof tm.maxCapacity === "number" ? tm.maxCapacity : 1;
        const remaining = Math.max(0, cap - enrolled);
        const isFull = remaining === 0;
        if (!isFull) {
          anyAvailable = true;
          if (!firstAvailableId) firstAvailableId = tm.id;
        }
        const shouldCheck = !isFull && (currentSelected ? currentSelected === tm.id : tm.id === firstAvailableId);

        return `
          <label class="flex items-center justify-between gap-3 rounded-xl border p-4 transition-colors ${
            isFull
              ? "border-[#E6E3DC] bg-[#FAF9F6] opacity-70 cursor-not-allowed"
              : "border-[#E6E3DC] bg-white hover:border-[#3157E8] cursor-pointer"
          }">
            <div class="flex items-center gap-3 min-w-0">
              <input
                type="radio"
                name="teamId"
                value="${escHtml(tm.id)}"
                ${isFull ? "disabled" : ""}
                ${shouldCheck ? "checked" : ""}
                class="h-4 w-4 text-[#3157E8] border-[#E6E3DC] focus:ring-[#3157E8]"
              />
              <div class="min-w-0">
                <span class="block text-sm font-bold text-[#242424] truncate">${escHtml(tm.name)}</span>
                <span class="block text-xs text-[#858585] mt-0.5 font-mono tabular-nums">
                  ${enrolled} enrolled · Capacity ${cap}
                </span>
              </div>
            </div>
            <div class="text-right shrink-0">
              ${
                isFull
                  ? '<span class="font-mono text-xs font-bold uppercase text-[#DC2626]">Team Full</span>'
                  : `<span class="font-mono text-xs font-bold text-[#15803D] tabular-nums">${remaining} ${
                      remaining === 1 ? "space" : "spaces"
                    } left</span>`
              }
            </div>
          </label>
        `;
      })
      .join("");

    if (teamEnrollSubmitBtn) teamEnrollSubmitBtn.disabled = !anyAvailable;
  }

  /**
   * Guards and opens the Team Enrollment modal for a signed-in student.
   * Redirects unauthenticated visitors to `/login?role=student`, blocks admins,
   * and prevents duplicate enrollment in the same event.
   *
   * @param {string} postId - Firestore ID of the target team-based event.
   */
  function openTeamEnrollModal(postId) {
    if (!teamEnrollModal || !window.TrackDB) return;
    const st = window.TrackDB.getState();
    if (!st.isAuthenticated) {
      showToast("Please sign in as a student to enroll.");
      const nextUrl = encodeURIComponent(window.location.pathname + window.location.search);
      setTimeout(() => {
        window.location.href = `/login?role=student&next=${nextUrl}`;
      }, 600);
      return;
    }
    if (st.isAdmin) {
      showToast("Admin accounts cannot enroll in student events.");
      return;
    }
    if (st.myEventEnrollments[postId]) {
      showToast("You are already enrolled in this event.");
      return;
    }

    activeTeamEnrollPostId = postId;
    if (teamEnrollPostIdInput) teamEnrollPostIdInput.value = postId;
    if (teamEnrollError) {
      teamEnrollError.textContent = "";
      teamEnrollError.classList.add("hidden");
    }
    renderTeamEnrollModalList(postId);
    openModal(teamEnrollModal);
  }

  // Keep team availability synced in real time if modal is open when Firestore pushes updates
  window.addEventListener("track:live-state-updated", () => {
    if (teamEnrollModal && !teamEnrollModal.classList.contains("hidden") && activeTeamEnrollPostId) {
      renderTeamEnrollModalList(activeTeamEnrollPostId);
    }
  });

  // ==========================================
  // ADMIN STUDENT PROFILE / HISTORY PANEL (PART 3)
  // ==========================================

  /**
   * Builds and opens the Admin Student Detail modal (`#admin-student-detail-modal`).
   * Aggregates data from three places in `window.TrackDB.getState()`:
   * 1. Enrollment snapshots (`eventEnrollmentsByPost`) for contact/academic/team info.
   * 2. Student directory doc (`students`) if linked.
   * 3. Finalized performance points (`performanceHistory` and `leaderboard`).
   *
   * @param {string} studentUid - Firebase Auth UID of the student.
   * @param {string} [contextPostId] - Optional event ID from which the admin clicked "Inspect".
   */
  function openStudentDetailPanel(studentUid, contextPostId) {
    if (!studentDetailModal || !studentDetailBody || !window.TrackDB) return;
    const st = window.TrackDB.getState();

    // Gather enrollment record from context event or any event
    let primaryEnrollment = null;
    if (contextPostId) {
      primaryEnrollment = (st.eventEnrollmentsByPost[contextPostId] || []).find((a) => a.uid === studentUid) || null;
    }
    const enrolledEvents = [];
    st.posts.forEach((p) => {
      const match = (st.eventEnrollmentsByPost[p.id] || []).find((a) => a.uid === studentUid);
      if (match) {
        if (!primaryEnrollment) primaryEnrollment = match;
        enrolledEvents.push({
          post: p,
          enrollment: match,
          sportName: window.TrackDB.resolveEventSportName(p, st.sports),
          status: window.TrackDB.computeEffectiveEventStatus(p)
        });
      }
    });

    const linkedStudent =
      st.students.find((s) => s.ownerUid === studentUid) ||
      (primaryEnrollment?.studentId ? st.students.find((s) => s.id === primaryEnrollment.studentId) : null);

    const perfRecords = st.performanceHistory.filter((r) => r.studentUid === studentUid);
    const lbEntry = st.leaderboard.find((l) => l.uid === studentUid);

    const totalPoints = lbEntry
      ? lbEntry.totalPoints
      : perfRecords.reduce((sum, r) => sum + r.totalPoints, 0);
    const eventsScored = lbEntry ? lbEntry.eventsParticipated : perfRecords.length;
    const bonusAwards = lbEntry ? lbEntry.bonusAwards : perfRecords.filter((r) => r.isBonusPlayer).length;

    const displayName =
      primaryEnrollment?.studentName ||
      lbEntry?.studentName ||
      perfRecords[0]?.studentName ||
      linkedStudent?.name ||
      "Student";

    const metaParts = [
      primaryEnrollment?.college || lbEntry?.college || linkedStudent?.department,
      primaryEnrollment?.course || lbEntry?.course || linkedStudent?.year,
      primaryEnrollment?.email
    ].filter(Boolean);

    if (studentDetailName) studentDetailName.textContent = displayName;
    if (studentDetailMeta) studentDetailMeta.textContent = metaParts.join(" · ") || "Registered Student";

    const sportsSet = new Set();
    (primaryEnrollment?.sportsPlayed || []).forEach((s) => sportsSet.add(s));
    (lbEntry?.sportsPlayed || []).forEach((s) => sportsSet.add(s));
    enrolledEvents.forEach((ev) => sportsSet.add(ev.sportName));
    perfRecords.forEach((r) => sportsSet.add(r.sportName));
    const allSportsList = Array.from(sportsSet).filter(Boolean);

    const profileSpecs = [
      primaryEnrollment?.studentId ? { label: "Student ID", value: primaryEnrollment.studentId } : null,
      primaryEnrollment?.email ? { label: "Email", value: primaryEnrollment.email } : null,
      primaryEnrollment?.college ? { label: "College", value: primaryEnrollment.college } : null,
      primaryEnrollment?.course ? { label: "Course", value: primaryEnrollment.course } : null,
      primaryEnrollment?.duration ? { label: "Year / Duration", value: primaryEnrollment.duration } : null,
      primaryEnrollment?.age ? { label: "Age", value: String(primaryEnrollment.age) } : null,
      primaryEnrollment?.height ? { label: "Height", value: primaryEnrollment.height } : null,
      primaryEnrollment?.weight ? { label: "Weight", value: primaryEnrollment.weight } : null
    ].filter(Boolean);

    studentDetailBody.innerHTML = `
      <!-- Earned Points Summary -->
      <div class="grid grid-cols-3 gap-3">
        <div class="rounded-xl bg-[#E8E3FA] p-4">
          <p class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#3157E8]">Total Points</p>
          <p class="font-display text-3xl font-extrabold text-[#3157E8] mt-1 tabular-nums leading-none">${formatPoints(totalPoints)}</p>
        </div>
        <div class="rounded-xl border border-[#E6E3DC] bg-[#FAF9F6] p-4">
          <p class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#858585]">Events</p>
          <p class="font-display text-3xl font-extrabold text-[#242424] mt-1 tabular-nums leading-none">${eventsScored}</p>
        </div>
        <div class="rounded-xl border border-[#FF7849]/30 bg-[#FFF4EF] p-4">
          <p class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#FF7849]">Bonus Awards</p>
          <p class="font-display text-3xl font-extrabold text-[#FF7849] mt-1 tabular-nums leading-none">${bonusAwards}</p>
        </div>
      </div>

      <!-- Student Student details -->
      <div class="space-y-3">
        <h4 class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#858585]">Student details</h4>
        ${
          profileSpecs.length > 0
            ? `<dl class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                ${profileSpecs
                  .map(
                    (sp) => `
                  <div class="rounded-lg border border-[#E6E3DC] bg-[#FAF9F6] px-3.5 py-2.5">
                    <dt class="text-[#858585]">${escHtml(sp.label)}</dt>
                    <dd class="font-semibold text-[#242424] mt-0.5">${escHtml(sp.value)}</dd>
                  </div>`
                  )
                  .join("")}
              </dl>`
            : `<p class="text-xs text-[#858585]">Basic registration details on file.</p>`
        }
        ${
          primaryEnrollment?.bio || linkedStudent?.bio
            ? `<p class="text-xs text-[#242424] rounded-lg border border-[#E6E3DC] bg-white px-3.5 py-2.5 leading-relaxed">${escHtml(
                primaryEnrollment?.bio || linkedStudent?.bio
              )}</p>`
            : ""
        }
      </div>

      <!-- Previous Sports played -->
      <div class="space-y-3 pt-4 border-t border-[#E6E3DC]">
        <h4 class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#858585]">Sports played</h4>
        ${
          allSportsList.length > 0
            ? `<p class="text-xs font-semibold text-[#3157E8]">${allSportsList.map((s) => escHtml(s)).join(" · ")}</p>`
            : `<p class="text-xs text-[#858585]">No sports recorded yet.</p>`
        }

        ${
          enrolledEvents.length > 0
            ? `<div class="space-y-2 mt-2">
                ${enrolledEvents
                  .map(
                    (ev) => `
                  <div class="flex items-center justify-between gap-3 rounded-lg border border-[#E6E3DC] bg-[#FAF9F6] px-3.5 py-2.5 text-xs">
                    <div class="min-w-0">
                      <p class="font-semibold text-[#242424] truncate">${escHtml(ev.post.title)}</p>
                      <p class="text-[#858585] truncate">${escHtml(
                        [ev.sportName, ev.post.eventDate, ev.enrollment.teamName ? `Team: ${ev.enrollment.teamName}` : ""]
                          .filter(Boolean)
                          .join(" · ")
                      )}</p>
                    </div>
                    <span class="font-mono font-bold uppercase text-[#3157E8] shrink-0">${escHtml(ev.status)}</span>
                  </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>

      <!-- Previous Match Scores & Points History -->
      <div class="space-y-3 pt-4 border-t border-[#E6E3DC]">
        <h4 class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#858585]">Results and points</h4>
        ${
          perfRecords.length === 0
            ? `<p class="text-xs text-[#858585]">No finalized match results or performance points recorded for this student yet.</p>`
            : `<div class="space-y-2">
                ${perfRecords
                  .map(
                    (r) => `
                  <div class="rounded-lg border border-[#E6E3DC] bg-white px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div class="min-w-0">
                      <p class="font-semibold text-[#242424]">${escHtml(r.eventName)}</p>
                      <p class="text-[#858585] mt-0.5">${escHtml(
                        [r.sportName, r.eventDate, r.teamName ? `Team: ${r.teamName}` : ""].filter(Boolean).join(" · ")
                      )}</p>
                      ${
                        r.matchScore
                          ? `<p class="text-[#242424] font-medium mt-1">Match Score / Result: ${escHtml(r.matchScore)}</p>`
                          : ""
                      }
                    </div>
                    <div class="sm:text-right shrink-0">
                      <span class="font-mono text-sm font-bold text-[#3157E8] tabular-nums">+${formatPoints(r.totalPoints)} pts</span>
                      <p class="text-[11px] font-mono ${r.isBonusPlayer ? "text-[#FF7849]" : "text-[#858585]"}">${
                        r.isBonusPlayer ? "1.0 base + 0.5 bonus" : "1.0 base"
                      }</p>
                    </div>
                  </div>`
                  )
                  .join("")}
              </div>`
        }
      </div>
    `;

    openModal(studentDetailModal);
  }

  // ==========================================
  // CLIENT FILTERS
  // ==========================================
  // All filters work directly on rendered DOM cards/rows using `data-*` attributes
  // so searching feels instant with zero extra database reads.

  // 0. Admin Dashboard Status Filter (PART 1)
  const adminStatusFilterBtns = Array.from(document.querySelectorAll("[data-admin-status-filter]"));
  const adminStatusSections = Array.from(document.querySelectorAll("[data-admin-status-section]"));
  adminStatusFilterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const selected = btn.dataset.adminStatusFilter || "all";
      setActiveFilterBtn(adminStatusFilterBtns, btn);
      adminStatusSections.forEach((sec) => {
        const show = selected === "all" || sec.dataset.adminStatusSection === selected;
        sec.classList.toggle("hidden", !show);
      });
    });
  });

  // 2. Home Events Filter (/)
  const homeEventsSearch = document.getElementById("home-events-search");
  const homeEventsEmpty = document.getElementById("home-events-empty");
  const homeEventsShownCount = document.getElementById("home-events-shown-count");
  const homeEventsResetBtn = document.getElementById("home-events-reset");
  let activeHomeEventCategory = "all";

  /**
   * Filters `[data-home-event-card]` elements on the public home page (`/`) by
   * category pill and text query, updating the visible counter and empty state.
   */
  function filterHomeEvents() {
    const cards = Array.from(document.querySelectorAll("[data-home-event-card]"));
    if (cards.length === 0) {
      if (homeEventsShownCount) homeEventsShownCount.textContent = "0";
      if (homeEventsEmpty) homeEventsEmpty.classList.add("hidden");
      return;
    }
    const query = (homeEventsSearch?.value || "").trim().toLowerCase();
    let visible = 0;
    cards.forEach((card) => {
      const matchCat = activeHomeEventCategory === "all" || card.dataset.category === activeHomeEventCategory;
      const matchQuery = !query || (card.dataset.search || "").includes(query);
      const show = matchCat && matchQuery;
      card.classList.toggle("hidden", !show);
      if (show) visible += 1;
    });
    if (homeEventsShownCount) homeEventsShownCount.textContent = String(visible);
    if (homeEventsEmpty) homeEventsEmpty.classList.toggle("hidden", visible > 0);
  }

  const homeEventFilterBtns = Array.from(document.querySelectorAll("[data-home-event-category]"));
  homeEventFilterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeHomeEventCategory = btn.dataset.homeEventCategory || "all";
      setActiveFilterBtn(homeEventFilterBtns, btn);
      filterHomeEvents();
    });
  });
  if (homeEventsSearch) homeEventsSearch.addEventListener("input", filterHomeEvents);
  if (homeEventsResetBtn) {
    homeEventsResetBtn.addEventListener("click", () => {
      activeHomeEventCategory = "all";
      if (homeEventsSearch) homeEventsSearch.value = "";
      const allBtn = homeEventFilterBtns.find((b) => b.dataset.homeEventCategory === "all");
      if (allBtn) setActiveFilterBtn(homeEventFilterBtns, allBtn);
      filterHomeEvents();
    });
  }

  // 4. Admin Events Filter (/admin/postings)
  const adminPostSearch = document.getElementById("admin-post-search");
  const adminPostsEmptyState = document.getElementById("admin-posts-empty-state");
  let activePostCategory = "all";

  /**
   * Filters `[data-admin-post-row]` event rows on `/admin/postings` by category and query.
   */
  function filterAdminPosts() {
    const rows = Array.from(document.querySelectorAll("[data-admin-post-row]"));
    if (rows.length === 0) {
      if (adminPostsEmptyState) adminPostsEmptyState.classList.add("hidden");
      return;
    }
    const query = (adminPostSearch?.value || "").trim().toLowerCase();
    let visible = 0;
    rows.forEach((row) => {
      const matchCat = activePostCategory === "all" || row.dataset.category === activePostCategory;
      const matchQuery = !query || (row.dataset.search || "").includes(query);
      const show = matchCat && matchQuery;
      row.classList.toggle("hidden", !show);
      if (show) visible += 1;
    });
    if (adminPostsEmptyState) adminPostsEmptyState.classList.toggle("hidden", visible > 0);
  }

  const adminPostFilterBtns = Array.from(document.querySelectorAll("[data-post-category-filter]"));
  adminPostFilterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activePostCategory = btn.dataset.postCategoryFilter;
      setActiveFilterBtn(adminPostFilterBtns, btn);
      filterAdminPosts();
    });
  });
  if (adminPostSearch) adminPostSearch.addEventListener("input", filterAdminPosts);

  if (location.hash === "#match-scores") {
    const scores = document.getElementById("match-scores");
    if (scores) scores.open = true;
  }

  // 6. Personal Practice Log Filter (/student)
  if (location.hash === "#practice" && document.getElementById("practice")) document.getElementById("practice").open = true;
  const practiceLogSearch = document.getElementById("practice-log-search");

  /**
   * Filters student personal practice log entries on `/student` by search text.
   */
  function filterPracticeLogs() {
    const rows = Array.from(document.querySelectorAll("[data-practice-log-row]"));
    if (rows.length === 0) return;
    const query = (practiceLogSearch?.value || "").trim().toLowerCase();
    rows.forEach((row) => {
      const match = !query || (row.dataset.search || "").includes(query);
      row.classList.toggle("hidden", !match);
    });
  }
  if (practiceLogSearch) practiceLogSearch.addEventListener("input", filterPracticeLogs);

  // Fired by /src/client/live-render.ts immediately after replacing DOM HTML from Firestore
  // so active search text and category filters stay applied across real-time updates.
  window.addEventListener("track:reapply-filters", () => {
    filterHomeEvents();

    filterAdminPosts();
    filterPracticeLogs();
  });

  // ==========================================
  // LIVE POINTS PREVIEW FOR BONUS CHECKBOXES (PART 5)
  // ==========================================
  // On /admin/events/:id, checking a standout player's bonus checkbox updates
  // their points badge preview between "1.0 pt" and "1.5 pts (+0.5)" immediately.

  document.addEventListener("change", (event) => {
    const target = event.target instanceof HTMLInputElement ? event.target : null;
    if (!target || !target.hasAttribute("data-bonus-checkbox")) return;
    const uid = target.dataset.bonusCheckbox;
    if (!uid) return;
    const previewEl = document.querySelector(`[data-points-preview="${CSS.escape(uid)}"]`);
    if (!previewEl) return;
    if (target.checked) {
      previewEl.textContent = "1.5 pts (+0.5)";
      previewEl.className = "font-mono text-xs font-bold text-[#FF7849] tabular-nums shrink-0";
    } else {
      previewEl.textContent = "1.0 pt";
      previewEl.className = "font-mono text-xs font-semibold text-[#242424] tabular-nums shrink-0";
    }
  });

  // ==========================================
  // CLICK ACTIONS (GLOBAL EVENT DELEGATION)
  // ==========================================
  // Event Delegation: instead of attaching listeners to every card/button (which
  // get destroyed and recreated whenever Firestore updates the DOM), we attach ONE
  // listener to `document` and check `event.target.closest("[data-...]")`.

  document.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    // Remove team row in Team Builder
    const removeTeamRowBtn = target.closest("[data-remove-team-row]");
    if (removeTeamRowBtn && teamsListEl) {
      const rows = teamsListEl.querySelectorAll("[data-team-row]");
      if (rows.length <= 1) {
        showToast("Team-based events must have at least 1 team.");
        return;
      }
      const row = removeTeamRowBtn.closest("[data-team-row]");
      if (row) {
        row.remove();
        syncTeamCountInput();
      }
      return;
    }

    // Open Team Enrollment Modal (PART 4)
    const openTeamEnrollBtn = target.closest("[data-open-team-enroll]");
    if (openTeamEnrollBtn) {
      const postId = openTeamEnrollBtn.dataset.openTeamEnroll;
      const homeEventModalEl = document.getElementById("home-event-detail-modal");
      if (homeEventModalEl && !homeEventModalEl.classList.contains("hidden")) {
        closeModal(homeEventModalEl);
      }
      if (postId) openTeamEnrollModal(postId);
      return;
    }

    if (target.closest("[data-close-team-enroll]")) {
      activeTeamEnrollPostId = "";
      closeModal(teamEnrollModal);
      return;
    }
    if (teamEnrollModal && target === teamEnrollModal) {
      activeTeamEnrollPostId = "";
      closeModal(teamEnrollModal);
      return;
    }

    // Open Student Detail Panel (PART 3)
    const openStudentDetailBtn = target.closest("[data-open-student-detail]");
    if (openStudentDetailBtn) {
      const uid = openStudentDetailBtn.dataset.openStudentDetail;
      const postId = openStudentDetailBtn.dataset.postId || "";
      if (uid) openStudentDetailPanel(uid, postId);
      return;
    }

    if (target.closest("[data-close-student-detail]") || (studentDetailModal && target === studentDetailModal)) {
      closeModal(studentDetailModal);
      return;
    }

    // Admin Update Event Status (PART 3 & 5)
    const setStatusBtn = target.closest("[data-set-event-status]");
    if (setStatusBtn) {
      const postId = setStatusBtn.dataset.setEventStatus;
      const nextStatus = setStatusBtn.dataset.status;
      if (!postId || !nextStatus) return;
      setStatusBtn.disabled = true;
      try {
        await window.TrackDB.updateEventStatus(postId, nextStatus);
        showToast(`Event status updated to ${nextStatus}.`);
      } catch (err) {
        showToast(formatError(err));
        setStatusBtn.disabled = false;
      }
      return;
    }

    // Admin Remove Participant from Event (PART 3)
    const removePartBtn = target.closest("[data-remove-participant]");
    if (removePartBtn) {
      const postId = removePartBtn.dataset.postId;
      const participantUid = removePartBtn.dataset.participantUid;
      const participantName = removePartBtn.dataset.participantName || "this participant";
      const confirmed = await openConfirmDialog(
        `Remove ${participantName} from this event? If this is a team event, their team slot will be freed immediately.`
      );
      if (!confirmed) return;
      removePartBtn.disabled = true;
      try {
        await window.TrackDB.removeEventParticipant(postId, participantUid);
        showToast(`${participantName} removed from the event.`);
      } catch (err) {
        showToast(formatError(err));
        removePartBtn.disabled = false;
      }
      return;
    }

    // 1. Join / Leave Sport
    const enrollBtn = target.closest("[data-enroll-btn]");
    if (enrollBtn) {
      const isAuthed = Boolean(window.TrackDB && window.TrackDB.getState().isAuthenticated);
      if (!isAuthed) {
        showToast("Please sign in as a student to join a sport.");
        const nextUrl = encodeURIComponent(window.location.pathname + window.location.search);
        setTimeout(() => {
          window.location.href = `/login?role=student&next=${nextUrl}`;
        }, 650);
        return;
      }

      const studentId = enrollBtn.dataset.studentId;
      const sportId = enrollBtn.dataset.sportId;
      enrollBtn.disabled = true;
      try {
        const result = await window.TrackDB.toggleEnrollment(studentId, sportId);
        showToast(result.enrolled ? `Joined ${result.sportName}.` : `Left ${result.sportName}.`);
      } catch (err) {
        showToast(formatError(err));
        enrollBtn.disabled = false;
      }
      return;
    }

    // 2A. Direct Enrollment for Individual Events (PART 4)
    const eventEnrollBtn = target.closest("[data-event-enroll-btn]");
    if (eventEnrollBtn) {
      const postId = eventEnrollBtn.dataset.postId;
      const liveState = window.TrackDB ? window.TrackDB.getState() : null;
      const isAuthed = Boolean(liveState && liveState.isAuthenticated);
      if (!isAuthed) {
        showToast("Please sign in as a student to enroll in events.");
        const nextUrl = encodeURIComponent(window.location.pathname + window.location.search);
        setTimeout(() => {
          window.location.href = `/login?role=student&next=${nextUrl}`;
        }, 650);
        return;
      }
      if (liveState && liveState.isAdmin) {
        showToast("Admin accounts cannot enroll in student events.");
        return;
      }

      // If this event is team-based, route to the team selection modal
      const post = liveState.posts.find((p) => p.id === postId);
      const teams = liveState.teamsByPost[postId] || [];
      if (post && (post.participationType === "team" || teams.length > 0)) {
        openTeamEnrollModal(postId);
        return;
      }

      eventEnrollBtn.disabled = true;
      try {
        const result = await window.TrackDB.enrollInEvent(postId);
        const homeEventModalEl = document.getElementById("home-event-detail-modal");
        if (homeEventModalEl && !homeEventModalEl.classList.contains("hidden")) {
          closeModal(homeEventModalEl);
        }
        showToast(`Applied to "${result.postTitle}".`);
      } catch (err) {
        showToast(formatError(err));
        eventEnrollBtn.disabled = false;
      }
      return;
    }

    // 2B. Withdraw from Event (Student)
    const withdrawBtn = target.closest("[data-event-withdraw-btn]");
    if (withdrawBtn) {
      const postId = withdrawBtn.dataset.postId;
      const postTitle = withdrawBtn.dataset.postTitle || "this event";
      const confirmed = await openConfirmDialog(`Withdraw your enrollment from "${postTitle}"?`);
      if (!confirmed) return;
      withdrawBtn.disabled = true;
      try {
        const result = await window.TrackDB.withdrawFromEvent(postId);
        const homeEventModalEl = document.getElementById("home-event-detail-modal");
        if (homeEventModalEl && !homeEventModalEl.classList.contains("hidden")) {
          closeModal(homeEventModalEl);
        }
        showToast(`Withdrew from "${result.postTitle}".`);
      } catch (err) {
        showToast(formatError(err));
        withdrawBtn.disabled = false;
      }
      return;
    }

    // Generic Close Modal
    const closeModalBtn = target.closest("[data-close-modal]");
    if (closeModalBtn) {
      const modalId = closeModalBtn.dataset.closeModal;
      const modalEl = modalId ? document.getElementById(modalId) : null;
      if (modalEl) closeModal(modalEl);
      return;
    }

    const homeEventModalEl = document.getElementById("home-event-detail-modal");
    if (homeEventModalEl && target === homeEventModalEl) {
      closeModal(homeEventModalEl);
      return;
    }

    // 3. View Full Event Details Modal (Public/Student Light Theme)
    const viewEventBtn = target.closest("[data-view-event-detail]");
    if (viewEventBtn) {
      const group = document.getElementById("sports-" + viewEventBtn.dataset.viewEventDetail);
      if (group) {
        group.open = true;
        group.scrollIntoView({block:"center"});
        return;
      }
      const postId = viewEventBtn.dataset.viewEventDetail;
      const modal = document.getElementById("home-event-detail-modal");
      const modalMeta = document.getElementById("event-modal-meta");
      const modalTitle = document.getElementById("event-modal-title");
      const modalBody = document.getElementById("event-modal-body");
      const modalFooter = document.getElementById("event-modal-footer");
      if (modal && modalMeta && modalTitle && modalBody && modalFooter && window.TrackDB) {
        const st = window.TrackDB.getState();
        const ev = st.posts.find((p) => p.id === postId);
        if (ev) {
          const status = window.TrackDB.computeEffectiveEventStatus(ev);
          const sportName = window.TrackDB.resolveEventSportName(ev, st.sports);
          const durationLabel = window.TrackDB.computeDurationLabel(ev.eventTime, ev.endTime, ev.duration);
          const teams = st.teamsByPost[ev.id] || [];
          const isTeamEvent = ev.participationType === "team" || teams.length > 0;
          const timeRange = [ev.eventTime, ev.endTime].filter(Boolean).join(" – ");

          modalMeta.textContent = [status, sportName, isTeamEvent ? "Team" : "Individual"]
            .filter(Boolean)
            .join(" · ");
          modalTitle.textContent = ev.title || "Event Details";

          const specs = [
            ev.eventDate ? { label: "Event Date", value: ev.eventDate, mono: true } : null,
            timeRange ? { label: "Start – End Time", value: timeRange, mono: true } : null,
            durationLabel ? { label: "Duration", value: durationLabel } : null,
            ev.registrationDeadline ? { label: "Last date to apply", value: ev.registrationDeadline, mono: true } : null,
            ev.place ? { label: "Venue", value: ev.place } : null,
            { label: "Participation", value: isTeamEvent ? `Team (${teams.length} teams)` : "Individual" }
          ].filter(Boolean);

          const teamsHtml =
            isTeamEvent && teams.length > 0
              ? `
                <div class="pt-4 border-t border-[#E6E3DC] space-y-2.5">
                  <p class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#858585]">Teams and seats</p>
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    ${teams
                      .map((tm) => {
                        const rem = Math.max(0, tm.maxCapacity - tm.enrolledCount);
                        return `
                          <div class="flex items-center justify-between rounded-lg border border-[#E6E3DC] bg-[#FAF9F6] px-3 py-2 text-xs">
                            <span class="font-semibold text-[#242424]">${escHtml(tm.name)}</span>
                            <span class="font-mono tabular-nums ${rem === 0 ? "text-[#DC2626] font-semibold" : "text-[#15803D] font-semibold"}">
                              ${tm.enrolledCount}/${tm.maxCapacity}${rem === 0 ? " · Full" : ` · ${rem} left`}
                            </span>
                          </div>
                        `;
                      })
                      .join("")}
                  </div>
                </div>
              `
              : "";

          modalBody.innerHTML = `
            ${ev.body ? `<p class="text-sm text-[#242424] leading-relaxed whitespace-pre-line">${escHtml(ev.body)}</p>` : ""}
            <dl class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-4 border-t border-[#E6E3DC] text-xs">
              ${specs
                .map(
                  (item) => `
                <div class="rounded-lg border border-[#E6E3DC] bg-[#FAF9F6] p-3">
                  <dt class="font-mono text-[10px] uppercase tracking-[0.12em] text-[#858585]">${escHtml(item.label)}</dt>
                  <dd class="mt-0.5 font-semibold text-[#242424] ${item.mono ? "font-mono tabular-nums" : ""}">${escHtml(item.value)}</dd>
                </div>`
                )
                .join("")}
            </dl>
            ${
              ev.criteria
                ? `<div class="pt-4 border-t border-[#E6E3DC] text-xs sm:text-sm">
                    <p class="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#858585]">Eligibility</p>
                    <p class="text-[#242424] mt-1 leading-relaxed">${escHtml(ev.criteria)}</p>
                  </div>`
                : ""
            }
            ${teamsHtml}
          `;

          const isAuthed = Boolean(st.isAuthenticated);
          const isEnrolled = Boolean(st.myEventEnrollments && st.myEventEnrollments[ev.id]);
          const myDetail = st.myEnrollmentDetails ? st.myEnrollmentDetails[ev.id] : null;
          let actionHtml = "";

          if (status === "Finished" || ev.resultsFinalized) {
            actionHtml = `<span class="font-mono text-xs font-semibold uppercase text-[#858585]">Event Finished</span>`;
          } else if (!isAuthed) {
            actionHtml = `<a href="/login?role=student&next=/" class="inline-flex items-center justify-center rounded-lg bg-[#3157E8] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#2446C8] transition-colors min-h-[40px]">Sign In to Enroll</a>`;
          } else if (st.isAdmin) {
            actionHtml = `<a href="/admin/events/${escHtml(ev.id)}" class="inline-flex items-center justify-center rounded-lg bg-[#3157E8] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#2446C8] transition-colors min-h-[40px]">View students →</a>`;
          } else if (isEnrolled) {
            actionHtml = `
              <div class="flex items-center gap-2.5">
                <span class="font-mono text-xs font-bold uppercase text-[#15803D]">
                  Enrolled${myDetail?.teamName ? ` · ${escHtml(myDetail.teamName)}` : ""}
                </span>
                <button type="button" data-event-withdraw-btn data-post-id="${escHtml(ev.id)}" data-post-title="${escHtml(ev.title)}" class="rounded-lg border border-[#E6E3DC] bg-white px-3 py-2 text-xs font-semibold text-[#858585] hover:border-[#DC2626] hover:bg-[#FEF2F2] hover:text-[#DC2626] min-h-[38px]">
                  Withdraw
                </button>
              </div>`;
          } else if (isTeamEvent) {
            const hasOpen = teams.some((t) => t.enrolledCount < t.maxCapacity);
            actionHtml =
              teams.length > 0 && !hasOpen
                ? `<button type="button" disabled class="rounded-lg bg-[#FAF9F6] border border-[#E6E3DC] px-4 py-2 text-xs font-semibold text-[#858585] cursor-not-allowed">All Teams Full</button>`
                : `<button type="button" data-open-team-enroll="${escHtml(ev.id)}" class="rounded-lg bg-[#3157E8] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#2446C8] transition-colors min-h-[40px]">Choose team &amp; apply</button>`;
          } else {
            actionHtml = `<button type="button" data-event-enroll-btn data-post-id="${escHtml(ev.id)}" class="rounded-lg bg-[#3157E8] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#2446C8] transition-colors min-h-[40px]">Apply now</button>`;
          }

          modalFooter.innerHTML = `
            <p class="text-xs text-[#858585]">Posted by <span class="text-[#242424] font-semibold">${escHtml(ev.authorName || "Admin")}</span></p>
            ${actionHtml}
          `;

          openModal(modal);
        }
      }
      return;
    }

    // 5. Admin Student Modal & Delete
    if (target.closest("[data-open-student-modal]")) {
      if (!studentForm || !studentModal) return;
      studentForm.reset();
      const idInput = document.getElementById("stu-form-id");
      if (idInput) idInput.value = "";
      if (studentModalTitle) studentModalTitle.textContent = "Add Student";
      openModal(studentModal);
      return;
    }

    const editStudentBtn = target.closest("[data-edit-student]");
    if (editStudentBtn) {
      if (!studentForm || !studentModal) return;
      const stu = JSON.parse(editStudentBtn.dataset.editStudent);
      document.getElementById("stu-form-id").value = stu.id || "";
      document.getElementById("stu-form-name").value = stu.name || "";
      document.getElementById("stu-form-email").value = stu.email || "";
      document.getElementById("stu-form-dept").value = stu.department || "";
      document.getElementById("stu-form-year").value = stu.year || "Freshman";
      document.getElementById("stu-form-jersey").value = stu.jersey ?? 0;
      document.getElementById("stu-form-sport").value = stu.primarySportId || "";
      document.getElementById("stu-form-position").value = stu.position || "";
      document.getElementById("stu-form-pb").value = stu.personalBest || "";
      if (studentModalTitle) studentModalTitle.textContent = `Edit ${stu.name}`;
      openModal(studentModal);
      return;
    }

    if (target.closest("[data-close-student-modal]")) {
      closeModal(studentModal);
      return;
    }

    const deleteStudentBtn = target.closest("[data-delete-student]");
    if (deleteStudentBtn) {
      const id = deleteStudentBtn.dataset.deleteStudent;
      const name = deleteStudentBtn.dataset.studentName;
      const confirmed = await openConfirmDialog(`Remove ${name}? This cannot be undone.`);
      if (!confirmed) return;
      try {
        await window.TrackDB.deleteStudent(id);
        showToast(`${name} removed.`);
      } catch (err) {
        showToast(formatError(err));
      }
      return;
    }

    // 7. Admin Match Modal, Score & Delete
    if (target.closest("[data-open-match-modal]")) {
      if (matchForm) { matchForm.reset(); syncMatchMode(); }
      openModal(matchModal);
      return;
    }
    if (target.closest("[data-close-match-modal]")) {
      closeModal(matchModal);
      return;
    }

    const recordResultBtn = target.closest("[data-record-result]");
    if (recordResultBtn && resultModal) {
      const m = JSON.parse(recordResultBtn.dataset.recordResult);
      if (resultForm) resultForm.reset();
      document.getElementById("res-match-id").value = m.id;
      document.getElementById("res-match-label").textContent = m.title;
      document.getElementById("res-home-label").textContent = `${m.homeTeam} Score`;
      document.getElementById("res-away-label").textContent = `${m.awayTeam} Score`;
      openModal(resultModal);
      return;
    }

    if (target.closest("[data-close-result-modal]")) {
      closeModal(resultModal);
      return;
    }

    const deleteMatchBtn = target.closest("[data-delete-match]");
    if (deleteMatchBtn) {
      const id = deleteMatchBtn.dataset.deleteMatch;
      const title = deleteMatchBtn.dataset.matchTitle;
      const confirmed = await openConfirmDialog(`Delete "${title}"?`);
      if (!confirmed) return;
      try {
        await window.TrackDB.deleteMatch(id);
        showToast("Match deleted.");
      } catch (err) {
        showToast(formatError(err));
      }
      return;
    }

    // 8. Admin Post New Event / Edit Event / Delete Event
    if (target.closest("[data-open-post-modal]")) {
      openPostModalForCreate();
      return;
    }

    const editPostByIdBtn = target.closest("[data-edit-post-id]");
    if (editPostByIdBtn) {
      openPostModalForEdit(editPostByIdBtn.dataset.editPostId, editPostByIdBtn.hasAttribute("data-whole-event"));
      return;
    }

    const editPostBtn = target.closest("[data-edit-post]");
    if (editPostBtn) {
      try {
        const p = JSON.parse(editPostBtn.dataset.editPost);
        if (p && p.id) openPostModalForEdit(p.id);
      } catch {
        // Ignore malformed legacy payload
      }
      return;
    }

    if (target.closest("[data-close-post-modal]")) {
      closeModal(postModal);
      return;
    }

    const pinPostBtn = target.closest("[data-toggle-post-pin]");
    if (pinPostBtn) {
      const id = pinPostBtn.dataset.togglePostPin;
      const nextPinned = pinPostBtn.dataset.nextPinned === "true";
      try {
        await window.TrackDB.togglePostPin(id, nextPinned);
        showToast(nextPinned ? "Pinned to top." : "Unpinned.");
      } catch (err) {
        showToast(formatError(err));
      }
      return;
    }

    const deletePostBtn = target.closest("[data-delete-post]");
    if (deletePostBtn) {
      const id = deletePostBtn.dataset.deletePost;
      const title = deletePostBtn.dataset.postTitle || "this event";
      const redirectAfter = deletePostBtn.dataset.redirectAfter || "";
      const wholeEvent = deletePostBtn.hasAttribute("data-whole-event");
      const confirmed = await openConfirmDialog(`Delete ${wholeEvent ? "the entire event and all sports in" : ""} "${title}" with its teams and applications? This cannot be undone.`);
      if (!confirmed) return;
      try {
        await window.TrackDB.deletePost(id, wholeEvent);
        showToast("Event deleted.");
        if (redirectAfter) {
          setTimeout(() => {
            window.location.href = redirectAfter;
          }, 350);
        }
      } catch (err) {
        showToast(formatError(err));
      }
      return;
    }

    // 9. Personal Practice Log Edit / Cancel / Delete
    const editPracticeLogBtn = target.closest("[data-edit-practice-log]");
    if (editPracticeLogBtn) {
      const log = JSON.parse(editPracticeLogBtn.dataset.editPracticeLog);
      const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = val ?? "";
      };
      setVal("log-id", log.id || "");
      setVal("log-metric", log.metric || "");
      setVal("log-sport", log.sport || "");
      setVal("log-value", log.value || "");
      setVal("log-date", log.date || "");
      setVal("log-note", log.note || "");

      const submitBtn = document.getElementById("practice-log-submit-btn");
      const cancelBtn = document.getElementById("practice-log-cancel-edit");
      if (submitBtn) submitBtn.textContent = "Update Log";
      if (cancelBtn) cancelBtn.classList.remove("hidden");

      const metricInput = document.getElementById("log-metric");
      if (metricInput) metricInput.focus();
      return;
    }

    if (target.closest("#practice-log-cancel-edit")) {
      resetPracticeLogForm();
      return;
    }

    const deletePracticeLogBtn = target.closest("[data-delete-practice-log]");
    if (deletePracticeLogBtn) {
      const id = deletePracticeLogBtn.dataset.deletePracticeLog;
      const metric = deletePracticeLogBtn.dataset.logMetric || "this entry";
      const confirmed = await openConfirmDialog(`Delete "${metric}" from your practice log?`);
      if (!confirmed) return;
      try {
        await window.TrackDB.deletePersonalPracticeLog(id);
        if (document.getElementById("log-id")?.value === id) {
          resetPracticeLogForm();
        }
        showToast("Practice log deleted.");
      } catch (err) {
        showToast(formatError(err));
      }
    }
  });

  // ==========================================
  // FORM SUBMISSIONS
  // ==========================================
  // Intercepts HTML form `submit` events (`e.preventDefault()`), reads inputs
  // using `FormData`, validates fields, and calls `window.TrackDB.*` async functions.

  // A. Student Team Enrollment Form (PART 4)
  if (teamEnrollForm) {
    teamEnrollForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const postId = String(teamEnrollPostIdInput?.value || activeTeamEnrollPostId || "").trim();
      const selectedRadio = teamEnrollForm.querySelector('input[name="teamId"]:checked');
      const teamId = selectedRadio ? String(selectedRadio.value || "").trim() : "";

      if (teamEnrollError) {
        teamEnrollError.textContent = "";
        teamEnrollError.classList.add("hidden");
      }

      if (!postId || !teamId) {
        if (teamEnrollError) {
          teamEnrollError.textContent = "Please select an available team to enroll.";
          teamEnrollError.classList.remove("hidden");
        }
        return;
      }

      if (teamEnrollSubmitBtn) teamEnrollSubmitBtn.disabled = true;
      try {
        const result = await window.TrackDB.enrollInEvent(postId, teamId);
        activeTeamEnrollPostId = "";
        closeModal(teamEnrollModal);
        showToast(
          result.teamName
            ? `Applied to "${result.postTitle}" (${result.teamName}).`
            : `Applied to "${result.postTitle}".`
        );
      } catch (err) {
        const msg = formatError(err);
        if (teamEnrollError) {
          teamEnrollError.textContent = msg;
          teamEnrollError.classList.remove("hidden");
        } else {
          showToast(msg);
        }
      } finally {
        if (teamEnrollSubmitBtn) teamEnrollSubmitBtn.disabled = false;
      }
    });
  }

  // B. Admin Finalize Event Results & Award Points (PART 5)
  // Delegated because `#finalize-results-form` is dynamically injected on /admin/events/:id
  document.addEventListener("submit", async (e) => {
    const form = e.target instanceof HTMLFormElement ? e.target : null;
    if (!form || form.id !== "finalize-results-form") return;
    e.preventDefault();

    const postId = form.dataset.postId;
    if (!postId || !window.TrackDB) return;

    const formData = new FormData(form);
    const resultSummary = String(formData.get("resultSummary") || "").trim();
    const bonusPlayerUids = formData.getAll("bonusPlayerUids").map((u) => String(u)).filter(Boolean);

    const confirmed = await openConfirmDialog(
      `Finalize results and award performance points? Every participant will receive 1.0 base point and ${bonusPlayerUids.length} selected ${
        bonusPlayerUids.length === 1 ? "player" : "players"
      } will receive +0.5 bonus (1.5 pts total). This can only be done once.`
    );
    if (!confirmed) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Finalizing & Saving Points...";
    }

    try {
      const res = await window.TrackDB.finalizeEventResults(postId, {
        bonusPlayerUids,
        resultSummary
      });
      showToast(
        `Results finalized! Awarded points to ${res.awardedCount} ${
          res.awardedCount === 1 ? "student" : "students"
        } (${res.bonusCount} bonus).`
      );
    } catch (err) {
      showToast(formatError(err));
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Finalize Results & Award Points";
      }
    }
  });

  // C. Admin Event Create / Update Form (PART 2)
  if (postForm) {
    postForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (postFormError) {
        postFormError.textContent = "";
        postFormError.classList.add("hidden");
      }

      const formData = new FormData(postForm);
      const id = String(formData.get("postId") || formData.get("id") || "").trim();
      const participationType = !sportSection.disabled && radioTeam?.checked ? "team" : "individual";
      const eventTime = String(formData.get("eventTime") || "").trim();
      const endTime = String(formData.get("endTime") || "").trim();

      if (eventTime && endTime && endTime <= eventTime) {
        if (postFormError) {
          postFormError.textContent = "End time must be after start time.";
          postFormError.classList.remove("hidden");
        }
        return;
      }

      const teams = participationType === "team" ? collectTeamsFromForm() : [];
      if (participationType === "team") {
        if (teams.length === 0 || teams.some((t) => !t.name)) {
          if (postFormError) {
            postFormError.textContent = "Please provide a name and capacity for every team.";
            postFormError.classList.remove("hidden");
          }
          return;
        }
      }

      const payload = {
        title: String(formData.get("title") || "").trim(),
        category: String(formData.get("category") || "Sports Event").trim(),
        sportName: String(formData.get("sportName") || "").trim(),
        sportId: String(formData.get("sportId") || "all").trim(),
        place: String(formData.get("place") || "").trim(),
        body: String(formData.get("body") || "").trim(),
        eventDate: String(formData.get("eventDate") || "").trim(),
        eventTime,
        endTime,
        registrationDeadline: String(formData.get("registrationDeadline") || "").trim(),
        eventStatus: String(formData.get("eventStatus") || "Upcoming").trim(),
        criteria: String(formData.get("criteria") || "").trim(),
        participationType,
        teams: participationType === "team" ? teams : undefined
      };

      if (postFormSubmitBtn) postFormSubmitBtn.disabled = true;
      try {
        if (id) {
          await window.TrackDB.updatePost(id, payload, postForm.dataset.scope === "group");
          showToast("Event updated successfully.");
        } else {
          await window.TrackDB.createPost({ ...payload, additionalSports: readExtraSports() });
          discardDraft(activeDraftKey);
          showToast("Event published successfully.");
        }
        closeModal(postModal);
        postForm.reset();
      } catch (err) {
        const msg = formatError(err);
        if (postFormError) {
          postFormError.textContent = msg;
          postFormError.classList.remove("hidden");
        } else {
          showToast(msg);
        }
      } finally {
        if (postFormSubmitBtn) postFormSubmitBtn.disabled = false;
      }
    });
  }

  // D. Student Personal Practice Log Form (/student)
  const perfLogForm = document.getElementById("performance-log-form");

  /**
   * Prefills `#log-date` with today's YYYY-MM-DD date if the input is currently empty.
   */
  function setTodayDateOnLogForm() {
    const dateInput = document.getElementById("log-date");
    if (dateInput && !dateInput.value) {
      dateInput.value = new Date().toISOString().slice(0, 10);
    }
  }

  /**
   * Resets the Student Practice Log form back to "Add New Log" state after editing or saving.
   */
  function resetPracticeLogForm() {
    if (!perfLogForm) return;
    perfLogForm.reset();
    const idInput = document.getElementById("log-id");
    if (idInput) idInput.value = "";
    const submitBtn = document.getElementById("practice-log-submit-btn");
    const cancelBtn = document.getElementById("practice-log-cancel-edit");
    if (submitBtn) submitBtn.textContent = "Add to Practice Log";
    if (cancelBtn) cancelBtn.classList.add("hidden");
    setTodayDateOnLogForm();
  }

  if (perfLogForm) {
    setTodayDateOnLogForm();
    perfLogForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const formData = new FormData(perfLogForm);
      const id = String(formData.get("id") || "").trim();
      const payload = {
        id: id || undefined,
        metric: String(formData.get("metric") || "").trim(),
        sport: String(formData.get("sport") || "").trim(),
        value: String(formData.get("value") || "").trim(),
        date: String(formData.get("date") || "").trim(),
        note: String(formData.get("note") || "").trim()
      };
      const submitBtn = document.getElementById("practice-log-submit-btn");
      if (submitBtn) submitBtn.disabled = true;
      try {
        await window.TrackDB.savePersonalPracticeLog(payload);
        resetPracticeLogForm();
        showToast(id ? "Practice log updated." : "Practice log saved.");
      } catch (err) {
        showToast(formatError(err));
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // E. Admin Student Create / Update Form
  if (studentForm) {
    studentForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = Object.fromEntries(new FormData(studentForm).entries());
      const id = payload.id;
      try {
        if (id) {
          await window.TrackDB.updateStudent(id, payload);
          showToast("Student updated.");
        } else {
          await window.TrackDB.createStudent(payload);
          showToast("Student added.");
        }
        closeModal(studentModal);
        studentForm.reset();
      } catch (err) {
        showToast(formatError(err));
      }
    });
  }

  // G. Admin Schedule Match Form
  if (matchForm) {
    matchForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const matchErrEl = document.getElementById("match-form-error");
      const matchSubmitBtn = document.getElementById("match-form-submit-btn");
      if (matchErrEl) {
        matchErrEl.textContent = "";
        matchErrEl.classList.add("hidden");
      }
      const payload = Object.fromEntries(new FormData(matchForm).entries());
      if (matchSubmitBtn) matchSubmitBtn.disabled = true;
      try {
        await window.TrackDB.scheduleMatch(payload);
        closeModal(matchModal);
        matchForm.reset();
        showToast("Match published successfully.");
      } catch (err) {
        const msg = formatError(err);
        if (matchErrEl) {
          matchErrEl.textContent = msg;
          matchErrEl.classList.remove("hidden");
        } else {
          showToast(msg);
        }
      } finally {
        if (matchSubmitBtn) matchSubmitBtn.disabled = false;
      }
    });
  }

  // H. Admin Record Match Score Form
  if (resultForm) {
    resultForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = Object.fromEntries(new FormData(resultForm).entries());
      try {
        await window.TrackDB.recordMatchResult(payload);
        closeModal(resultModal);
        resultForm.reset();
        showToast("Score saved.");
      } catch (err) {
        showToast(formatError(err));
      }
    });
  }

  // Escape key closes modals
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const homeEventModal = document.getElementById("home-event-detail-modal");
    [
      confirmModal,
      studentModal,
      matchModal,
      resultModal,
      postModal,
      teamEnrollModal,
      studentDetailModal,
      homeEventModal
    ].forEach((m) => {
      if (m && !m.classList.contains("hidden")) {
        if (m === confirmModal) closeConfirmDialog(false);
        else {
          if (m === teamEnrollModal) activeTeamEnrollPostId = "";
          closeModal(m);
        }
      }
    });
  });
})();
