# NIOS Admission MIS

A small tracker for government NIOS centres in Uttar Pradesh. When a student comes
to a centre, the centre records it here and marks whether the student's NIOS
admission is done or still pending. It is **not** a NIOS registration form, so the
form asks only for what the counts need.

What it counts, per centre, district and state:

- students who came (कुल आए);
- of them, students from the mapped list (सूची वाले) and new students (नए);
- NIOS admission done (हो गया) and pending (बाकी).

## How a centre uses it

1. Log in with the centre's UDISE code and its 6-digit PIN.
2. Type the student's name and father's name and search. The search covers the
   whole mapped list (map sheet → `All Student Data`), so a student mapped to
   another centre is found too; the centre's own students are listed first.
3. If the student is found, press "मेरी सूची में जोड़ें". If not, add them as a new
   student (name and father's name required, mobile optional).
4. Choose whether the NIOS admission is done. Later, press "NIOS प्रवेश हो गया" in
   the centre's list to update it. Entries can also be removed.
5. Answer the two "केंद्र की स्थिति" questions (yes/no): has the centre received
   its NIOS login ID / password, and does it need training. The answers can be
   changed later; one row per centre is kept.

Rules the backend enforces:

- a listed student (by PEN) can be in only one centre's list;
- a new student with the same name and father's name cannot be added twice by
  the same centre;
- mobiles must be real 10-digit numbers (placeholders like 9999999999 are refused);
- each centre sees and changes only its own entries; other centres' mobiles are
  masked in search results;
- 10 wrong PINs lock that centre's login for 15 minutes.

## Admin

Admin logs in with the password in the Script Property `MIS_ADMIN_PASSWORD`
(at least 12 characters; never put it in this repository). The admin view is in
English (state officers use it); the centre side stays in Hindi. Admin sees the
survey figures, admission totals, centre readiness (NIOS login received /
training needed), district-wise and centre-wise tables with Sr No, and can
download the full out-of-school list, the readiness report, the district table
and the centre PIN list as Excel.

## Where things live

- Page: `index.html` (static; calls the Apps Script web app at `API_URL`).
- Backend: `apps_script/Code.gs`, Apps Script project "NIOS Admission MIS",
  deployed as a web app that runs as the owner. Its manifest is
  `apps_script/appsscript.json`.
- Data: the private spreadsheet "NIOS Admission MIS - Private" (Script Property
  `MIS_STORE_ID`), tabs `Students`, `Centre PIN`, `Centre Status` and `Audit Log`. The older
  `Admissions` tab is from the first version and is no longer used.
- The map spreadsheet is only read (`All Student Data`, `Centre List`).

PINs are created automatically for every centre in `Centre List`; a centre added
there later gets its PIN on its first login attempt or when admin opens the
report. Existing PINs never change.

## Deploying the backend

Copy `apps_script/Code.gs` into the Apps Script project, create a version and
point the existing web-app deployment at it, so `API_URL` stays the same. Deploy
only from the project owner's account.

## Tests

```
node --test tests/
```
