/*
 * Store — authentication + data persistence.
 *
 * Two interchangeable backends with the same interface:
 *   • LocalBackend    — demo mode, saves to this browser's localStorage
 *   • FirebaseBackend — Firebase Authentication + Cloud Firestore
 *
 * Firestore layout (one private space per teacher):
 *   users/{uid}                          { name, email, createdAt }
 *   users/{uid}/students/{studentId}     { name, createdAt }
 *   users/{uid}/attendance/{YYYY-MM-DD}  { [studentId]: "present" | "absent" }
 */
(function () {
  "use strict";

  const FIREBASE_SDK_VERSION = "10.12.2";
  const cfg = window.FIREBASE_CONFIG;
  const useFirebase = !!(cfg && cfg.apiKey && cfg.projectId);

  const authError = (code) => Object.assign(new Error(code), { code });
  const emptyState = () => ({ students: [], attendance: {} });

  /* ======================================================
     Local (demo) backend
     ====================================================== */
  function LocalBackend() {
    const USERS = "agat.users";
    const SESSION = "agat.session";
    const dataKey = (uid) => "agat.data." + uid;
    let listener = () => {};

    const read = (k, fallback) => {
      try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; }
      catch { return fallback; }
    };
    const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));
    const publicUser = (u) => ({ uid: u.uid, email: u.email, name: u.name || "" });
    const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

    async function hash(text) {
      if (window.crypto && crypto.subtle) {
        const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("agat:" + text));
        return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
      }
      let h = 5381; // fallback for non-secure contexts
      for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
      return "djb2:" + (h >>> 0).toString(16);
    }

    return {
      mode: "local",
      async init() {},

      onAuthChange(cb) {
        listener = cb;
        const email = read(SESSION, null);
        const users = read(USERS, {});
        cb(email && users[email] ? publicUser(users[email]) : null);
      },

      async signUp(name, email, password) {
        const users = read(USERS, {});
        const key = email.toLowerCase();
        if (users[key]) throw authError("auth/email-already-in-use");
        users[key] = { uid: newId(), email: key, name, pw: await hash(password) };
        write(USERS, users);
        write(SESSION, key);
        listener(publicUser(users[key]));
        return publicUser(users[key]);
      },

      async signIn(email, password) {
        const users = read(USERS, {});
        const u = users[email.toLowerCase()];
        if (!u || u.pw !== (await hash(password))) throw authError("auth/invalid-credential");
        write(SESSION, u.email);
        listener(publicUser(u));
      },

      async signOut() {
        localStorage.removeItem(SESSION);
        listener(null);
      },

      async resetPassword() {
        throw authError("local/no-reset");
      },

      async signInWithGoogle() {
        throw authError("local/no-google");
      },

      newId,

      async load(uid) {
        const s = read(dataKey(uid), null);
        return s && Array.isArray(s.students) ? s : emptyState();
      },

      // In demo mode each change just snapshots the whole state.
      async addStudents(uid, students, state) { write(dataKey(uid), state); },
      async removeStudent(uid, id, dates, state) { write(dataKey(uid), state); },
      async setStatuses(uid, date, updates, state) { write(dataKey(uid), state); },
    };
  }

  /* ======================================================
     Firebase backend
     ====================================================== */
  function FirebaseBackend() {
    let A, F, auth, db;

    return {
      mode: "firebase",

      async init() {
        const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/`;
        const [appMod, authMod, fsMod] = await Promise.all([
          import(base + "firebase-app.js"),
          import(base + "firebase-auth.js"),
          import(base + "firebase-firestore.js"),
        ]);
        A = authMod; F = fsMod;
        const app = appMod.initializeApp(cfg);
        auth = A.getAuth(app);
        db = F.getFirestore(app);
      },

      onAuthChange(cb) {
        A.onAuthStateChanged(auth, (u) =>
          cb(u ? { uid: u.uid, email: u.email, name: u.displayName || "" } : null)
        );
      },

      async signUp(name, email, password) {
        const cred = await A.createUserWithEmailAndPassword(auth, email, password);
        if (name) await A.updateProfile(cred.user, { displayName: name });
        await F.setDoc(F.doc(db, "users", cred.user.uid), {
          name, email, createdAt: F.serverTimestamp(),
        }, { merge: true });
        return { uid: cred.user.uid, email, name };
      },

      async signIn(email, password) {
        await A.signInWithEmailAndPassword(auth, email, password);
      },

      async signOut() { await A.signOut(auth); },

      async resetPassword(email) { await A.sendPasswordResetEmail(auth, email); },

      async signInWithGoogle() {
        const provider = new A.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        const cred = await A.signInWithPopup(auth, provider);
        const u = cred.user;
        // Keep a profile document for the teacher (merge so nothing is overwritten).
        F.setDoc(F.doc(db, "users", u.uid), {
          name: u.displayName || "", email: u.email || "", lastLoginAt: F.serverTimestamp(),
        }, { merge: true }).catch((e) => console.warn("Profile save failed", e));
      },

      newId(uid) {
        return F.doc(F.collection(db, "users", uid, "students")).id;
      },

      async load(uid) {
        const [studentsSnap, attendanceSnap] = await Promise.all([
          F.getDocs(F.collection(db, "users", uid, "students")),
          F.getDocs(F.collection(db, "users", uid, "attendance")),
        ]);
        const state = emptyState();
        studentsSnap.forEach((d) => {
          const data = d.data();
          state.students.push({
            id: d.id,
            name: data.name || "Unnamed",
            createdAt: data.createdAt && data.createdAt.toMillis ? data.createdAt.toMillis() : Date.now(),
          });
        });
        attendanceSnap.forEach((d) => { state.attendance[d.id] = { ...d.data() }; });
        return state;
      },

      async addStudents(uid, students) {
        const batch = F.writeBatch(db);
        students.forEach((s) =>
          batch.set(F.doc(db, "users", uid, "students", s.id), {
            name: s.name, createdAt: F.serverTimestamp(),
          })
        );
        await batch.commit();
      },

      async removeStudent(uid, id, dates) {
        const batch = F.writeBatch(db);
        batch.delete(F.doc(db, "users", uid, "students", id));
        dates.forEach((date) =>
          batch.update(F.doc(db, "users", uid, "attendance", date), { [id]: F.deleteField() })
        );
        await batch.commit();
      },

      async setStatuses(uid, date, updates) {
        const payload = {};
        Object.entries(updates).forEach(([id, status]) => {
          payload[id] = status ? status : F.deleteField();
        });
        await F.setDoc(F.doc(db, "users", uid, "attendance", date), payload, { merge: true });
      },
    };
  }

  window.Store = useFirebase ? FirebaseBackend() : LocalBackend();
})();
