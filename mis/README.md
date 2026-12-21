# Independent NIOS Admission MIS

This feature lives at `/mis/` and has its own Apps Script backend and private
spreadsheet. It does not edit the existing `/map/` page, its Apps Script
project, or its source spreadsheet. The existing `All Student Data` tab is
read-only and is used only to find students already mapped to a centre.

The MIS supports:

- Centre sign-in using its UDISE code as both user ID and password.
- Search of that centre's mapped students by name, mobile, PEN, or parent name.
- Admission confirmation for a mapped student and separate new-student entry.
- Class 10/12, mobile, previous school, admission date, NIOS upload date and
  reference, plus Aadhaar last four digits and a verification flag.
- An admin-only, centre-wise aggregate report; it does not return student
  details to the admin report page.

## Important privacy boundary

Do not store a full Aadhaar number in this application. The MIS only accepts
the last four digits and a verification flag. The MIS spreadsheet is created
separately and is private to the account that runs `setupMisStore()`. Do not
share it with centres or publish it.

The legacy source spreadsheet is left untouched. Its existing sharing settings
are a separate privacy concern; this MIS does not make that source private or
repair the old UDISE-as-password login.

Centre UDISE codes are not secret. Using UDISE as the password is convenient
for schools, but it does **not** prevent another person who knows a centre's
code from signing in, viewing that centre's MIS records, or submitting entries.
The MIS stores only Aadhaar's last four digits, but the other admission details
are still personal data. A centre-specific PIN or password would be needed for
meaningful access control.

## Setup and deployment

1. Create a **new, separate Apps Script project**. Do not edit the existing map
   project's script. Copy `apps_script/Code.gs` into it, and set its manifest
   to `apps_script/appsscript.json`.
2. From the new project's editor, run `setupMisStore()` once and authorize it.
   This creates a separate MIS spreadsheet. Keep that spreadsheet private.
3. In the new Apps Script project's **Script Properties**, set
   `MIS_ADMIN_PASSWORD` to a strong, unique password of at least 32 characters.
   Do not put it in this repository or in the web page.
4. Deploy the new project as a web app, executing as the deploying owner.
   Anonymous endpoint access is required by the static page. Admin reports
   require the separate admin password; centre login uses UDISE as requested.
   Do not grant the MIS spreadsheet public or link access.
5. The current `/exec` URL is configured in `index.html`. If you create a new
   deployment, replace `API_URL` there with its `/exec` URL before publishing.
6. Publish the new `mis/` directory to the static host. This adds `/mis/`;
   it does not change the existing `/map/` files or deployment configuration.

The new page intentionally does not keep passwords or session tokens in
browser storage. Centre sessions expire after six hours or when Apps Script
evicts the session cache. A new login is then required.

Keep the MIS spreadsheet owner list limited to MIS administrators.

## Local checks

Run the dependency-free backend tests from the repository root:

```powershell
node --test mis\tests\*.test.js
```

The Apps Script project is intentionally separate and has no `.clasp.json`
deployment target in this repository. Do not deploy it over the existing map
project.
