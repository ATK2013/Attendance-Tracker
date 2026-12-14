# Connecting Atharv Gurukul Attendance to Firebase

Out of the box the app runs in **demo mode**, which saves everything in your browser's localStorage. Follow these steps to store the register in a real cloud database (**Cloud Firestore**) with real teacher logins (**Firebase Authentication**). It takes about 10 minutes and the free **Spark** plan is plenty for a school.

---

## 1. Create a Firebase project
1. Go to **https://console.firebase.google.com** and sign in with a Google account.
2. Click **Create a project** (or **Add project**).
3. Name it, e.g. `Atharv Gurukul`, and click **Continue**.
4. Google Analytics is optional (you can turn it off), then click **Create project**.

## 2. Register the web app and copy its config
1. On the project overview page, click the **Web** icon **`</>`**.
2. Give it a nickname such as `attendance-web` and click **Register app** (you can skip Firebase Hosting for now).
3. Firebase shows a `firebaseConfig` object. Copy it.
4. Open **`js/firebase-config.js`** and replace `window.FIREBASE_CONFIG = null;` with your values:

```js
window.FIREBASE_CONFIG = {
  apiKey: "AIza...",
  authDomain: "atharv-gurukul.firebaseapp.com",
  projectId: "atharv-gurukul",
  storageBucket: "atharv-gurukul.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abc123"
};
```

> These keys are **not secrets**. They only identify your project. Your data is protected by the security rules in step 5.

## 3. Turn on email/password login
1. In the left menu, open **Build → Authentication** and click **Get started**.
2. On the **Sign-in method** tab choose **Email/Password**, switch on the first toggle, and click **Save**.
3. *(Optional)* On the **Users** tab you can add teacher accounts yourself, or let teachers use **Create account** on the login screen.

## 4. Create the Firestore database
1. Open **Build → Firestore Database** and click **Create database**.
2. Choose a location close to your school, e.g. **`asia-south1` (Mumbai)**. *This can't be changed later.*
3. Choose **Start in production mode** and click **Create**.

## 5. Add the security rules
1. In Firestore, open the **Rules** tab.
2. Delete what is there, paste the full contents of **`firestore.rules`** from this project, and click **Publish**.

These rules mean a teacher can only ever read and write **their own** students and attendance.

## 6. Run the app
Firebase login does not work if you open `index.html` straight from your file system (`file://`). Serve the folder instead:

```bash
python3 -m http.server 8000
```

Then open **http://localhost:8000**. The login card should now say **"Connected to Firebase"**. Create an account, add students, and you'll see the data appear live under **Firestore Database → Data**.

## 7. (Optional) Put it online with Firebase Hosting
```bash
npm install -g firebase-tools
```
```bash
firebase login
```
```bash
firebase use --add
```
```bash
firebase deploy
```
`firebase use --add` asks you to pick your project. `firebase deploy` publishes the site **and** the `firestore.rules` file, as set up in `firebase.json`. Your app will be live at `https://<project-id>.web.app`.

If you host it anywhere else, add that domain under **Authentication → Settings → Authorized domains**.

---

## How the data is organised

```
users/{teacherUid}                              ← one private space per teacher
  ├─ name, email
  └─ classes/{classId}                          ← one per class
        ├─ name: "Grade 5 — Section A", createdAt
        ├─ students/{studentId}
        │     name: "Aarav Patel", createdAt
        └─ attendance/{YYYY-MM-DD}              ← one document per day
              {studentId}: "present" | "absent"
```

- **Creating a class** adds a document under `classes`.
- **Adding a student** creates a document in that class's `students`.
- **Marking Here/Absent** writes one field on that day's `attendance` document.
- **Removing a student** deletes their document and their marks on every day.
- Data saved by an earlier version (directly under `users/{uid}/students`) is moved into a "My Class" class automatically the first time you sign in.

## Troubleshooting
| Message | Fix |
|---|---|
| "Email/password sign-in isn't enabled" | Do step 3. |
| "Couldn't load your register" / permission-denied | Make sure you published the rules in step 5. |
| "Couldn't connect to Firebase" | Check `js/firebase-config.js` for typos and that you're online. |
| `auth/unauthorized-domain` in the console | Add your domain under Authentication → Settings → Authorized domains. |
