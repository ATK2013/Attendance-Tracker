# Atharv Gurukul Attendance

A beautiful, easy attendance tracker for Atharv Gurukul teachers.

## Features
- **Multiple classes**: create a class for each group of students; each class has its own roster, attendance and insights. Switch, rename or delete classes from the top bar.
- **Login screen**: teachers sign in or create an account (Firebase Authentication, or a local demo login).
- **Student roster**: add names one at a time, or paste a whole list separated by commas or new lines.
- **One-tap attendance**: mark each student **Here** or **Absent**. Tap the same choice again to clear it.
- **Any date**: step back through previous days or pick a date to view or correct past registers.
- **Live stats**: totals, present, absent and today's attendance ring.
- **Search and filters**: All, Here, Absent or Unmarked.

### Extra features
1. **Mark all here (with Undo)**: mark the whole class present in one tap, then flip only the absentees. Undo restores the previous marks.
2. **Attendance insights**: each student's overall attendance %, a 7-day class trend chart (tap a bar to jump to that day), and a **Needs attention** list of students below 75%.
3. **Export to CSV**: download the full register (students × dates, P/A, totals and %) to open in Excel or Google Sheets.

4. **Student profile & history**: tap any student to open a profile with their attendance rate, a month-by-month breakdown, and every day they were Here or Absent.
5. **Monthly report**: a printable, exportable report for the whole class — one row per student, one column per day of the chosen month, with per-student and class totals.

6. **Download & share a student report**: from a student's profile, download a tidy printable report (open it to save as PDF) or share it straight to WhatsApp, email, etc. via your device's share sheet.

## Run it
```bash
python3 -m http.server 8000
```
Open http://localhost:8000. With no Firebase config it runs in **demo mode** and saves data in your browser.

## Connect a real database
See **[FIREBASE_SETUP.md](FIREBASE_SETUP.md)**.

## Files
| File | What it does |
|---|---|
| `index.html` | Login screen and app layout |
| `css/styles.css` | All styling (mint + Gemini blue→purple theme) |
| `js/app.js` | UI logic, stats, insights, CSV export |
| `js/store.js` | Auth and data layer (localStorage demo or Firebase) |
| `js/firebase-config.js` | Paste your Firebase config here |
| `firestore.rules` | Security rules: each teacher sees only their own data |
| `firebase.json` | Config for `firebase deploy` (Hosting and rules) |
