/*
 * Store — authentication + data persistence.
 *
 * Two interchangeable backends with the same interface:
 *   • LocalBackend    — demo mode, saves to this browser's localStorage
 *   • FirebaseBackend — Firebase Authentication + Cloud Firestore
 *
 * Firestore layout (one private space per teacher, split into classes):
 *   users/{uid}                                            { name, email }
 *   users/{uid}/classes/{classId}                          { name, createdAt }
 *   users/{uid}/classes/{classId}/students/{studentId}     { name, createdAt }
 *   users/{uid}/classes/{classId}/attendance/{YYYY-MM-DD}  { [studentId]: "present" | "absent" }
 *
 * Older data saved at users/{uid}/students and users/{uid}/attendance is
 * migrated into a first class automatically the next time it loads.
 */
(function () {
  "use strict";

  const FIREBASE_SDK_VERSION = "10.12.2";
  const cfg = window.FIREBASE_CONFIG;
  const useFirebase = !!(cfg && cfg.apiKey && cfg.projectId);

  const authError = (code) => Object.assign(new Error(code), { code });
  const emptyClass = () => ({ students: [], attendance: {} });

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

    // Whole account: { classes: [{id,name,createdAt}], data: { [classId]: {students, attendance} } }
    const account = (uid) => {
      const a = read(dataKey(uid), null);
      if (a && Array.isArray(a.classes)) return a;
      // migrate a pre-classes snapshot ({students, attendance}) if present
      if (a && Array.isArray(a.students)) {
        const id = newId();
        return { classes: [{ id, name: "My Class", createdAt: Date.now() }], data: { [id]: { students: a.students, attendance: a.attendance || {} } } };
      }
      return { classes: [], data: {} };
    };
    const save = (uid, a) => write(dataKey(uid), a);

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

      async signOut() { localStorage.removeItem(SESSION); listener(null); },
      async resetPassword() { throw authError("local/no-reset"); },
      async signInWithGoogle() { throw authError("local/no-google"); },

      newId,

      async loadClasses(uid) {
        const a = account(uid);
        save(uid, a); // persist any migration
        return a.classes.slice();
      },

      async addClass(uid, cls) {
        const a = account(uid);
        a.classes.push({ id: cls.id, name: cls.name, createdAt: Date.now() });
        a.data[cls.id] = emptyClass();
        save(uid, a);
      },

      async renameClass(uid, classId, name) {
        const a = account(uid);
        const c = a.classes.find((x) => x.id === classId);
        if (c) c.name = name;
        save(uid, a);
      },

      async deleteClass(uid, classId) {
        const a = account(uid);
        a.classes = a.classes.filter((x) => x.id !== classId);
        delete a.data[classId];
        save(uid, a);
      },

      async loadClass(uid, classId) {
        const a = account(uid);
        const c = a.data[classId];
        return c && Array.isArray(c.students) ? c : emptyClass();
      },

      // In demo mode each change just snapshots the class's state.
      async addStudents(uid, classId, students, cls) { const a = account(uid); a.data[classId] = cls; save(uid, a); },
      async removeStudent(uid, classId, id, dates, cls) { const a = account(uid); a.data[classId] = cls; save(uid, a); },
      async setStatuses(uid, classId, date, updates, cls) { const a = account(uid); a.data[classId] = cls; save(uid, a); },
    };
  }

  /* ======================================================
     Firebase backend
     ====================================================== */
  function FirebaseBackend() {
    let A, F, auth, db;
    const classCol = (uid) => F.collection(db, "users", uid, "classes");
    const studentCol = (uid, classId) => F.collection(db, "users", uid, "classes", classId, "students");
    const attendanceCol = (uid, classId) => F.collection(db, "users", uid, "classes", classId, "attendance");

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

      async signIn(email, password) { await A.signInWithEmailAndPassword(auth, email, password); },
      async signOut() { await A.signOut(auth); },
      async resetPassword(email) { await A.sendPasswordResetEmail(auth, email); },

      async signInWithGoogle() {
        const provider = new A.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        const cred = await A.signInWithPopup(auth, provider);
        const u = cred.user;
        F.setDoc(F.doc(db, "users", u.uid), {
          name: u.displayName || "", email: u.email || "", lastLoginAt: F.serverTimestamp(),
        }, { merge: true }).catch((e) => console.warn("Profile save failed", e));
      },

      newId(uid) { return F.doc(classCol(uid)).id; },

      async loadClasses(uid) {
        const snap = await F.getDocs(classCol(uid));
        const classes = [];
        snap.forEach((d) => {
          const data = d.data();
          classes.push({ id: d.id, name: data.name || "Untitled class", createdAt: data.createdAt && data.createdAt.toMillis ? data.createdAt.toMillis() : 0 });
        });
        // One-time migration of pre-classes data into a first class.
        if (!classes.length) {
          const legacy = await F.getDocs(F.collection(db, "users", uid, "students"));
          if (!legacy.empty) {
            const id = this.newId(uid);
            const batch = F.writeBatch(db);
            batch.set(F.doc(classCol(uid), id), { name: "My Class", createdAt: F.serverTimestamp() });
            legacy.forEach((s) => batch.set(F.doc(studentCol(uid, id), s.id), s.data()));
            const legacyAtt = await F.getDocs(F.collection(db, "users", uid, "attendance"));
            legacyAtt.forEach((d) => batch.set(F.doc(attendanceCol(uid, id), d.id), d.data()));
            await batch.commit();
            classes.push({ id, name: "My Class", createdAt: Date.now() });
          }
        }
        return classes;
      },

      async addClass(uid, cls) {
        await F.setDoc(F.doc(classCol(uid), cls.id), { name: cls.name, createdAt: F.serverTimestamp() });
      },

      async renameClass(uid, classId, name) {
        await F.updateDoc(F.doc(classCol(uid), classId), { name });
      },

      async deleteClass(uid, classId) {
        // Delete every student and attendance doc, then the class itself (batched in chunks).
        const [students, attendance] = await Promise.all([
          F.getDocs(studentCol(uid, classId)),
          F.getDocs(attendanceCol(uid, classId)),
        ]);
        const refs = [];
        students.forEach((d) => refs.push(d.ref));
        attendance.forEach((d) => refs.push(d.ref));
        for (let i = 0; i < refs.length; i += 400) {
          const batch = F.writeBatch(db);
          refs.slice(i, i + 400).forEach((r) => batch.delete(r));
          await batch.commit();
        }
        await F.deleteDoc(F.doc(classCol(uid), classId));
      },

      async loadClass(uid, classId) {
        const [studentsSnap, attendanceSnap] = await Promise.all([
          F.getDocs(studentCol(uid, classId)),
          F.getDocs(attendanceCol(uid, classId)),
        ]);
        const cls = emptyClass();
        studentsSnap.forEach((d) => {
          const data = d.data();
          cls.students.push({
            id: d.id,
            name: data.name || "Unnamed",
            createdAt: data.createdAt && data.createdAt.toMillis ? data.createdAt.toMillis() : Date.now(),
          });
        });
        attendanceSnap.forEach((d) => { cls.attendance[d.id] = { ...d.data() }; });
        return cls;
      },

      async addStudents(uid, classId, students) {
        const batch = F.writeBatch(db);
        students.forEach((s) =>
          batch.set(F.doc(studentCol(uid, classId), s.id), { name: s.name, createdAt: F.serverTimestamp() })
        );
        await batch.commit();
      },

      async removeStudent(uid, classId, id, dates) {
        const batch = F.writeBatch(db);
        batch.delete(F.doc(studentCol(uid, classId), id));
        // set+merge (not update) so a missing attendance doc doesn't throw.
        dates.forEach((date) =>
          batch.set(F.doc(attendanceCol(uid, classId), date), { [id]: F.deleteField() }, { merge: true })
        );
        await batch.commit();
      },

      async setStatuses(uid, classId, date, updates) {
        const payload = {};
        Object.entries(updates).forEach(([id, status]) => {
          payload[id] = status ? status : F.deleteField();
        });
        await F.setDoc(F.doc(attendanceCol(uid, classId), date), payload, { merge: true });
      },
    };
  }

  window.Store = useFirebase ? FirebaseBackend() : LocalBackend();
})();
