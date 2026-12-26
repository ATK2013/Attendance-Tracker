/*
 * Atharv Gurukul Attendance — app logic
 */
(function () {
  "use strict";

  const Store = window.Store;
  const RISK_THRESHOLD = 75;   // % below which a student "needs attention"
  const RISK_MIN_DAYS = 3;     // ignore students with fewer marked days

  /* ---------- Tiny helpers ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const pad = (n) => String(n).padStart(2, "0");
  const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fromISO = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const todayISO = () => toISO(new Date());
  const shiftISO = (s, days) => { const d = fromISO(s); d.setDate(d.getDate() + days); return toISO(d); };
  const prettyDate = (s) => fromISO(s).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

  const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  const AVATAR_GRADIENTS = [
    ["#4f8ff7", "#7a80f2"], ["#7a80f2", "#a46be6"], ["#34c08a", "#4f8ff7"],
    ["#a46be6", "#d77aa6"], ["#22b39b", "#34c08a"], ["#5b9df9", "#22b39b"],
  ];
  const avatarStyle = (name) => {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const [a, b] = AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length];
    return `background:linear-gradient(135deg,${a},${b})`;
  };

  const ICON = {
    check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4h6v3"/></svg>',
  };

  /* ---------- App state ---------- */
  let user = null;
  let classes = [];              // [{ id, name, createdAt }]
  let currentClassId = null;
  let state = { students: [], attendance: {} };  // the current class's data
  let selectedDate = todayISO();
  let filter = "all";
  let query = "";
  let authMode = "signin";

  const lastClassKey = (uid) => "agat.lastClass." + uid;
  const currentClass = () => classes.find((c) => c.id === currentClassId) || null;

  // Turn a Firestore/Store error into a message that points at the real fix.
  function storeErrorMessage(err, fallback) {
    const code = (err && err.code) || "";
    if (code === "permission-denied")
      return "Saving was blocked by your database rules. In Firebase, open Firestore Database → Rules, paste the rules from firestore.rules and click Publish.";
    if (code === "unavailable" || code === "failed-precondition")
      return "Couldn't reach the database. Make sure you created a Firestore database (in production mode) and that you're online.";
    if (code === "not-found")
      return "Database not found. In Firebase, open Firestore Database and click Create database.";
    return fallback;
  }

  /* ======================================================
     Toasts & confirm dialog
     ====================================================== */
  function toast(msg, type = "info", action) {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="dot"></span><span>${esc(msg)}</span>`;
    if (action) {
      const b = document.createElement("button");
      b.textContent = action.label;
      b.onclick = () => { action.run(); dismiss(); };
      el.appendChild(b);
    }
    const box = $("#toasts");
    while (box.children.length >= 2) box.firstElementChild.remove();
    box.appendChild(el);
    const dismiss = () => { el.classList.add("out"); setTimeout(() => el.remove(), 300); };
    setTimeout(dismiss, action ? 6000 : 3200);
  }

  function confirmDialog(title, text, okLabel = "Remove") {
    const dlg = $("#confirm-dialog");
    $("#confirm-title").textContent = title;
    $("#confirm-text").textContent = text;
    $("#confirm-ok").textContent = okLabel;
    return new Promise((resolve) => {
      dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true });
      dlg.showModal();
    });
  }

  // Returns the typed string on confirm, or null on cancel.
  function promptDialog(title, label, value = "", placeholder = "", okLabel = "Save") {
    const dlg = $("#prompt-dialog");
    const input = $("#prompt-input");
    $("#prompt-title").textContent = title;
    $("#prompt-label").textContent = label;
    $("#prompt-ok").textContent = okLabel;
    input.value = value;
    input.placeholder = placeholder;
    input.maxLength = 60;
    return new Promise((resolve) => {
      dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok" ? input.value : null), { once: true });
      dlg.showModal();
      requestAnimationFrame(() => { input.focus(); input.select(); });
    });
  }

  /* ======================================================
     Auth screen
     ====================================================== */
  const AUTH_MESSAGES = {
    "auth/invalid-credential": "That email and password don't match. Please try again.",
    "auth/wrong-password": "That email and password don't match. Please try again.",
    "auth/user-not-found": "No account found with that email.",
    "auth/email-already-in-use": "An account with this email already exists — try signing in.",
    "auth/weak-password": "Please choose a password with at least 6 characters.",
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/too-many-requests": "Too many attempts. Please wait a moment and try again.",
    "auth/network-request-failed": "Network error — check your internet connection.",
    "auth/operation-not-allowed": "Email/password sign-in isn't enabled in Firebase yet (see FIREBASE_SETUP.md).",
    "auth/missing-email": "Enter your email above first.",
    "local/no-reset": "Password reset needs Firebase. In demo mode, just create a new account.",
    "local/no-google": "Google sign-in needs Firebase to be connected.",
    "auth/popup-blocked": "Your browser blocked the Google pop-up. Please allow pop-ups for this site and try again.",
    "auth/unauthorized-domain": "This website isn't authorised for login yet. Add its domain in Firebase → Authentication → Settings → Authorized domains.",
    "auth/account-exists-with-different-credential": "An account with this email already exists. Sign in with your email and password instead.",
  };
  const authMessage = (err) => AUTH_MESSAGES[err && err.code] || (err && err.message) || "Something went wrong.";

  function setAuthMode(mode) {
    authMode = mode;
    $(".tabs").dataset.mode = mode;
    $$(".tab").forEach((t) => {
      const on = t.dataset.mode === mode;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", on);
    });
    $$(".signup-only").forEach((el) => (el.hidden = mode !== "signup"));
    $$(".signin-only").forEach((el) => (el.hidden = mode !== "signin"));
    $("#auth-submit .btn-text").textContent = mode === "signup" ? "Create account" : "Sign in";
    $("#auth-password").autocomplete = mode === "signup" ? "new-password" : "current-password";
    setAuthError("");
  }

  function setAuthError(msg, ok = false) {
    const el = $("#auth-error");
    el.textContent = msg;
    el.classList.toggle("ok", ok);
  }

  function bindAuth() {
    $$(".tab").forEach((t) => t.addEventListener("click", () => setAuthMode(t.dataset.mode)));

    $("#pw-toggle").addEventListener("click", () => {
      const input = $("#auth-password");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      $("#pw-toggle").textContent = show ? "Hide" : "Show";
    });

    $("#auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("#auth-name").value.trim();
      const email = $("#auth-email").value.trim();
      const password = $("#auth-password").value;

      if (!/^\S+@\S+\.\S+$/.test(email)) return setAuthError(AUTH_MESSAGES["auth/invalid-email"]);
      if (password.length < 6) return setAuthError(AUTH_MESSAGES["auth/weak-password"]);
      if (authMode === "signup" && !name) return setAuthError("Please tell us your name.");

      const btn = $("#auth-submit");
      btn.classList.add("loading");
      setAuthError("");
      try {
        if (authMode === "signup") {
          const u = await Store.signUp(name, email, password);
          if (user && u) { user.name = u.name; renderUser(); }
        } else {
          await Store.signIn(email, password);
        }
      } catch (err) {
        setAuthError(authMessage(err));
      } finally {
        btn.classList.remove("loading");
      }
    });

    $("#google-area").hidden = Store.mode !== "firebase";
    $("#google-btn").addEventListener("click", async () => {
      const btn = $("#google-btn");
      btn.classList.add("loading");
      setAuthError("");
      try {
        await Store.signInWithGoogle();
      } catch (err) {
        const quiet = ["auth/popup-closed-by-user", "auth/cancelled-popup-request"];
        if (!quiet.includes(err && err.code)) setAuthError(authMessage(err));
      } finally {
        btn.classList.remove("loading");
      }
    });

    $("#forgot-btn").addEventListener("click", async () => {
      const email = $("#auth-email").value.trim();
      if (!email) return setAuthError(AUTH_MESSAGES["auth/missing-email"]);
      try {
        await Store.resetPassword(email);
        setAuthError("Password reset email sent — check your inbox.", true);
      } catch (err) {
        setAuthError(authMessage(err));
      }
    });

    $("#year").textContent = new Date().getFullYear();
  }

  /* ======================================================
     Data operations
     ====================================================== */
  const recordsFor = (date) => state.attendance[date] || {};
  const statusOf = (date, id) => recordsFor(date)[id] || null;
  const sortedStudents = () => [...state.students].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

  async function setStatuses(date, updates) {
    const before = { ...recordsFor(date) };
    const next = { ...before };
    Object.entries(updates).forEach(([id, s]) => { if (s) next[id] = s; else delete next[id]; });
    state.attendance[date] = next;
    if (!Object.keys(next).length) delete state.attendance[date];
    render();
    try {
      await Store.setStatuses(user.uid, currentClassId, date, updates, state);
    } catch (err) {
      console.error(err);
      state.attendance[date] = before;
      render();
      toast(storeErrorMessage(err, "Couldn't save — please check your connection."), "error");
    }
    return before;
  }

  async function addStudents(names) {
    if (!currentClassId) return toast("Create a class first, then add students.");
    const existing = new Set(state.students.map((s) => s.name.toLowerCase()));
    const fresh = [];
    names.forEach((n) => {
      const name = n.replace(/\s+/g, " ").trim().slice(0, 80);
      if (name && !existing.has(name.toLowerCase())) {
        existing.add(name.toLowerCase());
        fresh.push({ id: Store.newId(user.uid), name, createdAt: Date.now() });
      }
    });
    if (!fresh.length) {
      toast(names.length > 1 ? "Those students are already on the list." : "That student is already on the list.");
      return;
    }
    state.students.push(...fresh);
    render();
    try {
      await Store.addStudents(user.uid, currentClassId, fresh, state);
      toast(fresh.length === 1 ? `${fresh[0].name} added` : `${fresh.length} students added`, "success");
    } catch (err) {
      console.error(err);
      const ids = new Set(fresh.map((s) => s.id));
      state.students = state.students.filter((s) => !ids.has(s.id));
      render();
      toast(storeErrorMessage(err, "Couldn't add student — please try again."), "error");
    }
  }

  async function removeStudent(id) {
    const student = state.students.find((s) => s.id === id);
    if (!student) return;
    const ok = await confirmDialog(`Remove ${student.name}?`, "Their attendance history will be deleted too. This can't be undone.");
    if (!ok) return;

    const snapshot = JSON.parse(JSON.stringify(state));
    const dates = Object.keys(state.attendance).filter((d) => id in state.attendance[d]);
    state.students = state.students.filter((s) => s.id !== id);
    dates.forEach((d) => {
      delete state.attendance[d][id];
      if (!Object.keys(state.attendance[d]).length) delete state.attendance[d];
    });

    const row = $(`.student[data-id="${CSS.escape(id)}"]`);
    if (row) { row.classList.add("removing"); await new Promise((r) => setTimeout(r, 220)); }
    render();
    try {
      await Store.removeStudent(user.uid, currentClassId, id, dates, state);
      toast(`${student.name} removed`);
    } catch (err) {
      console.error(err);
      state = snapshot;
      render();
      toast(storeErrorMessage(err, "Couldn't remove student — please try again."), "error");
    }
  }

  /* ======================================================
     Classes
     ====================================================== */
  async function loadClass(classId) {
    currentClassId = classId;
    if (user) localStorage.setItem(lastClassKey(user.uid), classId);
    try {
      state = await Store.loadClass(user.uid, classId);
    } catch (err) {
      console.error(err);
      state = { students: [], attendance: {} };
      toast(storeErrorMessage(err, "Couldn't load this class."), "error");
    }
    selectedDate = todayISO();
    query = "";
    const search = $("#search-input");
    if (search) search.value = "";
    renderClasses();
    render();
  }

  async function createClass() {
    const name = await promptDialog("New class", "Class name", "", "e.g. Grade 5 — Section A", "Create");
    if (name == null) return;
    const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!clean) return;
    const cls = { id: Store.newId(user.uid), name: clean, createdAt: Date.now() };
    classes.push(cls);
    renderClasses();
    try {
      await Store.addClass(user.uid, cls);
      await loadClass(cls.id);
      toast(`Class "${clean}" created`, "success");
    } catch (err) {
      console.error(err);
      classes = classes.filter((c) => c.id !== cls.id);
      renderClasses();
      toast(storeErrorMessage(err, "Couldn't create the class — please try again."), "error");
    }
  }

  async function renameCurrentClass() {
    const cls = currentClass();
    if (!cls) return;
    const name = await promptDialog("Rename class", "Class name", cls.name, "", "Save");
    if (name == null) return;
    const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!clean || clean === cls.name) return;
    const prev = cls.name;
    cls.name = clean;
    renderClasses();
    try {
      await Store.renameClass(user.uid, cls.id, clean);
      toast("Class renamed", "success");
    } catch (err) {
      console.error(err);
      cls.name = prev;
      renderClasses();
      toast(storeErrorMessage(err, "Couldn't rename the class."), "error");
    }
  }

  async function deleteCurrentClass() {
    const cls = currentClass();
    if (!cls) return;
    if (classes.length <= 1) return toast("You need at least one class. Create another first.");
    const ok = await confirmDialog(`Delete "${cls.name}"?`, "Every student and all attendance in this class will be permanently deleted.", "Delete class");
    if (!ok) return;
    try {
      await Store.deleteClass(user.uid, cls.id);
      classes = classes.filter((c) => c.id !== cls.id);
      await loadClass(classes[0].id);
      toast(`Class "${cls.name}" deleted`);
    } catch (err) {
      console.error(err);
      toast(storeErrorMessage(err, "Couldn't delete the class — please try again."), "error");
    }
  }

  function renderClasses() {
    const sel = $("#class-select");
    if (!sel) return;
    const ordered = [...classes].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    sel.innerHTML = ordered.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
    sel.value = currentClassId || "";
    const cls = currentClass();
    $("#class-count").textContent = classes.length === 1 ? "1 class" : `${classes.length} classes`;
    $("#rename-class-btn").disabled = !cls;
    $("#delete-class-btn").disabled = classes.length <= 1;
  }

  /* ---------- Extra feature 1: Mark all present (with undo) ---------- */
  async function markAllPresent() {
    if (!state.students.length) return toast("Add some students first.");
    const updates = {};
    state.students.forEach((s) => { if (statusOf(selectedDate, s.id) !== "present") updates[s.id] = "present"; });
    if (!Object.keys(updates).length) return toast("Everyone is already marked here.");
    const date = selectedDate;
    const before = await setStatuses(date, updates);
    toast(`Marked ${Object.keys(updates).length} as here`, "success", {
      label: "Undo",
      run: () => {
        const revert = {};
        Object.keys(updates).forEach((id) => { revert[id] = before[id] || null; });
        setStatuses(date, revert);
      },
    });
  }

  /* ---------- Extra feature 2: Attendance insights ---------- */
  function studentStats() {
    const stats = {};
    state.students.forEach((s) => (stats[s.id] = { present: 0, absent: 0 }));
    Object.values(state.attendance).forEach((rec) => {
      Object.entries(rec).forEach(([id, status]) => {
        if (stats[id] && (status === "present" || status === "absent")) stats[id][status]++;
      });
    });
    Object.values(stats).forEach((st) => {
      st.total = st.present + st.absent;
      st.rate = st.total ? Math.round((st.present / st.total) * 100) : null;
    });
    return stats;
  }

  /* ---------- Extra feature 3: Export full register to CSV ---------- */
  function exportCSV() {
    if (!state.students.length) return toast("Nothing to export yet — add some students first.");
    const dates = Object.keys(state.attendance).sort();
    const stats = studentStats();
    const cell = (v) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = [["Student", ...dates, "Days Present", "Days Absent", "Attendance %"]];
    sortedStudents().forEach((s) => {
      const st = stats[s.id];
      rows.push([
        s.name,
        ...dates.map((d) => ({ present: "P", absent: "A" }[statusOf(d, s.id)] || "")),
        st.present, st.absent, st.rate == null ? "" : st.rate + "%",
      ]);
    });
    const csv = "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const cls = currentClass();
    const slug = (cls ? cls.name : "attendance").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "attendance";
    const a = Object.assign(document.createElement("a"), { href: url, download: `atharv-gurukul-${slug}-${todayISO()}.csv` });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Exported ${state.students.length} students × ${dates.length} days`, "success");
  }

  /* ---------- Month helpers ---------- */
  const monthKey = (iso) => iso.slice(0, 7);                       // "YYYY-MM"
  const monthOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const daysInMonth = (ym) => { const [y, m] = ym.split("-").map(Number); return new Date(y, m, 0).getDate(); };
  const monthLabel = (ym) => { const [y, m] = ym.split("-").map(Number); return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" }); };
  const csvCell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

  function downloadCSV(filename, rows) {
    const csv = "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: filename });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---------- Extra feature 4: Student profile + attendance history ---------- */
  let profileStudentId = null;

  function openProfile(id) {
    const student = state.students.find((s) => s.id === id);
    if (!student) return;
    profileStudentId = id;

    // All this student's records, newest first.
    const history = Object.keys(state.attendance)
      .filter((d) => state.attendance[d][id] === "present" || state.attendance[d][id] === "absent")
      .sort((a, b) => b.localeCompare(a))
      .map((d) => ({ date: d, status: state.attendance[d][id] }));

    const present = history.filter((h) => h.status === "present").length;
    const absent = history.length - present;
    const rate = history.length ? Math.round((present / history.length) * 100) : null;

    // Per-month breakdown, newest month first.
    const byMonth = {};
    history.forEach((h) => {
      const k = monthKey(h.date);
      (byMonth[k] = byMonth[k] || { present: 0, absent: 0 })[h.status]++;
    });
    const months = Object.keys(byMonth).sort((a, b) => b.localeCompare(a));

    $("#profile-avatar").style.cssText = avatarStyle(student.name);
    $("#profile-avatar").textContent = initials(student.name);
    $("#profile-name").textContent = student.name;
    $("#profile-sub").textContent = currentClass() ? currentClass().name : "";

    $("#profile-tiles").innerHTML = `
      <div class="ptile"><span class="pt-val ${rate != null && rate < RISK_THRESHOLD ? "warn" : "good"}">${rate == null ? "—" : rate + "%"}</span><span class="pt-label">Attendance</span></div>
      <div class="ptile"><span class="pt-val good">${present}</span><span class="pt-label">Present</span></div>
      <div class="ptile"><span class="pt-val bad">${absent}</span><span class="pt-label">Absent</span></div>
      <div class="ptile"><span class="pt-val">${history.length}</span><span class="pt-label">Days marked</span></div>`;

    $("#profile-months").innerHTML = months.length
      ? `<p class="mini-title">By month</p>` + months.map((k) => {
          const m = byMonth[k], t = m.present + m.absent, r = t ? Math.round((m.present / t) * 100) : 0;
          return `<div class="pmonth"><span class="pm-name">${esc(monthLabel(k))}</span>
            <span class="pm-bar ${r < RISK_THRESHOLD ? "low" : ""}"><i style="width:${r}%"></i></span>
            <span class="pm-rate">${r}%</span><span class="pm-days">${m.present}/${t}</span></div>`;
        }).join("")
      : "";

    $("#profile-history").innerHTML = history.length
      ? `<p class="mini-title">Every day recorded</p><ul class="phist">` + history.map((h) =>
          `<li class="ph-row ${h.status}"><span class="ph-date">${esc(prettyDate(h.date))}</span>
            <span class="ph-badge">${h.status === "present" ? ICON.check + "Here" : ICON.x + "Absent"}</span></li>`
        ).join("") + `</ul>`
      : `<div class="empty"><h4>No attendance yet</h4><p>Mark ${esc(student.name.split(" ")[0])} Here or Absent to start a history.</p></div>`;

    $("#profile-dialog").showModal();
  }

  /* ---------- Extra feature 5: Monthly report for all students ---------- */
  let reportMonth = monthOf(new Date());

  function renderReport() {
    const ym = reportMonth;
    const n = daysInMonth(ym);
    const [y, m] = ym.split("-").map(Number);
    const students = sortedStudents();
    $("#report-month").value = ym;
    $("#report-title-month").textContent = monthLabel(ym);
    $("#report-class").textContent = currentClass() ? currentClass().name : "";

    if (!students.length) {
      $("#report-body").innerHTML = `<div class="empty"><h4>No students</h4><p>Add students to this class to build a report.</p></div>`;
      return;
    }

    const dayCols = Array.from({ length: n }, (_, i) => i + 1);
    const iso = (day) => `${y}-${pad(m)}-${pad(day)}`;
    const isWeekend = (day) => { const wd = new Date(y, m - 1, day).getDay(); return wd === 0 || wd === 6; };

    // Totals per student for the month.
    let classPresent = 0, classMarked = 0;
    const rowData = students.map((s) => {
      let p = 0, a = 0;
      dayCols.forEach((day) => {
        const st = state.attendance[iso(day)] && state.attendance[iso(day)][s.id];
        if (st === "present") p++; else if (st === "absent") a++;
      });
      classPresent += p; classMarked += p + a;
      return { s, p, a, rate: p + a ? Math.round((p / (p + a)) * 100) : null };
    });
    const classRate = classMarked ? Math.round((classPresent / classMarked) * 100) : null;

    const head = `<tr><th class="sticky-col">Student</th>${dayCols.map((d) =>
      `<th class="${isWeekend(d) ? "we" : ""}">${d}</th>`).join("")}<th>P</th><th>A</th><th>%</th></tr>`;

    const body = rowData.map(({ s, p, a, rate }) => {
      const cells = dayCols.map((day) => {
        const st = state.attendance[iso(day)] && state.attendance[iso(day)][s.id];
        const mark = st === "present" ? "P" : st === "absent" ? "A" : "";
        return `<td class="cell ${st || ""} ${isWeekend(day) ? "we" : ""}" title="${esc(prettyDate(iso(day)))}">${mark}</td>`;
      }).join("");
      return `<tr><th class="sticky-col" title="${esc(s.name)}">${esc(s.name)}</th>${cells}
        <td class="num good">${p}</td><td class="num bad">${a}</td>
        <td class="num ${rate != null && rate < RISK_THRESHOLD ? "warn" : ""}">${rate == null ? "—" : rate + "%"}</td></tr>`;
    }).join("");

    const foot = `<tr class="report-total"><th class="sticky-col">Class average</th>
      <td colspan="${n}"></td><td class="num">${classPresent}</td>
      <td class="num">${classMarked - classPresent}</td><td class="num">${classRate == null ? "—" : classRate + "%"}</td></tr>`;

    $("#report-body").innerHTML =
      `<div class="report-scroll"><table class="report-table"><thead>${head}</thead><tbody>${body}${foot}</tbody></table></div>
       <p class="report-legend"><span class="lg present">P</span> Present <span class="lg absent">A</span> Absent <span class="lg we-chip"></span> Weekend · blank = not marked</p>`;
  }

  function openReport() {
    reportMonth = monthOf(new Date());
    renderReport();
    $("#report-dialog").showModal();
  }

  function exportReportCSV() {
    const ym = reportMonth, n = daysInMonth(ym);
    const [y, m] = ym.split("-").map(Number);
    const students = sortedStudents();
    if (!students.length) return toast("No students to export.");
    const iso = (day) => `${y}-${pad(m)}-${pad(day)}`;
    const days = Array.from({ length: n }, (_, i) => i + 1);
    const rows = [[`Monthly report — ${monthLabel(ym)}${currentClass() ? " — " + currentClass().name : ""}`],
      ["Student", ...days.map(String), "Present", "Absent", "Attendance %"]];
    students.forEach((s) => {
      let p = 0, a = 0;
      const cells = days.map((day) => {
        const st = state.attendance[iso(day)] && state.attendance[iso(day)][s.id];
        if (st === "present") { p++; return "P"; }
        if (st === "absent") { a++; return "A"; }
        return "";
      });
      rows.push([s.name, ...cells, p, a, p + a ? Math.round((p / (p + a)) * 100) + "%" : ""]);
    });
    const slug = (currentClass() ? currentClass().name : "report").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "report";
    downloadCSV(`atharv-gurukul-${slug}-${ym}.csv`, rows);
    toast("Monthly report exported", "success");
  }

  /* ---------- Extra feature 6: Download / share a single student's report ---------- */
  const slugify = (s) => (s || "report").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "report";

  // Gather one student's full history and stats.
  function studentReport(id) {
    const student = state.students.find((s) => s.id === id);
    if (!student) return null;
    const history = Object.keys(state.attendance)
      .filter((d) => state.attendance[d][id] === "present" || state.attendance[d][id] === "absent")
      .sort((a, b) => b.localeCompare(a))
      .map((d) => ({ date: d, status: state.attendance[d][id] }));
    const present = history.filter((h) => h.status === "present").length;
    const absent = history.length - present;
    const rate = history.length ? Math.round((present / history.length) * 100) : null;
    const byMonth = {};
    history.forEach((h) => { const k = monthKey(h.date); (byMonth[k] = byMonth[k] || { present: 0, absent: 0 })[h.status]++; });
    const months = Object.keys(byMonth).sort((a, b) => b.localeCompare(a));
    return { student, history, present, absent, rate, byMonth, months, className: currentClass() ? currentClass().name : "" };
  }

  // A short plain-text summary (used for the share sheet / email body).
  function studentReportText(r) {
    const lines = [
      `Attendance report — ${r.student.name}`,
      r.className ? `Class: ${r.className}` : "",
      `Attendance: ${r.rate == null ? "—" : r.rate + "%"}  (Present ${r.present}, Absent ${r.absent}, ${r.history.length} days)`,
      "",
      ...r.months.map((k) => { const m = r.byMonth[k], t = m.present + m.absent; return `${monthLabel(k)}: ${t ? Math.round((m.present / t) * 100) : 0}% (${m.present}/${t})`; }),
      "",
      `From Atharv Gurukul Attendance`,
    ];
    return lines.filter((l) => l !== "").join("\n");
  }

  // A self-contained, printable HTML report (opens in any browser; print → PDF).
  function studentReportHTML(r) {
    const e = esc;
    const genDate = new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
    const monthRows = r.months.map((k) => {
      const m = r.byMonth[k], t = m.present + m.absent, rate = t ? Math.round((m.present / t) * 100) : 0;
      return `<tr><td>${e(monthLabel(k))}</td><td class="c">${m.present}</td><td class="c">${m.absent}</td><td class="c"><b>${rate}%</b></td></tr>`;
    }).join("");
    const histRows = r.history.map((h) =>
      `<tr class="${h.status}"><td>${e(prettyDate(h.date))}</td><td class="c tag">${h.status === "present" ? "Here" : "Absent"}</td></tr>`
    ).join("");
    const rateColor = r.rate == null ? "#66796f" : r.rate < RISK_THRESHOLD ? "#e0506a" : "#17a565";
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Attendance report — ${e(r.student.name)}</title>
<style>
  :root{color-scheme:light}
  *{box-sizing:border-box}
  body{font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;margin:0;background:#f1faf4;color:#12261b;padding:32px}
  .sheet{max-width:760px;margin:0 auto;background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 20px 60px -30px rgba(60,70,160,.35)}
  .top{background:linear-gradient(120deg,#4f8ff7,#7a80f2 48%,#a46be6);color:#fff;padding:28px 32px}
  .top h1{margin:0;font-size:1.5rem;letter-spacing:-.02em}
  .top p{margin:4px 0 0;opacity:.9;font-size:.9rem}
  .body{padding:28px 32px}
  .tiles{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:24px}
  .tile{flex:1;min-width:120px;background:#f1faf4;border-radius:14px;padding:14px 16px;text-align:center}
  .tile b{display:block;font-size:1.8rem;letter-spacing:-.03em}
  .tile span{font-size:.78rem;color:#66796f;font-weight:600}
  h2{font-size:.78rem;text-transform:uppercase;letter-spacing:.08em;color:#66796f;margin:24px 0 10px}
  table{width:100%;border-collapse:collapse;font-size:.9rem}
  th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e6efe9}
  th{font-size:.74rem;text-transform:uppercase;letter-spacing:.05em;color:#66796f}
  td.c{text-align:center}
  tr.present td.tag{color:#17a565;font-weight:700}
  tr.absent td.tag{color:#e0506a;font-weight:700}
  .foot{padding:18px 32px;color:#66796f;font-size:.8rem;border-top:1px solid #e6efe9;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}
  @media print{body{padding:0;background:#fff}.sheet{box-shadow:none;max-width:none}.noprint{display:none}}
</style></head>
<body>
  <div class="sheet">
    <div class="top">
      <h1>${e(r.student.name)}</h1>
      <p>Attendance report${r.className ? " · " + e(r.className) : ""} · Atharv Gurukul</p>
    </div>
    <div class="body">
      <div class="tiles">
        <div class="tile"><b style="color:${rateColor}">${r.rate == null ? "—" : r.rate + "%"}</b><span>Attendance</span></div>
        <div class="tile"><b style="color:#17a565">${r.present}</b><span>Present</span></div>
        <div class="tile"><b style="color:#e0506a">${r.absent}</b><span>Absent</span></div>
        <div class="tile"><b>${r.history.length}</b><span>Days marked</span></div>
      </div>
      ${r.months.length ? `<h2>By month</h2><table><thead><tr><th>Month</th><th class="c">Present</th><th class="c">Absent</th><th class="c">Rate</th></tr></thead><tbody>${monthRows}</tbody></table>` : ""}
      ${r.history.length ? `<h2>Every day recorded</h2><table><thead><tr><th>Date</th><th class="c">Status</th></tr></thead><tbody>${histRows}</tbody></table>` : `<p style="color:#66796f">No attendance recorded yet.</p>`}
    </div>
    <div class="foot">
      <span>Generated ${e(genDate)}</span>
      <span class="noprint">Tip: press Ctrl/Cmd + P to save as PDF</span>
    </div>
  </div>
</body></html>`;
  }

  function downloadStudentReport() {
    const r = studentReport(profileStudentId);
    if (!r) return;
    const blob = new Blob([studentReportHTML(r)], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: `attendance-${slugify(r.student.name)}.html` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Report downloaded — open it to print or save as PDF", "success");
  }

  async function shareStudentReport() {
    const r = studentReport(profileStudentId);
    if (!r) return;
    const title = `Attendance report — ${r.student.name}`;
    const text = studentReportText(r);
    const file = new File([studentReportHTML(r)], `attendance-${slugify(r.student.name)}.html`, { type: "text/html" });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title, text });
      } else if (navigator.share) {
        await navigator.share({ title, text });
      } else {
        // Desktop fallback: open an email with the summary; the file can be attached from Downloads.
        downloadStudentReport();
        window.location.href = `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text + "\n\n(The full report was downloaded to your device — attach it to this email.)")}`;
      }
    } catch (err) {
      if (err && err.name === "AbortError") return; // user dismissed the share sheet
      console.error(err);
      toast("Couldn't open the share sheet. The report was downloaded instead.", "error");
      downloadStudentReport();
    }
  }

  /* ======================================================
     Rendering
     ====================================================== */
  function renderUser() {
    const name = user.name || user.email.split("@")[0];
    $("#user-name").textContent = name;
    $("#user-email").textContent = user.email;
    $("#user-avatar").textContent = initials(name);
    const h = new Date().getHours();
    const part = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
    $("#greeting").textContent = `${part}, ${name.split(" ")[0]}`;
  }

  function renderDate() {
    const today = todayISO();
    const isToday = selectedDate === today;
    $("#date-label").textContent = isToday ? `Today · ${fromISO(selectedDate).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : prettyDate(selectedDate);
    $("#date-input").value = selectedDate;
    $("#date-input").max = today;
    $("#next-day").disabled = selectedDate >= today;
    $("#next-day").style.opacity = selectedDate >= today ? 0.35 : 1;
    $("#today-btn").classList.toggle("is-today", isToday);
    $(".hero-title").textContent = isToday ? "Today's register" : "Register for " + fromISO(selectedDate).toLocaleDateString(undefined, { weekday: "long" });
  }

  function renderStats() {
    const rec = recordsFor(selectedDate);
    const total = state.students.length;
    let present = 0, absent = 0;
    state.students.forEach((s) => { if (rec[s.id] === "present") present++; else if (rec[s.id] === "absent") absent++; });
    const marked = present + absent;
    const rate = marked ? Math.round((present / marked) * 100) : 0;
    $("#stat-total").textContent = total;
    $("#stat-present").textContent = present;
    $("#stat-absent").textContent = absent;
    $("#stat-rate").textContent = marked ? rate + "%" : "—";
    $("#ring").style.setProperty("--p", rate);
    const unmarked = total - marked;
    $("#stat-unmarked").textContent = total === 0 ? "No students yet" : unmarked === 0 ? "All marked ✓" : `${unmarked} not marked`;
  }

  function renderList(stats) {
    const list = $("#student-list");
    const q = query.toLowerCase();
    const students = sortedStudents().filter((s) => {
      if (q && !s.name.toLowerCase().includes(q)) return false;
      const st = statusOf(selectedDate, s.id);
      if (filter === "present") return st === "present";
      if (filter === "absent") return st === "absent";
      if (filter === "unmarked") return !st;
      return true;
    });

    list.innerHTML = students.map((s, i) => {
      const status = statusOf(selectedDate, s.id);
      const st = stats[s.id];
      const low = st.rate != null && st.rate < RISK_THRESHOLD && st.total >= RISK_MIN_DAYS;
      const meta = st.rate == null
        ? "No attendance yet"
        : `<span class="s-bar ${low ? "low" : ""}"><i style="width:${st.rate}%"></i></span>${st.rate}% · ${st.present}/${st.total} days`;
      return `
        <li class="student ${status ? "is-" + status : ""}" data-id="${esc(s.id)}" style="animation-delay:${Math.min(i, 12) * 25}ms">
          <button class="s-open" data-action="open" aria-label="Open ${esc(s.name)}'s attendance history">
            <div class="s-avatar" style="${avatarStyle(s.name)}">${esc(initials(s.name))}</div>
            <div class="s-main">
              <div class="s-name" title="${esc(s.name)}">${esc(s.name)} <svg class="s-open-ico" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></div>
              <div class="s-meta">${meta}${low ? '<span class="badge-risk">Low</span>' : ""}</div>
            </div>
          </button>
          <div class="toggle" role="group" aria-label="Attendance for ${esc(s.name)}">
            <button class="t-present ${status === "present" ? "on" : ""}" data-action="present" aria-pressed="${status === "present"}">${ICON.check}<span>Here</span></button>
            <button class="t-absent ${status === "absent" ? "on" : ""}" data-action="absent" aria-pressed="${status === "absent"}">${ICON.x}<span>Absent</span></button>
          </div>
          <button class="del-btn" data-action="delete" aria-label="Remove ${esc(s.name)}" title="Remove student">${ICON.trash}</button>
        </li>`;
    }).join("");

    const empty = $("#empty-state");
    empty.hidden = students.length > 0;
    if (!state.students.length) {
      $("#empty-title").textContent = "No students yet";
      $("#empty-text").textContent = "Add your first student above to start taking attendance.";
    } else {
      $("#empty-title").textContent = "No matches";
      $("#empty-text").textContent = "No students match this search or filter.";
    }
  }

  function renderInsights(stats) {
    // Overall rate + days recorded
    let p = 0, t = 0;
    Object.values(stats).forEach((st) => { p += st.present; t += st.total; });
    $("#overall-rate").textContent = t ? Math.round((p / t) * 100) + "%" : "—";
    $("#days-recorded").textContent = Object.keys(state.attendance).filter((d) => Object.keys(state.attendance[d]).length).length;

    // Last 7 days (ending on the selected date)
    const ids = new Set(state.students.map((s) => s.id));
    let bars = "";
    for (let i = 6; i >= 0; i--) {
      const d = shiftISO(selectedDate, -i);
      const rec = recordsFor(d);
      let pr = 0, mk = 0;
      Object.entries(rec).forEach(([id, s]) => { if (ids.has(id)) { mk++; if (s === "present") pr++; } });
      const rate = mk ? Math.round((pr / mk) * 100) : 0;
      const label = fromISO(d).toLocaleDateString(undefined, { weekday: "narrow" });
      const tip = `${prettyDate(d)}: ${mk ? `${rate}% (${pr}/${mk})` : "no record"}`;
      bars += `
        <button class="wb ${mk ? "" : "none"} ${d === selectedDate ? "active" : ""}" data-date="${d}" title="${esc(tip)}" ${d > todayISO() ? "disabled" : ""}>
          <span class="wb-track"><span class="wb-fill" style="height:${mk ? Math.max(rate, 4) : 0}%"></span></span>
          <span class="wb-label">${esc(label)}</span>
        </button>`;
    }
    $("#week-bars").innerHTML = bars;

    // Students who need attention
    const risky = state.students
      .map((s) => ({ s, st: stats[s.id] }))
      .filter(({ st }) => st.rate != null && st.total >= RISK_MIN_DAYS && st.rate < RISK_THRESHOLD)
      .sort((a, b) => a.st.rate - b.st.rate);

    const enoughData = state.students.some((s) => stats[s.id].total >= RISK_MIN_DAYS);
    $("#risk-list").innerHTML = risky.length
      ? risky.map(({ s, st }) => `
          <li>
            <div class="s-avatar" style="${avatarStyle(s.name)}">${esc(initials(s.name))}</div>
            <span class="r-name" title="${esc(s.name)}">${esc(s.name)}</span>
            <span class="r-days">${st.absent} absent</span>
            <span class="r-rate">${st.rate}%</span>
          </li>`).join("")
      : `<li class="ok">${enoughData ? "Everyone is above 75% — great job!" : `Shows up after ${RISK_MIN_DAYS} days of attendance`}</li>`;
  }

  function render() {
    if (!user) return;
    const stats = studentStats();
    renderDate();
    renderStats();
    renderList(stats);
    renderInsights(stats);
  }

  /* ======================================================
     App event bindings
     ====================================================== */
  function bindApp() {
    $("#add-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("#add-input");
      const names = input.value.split(/[,\n;]/).map((n) => n.trim()).filter(Boolean);
      if (!names.length) return input.focus();
      input.value = "";
      addStudents(names);
      input.focus();
    });

    // Paste a multi-line list straight into the input
    $("#add-input").addEventListener("paste", (e) => {
      const text = (e.clipboardData || window.clipboardData).getData("text");
      if (text && /\n/.test(text.trim())) {
        e.preventDefault();
        addStudents(text.split(/[,\n;\r]/).map((n) => n.trim()).filter(Boolean));
      }
    });

    $("#student-list").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const id = btn.closest(".student").dataset.id;
      const action = btn.dataset.action;
      if (action === "open") return openProfile(id);
      if (action === "delete") return removeStudent(id);
      // Tapping the active choice again clears it (handy for mistakes)
      const current = statusOf(selectedDate, id);
      setStatuses(selectedDate, { [id]: current === action ? null : action });
    });

    $("#mark-all-btn").addEventListener("click", markAllPresent);
    $("#export-btn").addEventListener("click", exportCSV);
    $("#report-btn").addEventListener("click", openReport);
    $("#report-month").addEventListener("change", (e) => { if (e.target.value) { reportMonth = e.target.value; renderReport(); } });
    $("#report-export").addEventListener("click", exportReportCSV);
    $("#report-print").addEventListener("click", () => window.print());
    $("#profile-download").addEventListener("click", downloadStudentReport);
    $("#profile-share").addEventListener("click", shareStudentReport);

    $("#search-input").addEventListener("input", (e) => { query = e.target.value.trim(); render(); });
    $$(".filter-btn").forEach((b) => b.addEventListener("click", () => {
      filter = b.dataset.filter;
      $$(".filter-btn").forEach((x) => x.classList.toggle("active", x === b));
      render();
    }));

    const goTo = (d) => { if (d && d <= todayISO()) { selectedDate = d; render(); } };
    $("#prev-day").addEventListener("click", () => goTo(shiftISO(selectedDate, -1)));
    $("#next-day").addEventListener("click", () => goTo(shiftISO(selectedDate, 1)));
    $("#today-btn").addEventListener("click", () => goTo(todayISO()));
    $("#date-input").addEventListener("change", (e) => goTo(e.target.value));
    $("#week-bars").addEventListener("click", (e) => {
      const b = e.target.closest(".wb");
      if (b && !b.disabled) goTo(b.dataset.date);
    });

    $("#class-select").addEventListener("change", (e) => {
      if (e.target.value && e.target.value !== currentClassId) loadClass(e.target.value);
    });
    $("#new-class-btn").addEventListener("click", createClass);
    $("#rename-class-btn").addEventListener("click", renameCurrentClass);
    $("#delete-class-btn").addEventListener("click", deleteCurrentClass);

    $("#signout-btn").addEventListener("click", async () => {
      await Store.signOut();
      toast("Signed out");
    });
  }

  /* ======================================================
     Screens & boot
     ====================================================== */
  function hideLoader() { $("#loader").classList.add("hide"); }

  async function onAuthChanged(u) {
    user = u;
    if (!u) {
      classes = []; currentClassId = null;
      state = { students: [], attendance: {} };
      $("#app-screen").hidden = true;
      $("#auth-screen").hidden = false;
      $("#auth-password").value = "";
      hideLoader();
      return;
    }
    $("#loader").classList.remove("hide");
    try {
      classes = await Store.loadClasses(u.uid);
      if (user !== u) return; // signed out while loading
      // Every teacher always has at least one class.
      if (!classes.length) {
        const cls = { id: Store.newId(u.uid), name: "My Class", createdAt: Date.now() };
        await Store.addClass(u.uid, cls);
        classes = [cls];
      }
      const remembered = localStorage.getItem(lastClassKey(u.uid));
      const pick = classes.find((c) => c.id === remembered) || classes[0];
      currentClassId = pick.id;
      state = await Store.loadClass(u.uid, pick.id);
    } catch (err) {
      console.error(err);
      toast(storeErrorMessage(err, "Couldn't load your register. Check your Firebase setup and connection."), "error");
      classes = classes || []; currentClassId = null;
      state = { students: [], attendance: {} };
    }
    if (user !== u) return; // signed out while loading
    selectedDate = todayISO();
    $("#auth-screen").hidden = true;
    $("#app-screen").hidden = false;
    renderUser();
    renderClasses();
    render();
    hideLoader();
  }

  async function boot() {
    bindAuth();
    bindApp();
    if (window.matchMedia("(max-width: 640px)").matches) $("#add-input").placeholder = "Add student name(s)…";
    setAuthMode("signin");
    try {
      await Store.init();
      Store.onAuthChange(onAuthChanged);
    } catch (err) {
      console.error(err);
      $("#auth-screen").hidden = false;
      hideLoader();
      setAuthError("Couldn't connect to Firebase. Check js/firebase-config.js and your internet connection.");
    }
  }

  boot();
})();
