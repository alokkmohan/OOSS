// Run: node --test tests/
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function makeSheet(rows) {
  const sheet = {
    rows,
    getLastRow() { return this.rows.length; },
    getLastColumn() { return this.rows.reduce((max, row) => Math.max(max, row.length), 0); },
    getRange(row, column, rowCount = 1, columnCount = 1) {
      const range = {
        getValues() {
          return Array.from({ length: rowCount }, (_, r) => Array.from({ length: columnCount }, (_, c) => {
            const value = sheet.rows[row - 1 + r] && sheet.rows[row - 1 + r][column - 1 + c];
            return value == null ? "" : value;
          }));
        },
        getDisplayValues() { return range.getValues().map(values => values.map(String)); },
        setValues(values) {
          values.forEach((valuesRow, r) => {
            while (sheet.rows.length < row + r) sheet.rows.push([]);
            valuesRow.forEach((value, c) => { sheet.rows[row - 1 + r][column - 1 + c] = value; });
          });
          return range;
        },
        setNumberFormat() { return range; },
        setFontWeight() { return range; }
      };
      return range;
    },
    appendRow(row) { this.rows.push(row); },
    deleteRow(row) { this.rows.splice(row - 1, 1); },
    setFrozenRows() {}
  };
  return sheet;
}

function makeSpreadsheet(sheets) {
  return {
    sheets,
    getSheetByName(name) { return sheets[name] || null; },
    insertSheet(name) { sheets[name] = makeSheet([]); return sheets[name]; }
  };
}

function makeContext(options = {}) {
  const spreadsheets = {};
  const properties = new Map();
  const cache = new Map();
  let uuid = 1;
  spreadsheets.cache = cache;
  const context = {
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" },
      Charset: { UTF_8: "utf8" },
      computeDigest(_algorithm, value) { return [...crypto.createHash("sha256").update(value, "utf8").digest()]; },
      base64Encode(bytes) { return Buffer.from(bytes).toString("base64"); },
      base64Decode(text) { return [...Buffer.from(text, "base64")]; },
      newBlob(data) { const bytes = Buffer.from(typeof data === "string" ? Buffer.from(data, "utf8") : data); return { getBytes: () => [...bytes], getDataAsString: () => bytes.toString("utf8"), bytes }; },
      gzip(blob) { const bytes = require("node:zlib").gzipSync(blob.bytes); return { getBytes: () => [...bytes], bytes }; },
      ungzip(blob) { const bytes = require("node:zlib").gunzipSync(blob.bytes); return { getBytes: () => [...bytes], getDataAsString: () => bytes.toString("utf8"), bytes }; },
      getUuid() { return crypto.randomUUID ? crypto.randomUUID() : `00000000-0000-4000-8000-${String(uuid++).padStart(12, "0")}`; },
      formatDate() { return "2026-12-23"; }
    },
    SpreadsheetApp: {
      openById(id) {
        if (!spreadsheets[id]) throw new Error("Missing test spreadsheet: " + id);
        return spreadsheets[id];
      }
    },
    PropertiesService: { getScriptProperties() { return { getProperty: key => properties.get(key) || "" }; } },
    LockService: { getScriptLock() { return { tryLock: () => true, releaseLock() {} }; } },
    CacheService: {
      getScriptCache() {
        return {
          get: key => cache.get(key) || null, put: (key, value) => cache.set(key, value), remove: key => cache.delete(key),
          getAll: keys => Object.fromEntries(keys.filter(key => cache.has(key)).map(key => [key, cache.get(key)])),
          putAll: values => Object.entries(values).forEach(([key, value]) => cache.set(key, value))
        };
      }
    },
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "apps_script", "Code.gs"), "utf8"), context);

  const studentHeaders = [
    "Student PEN", "District Name", "Block Name", "Last UDISE Code", "Last School Name", "Student Name", "Sex",
    "Mobile No", "Mother Name", "Father Name", "Eligible Class to Import", "Academic Year", "Current Status",
    "Admission Basis", "Centre UDISE Code", "Centre Name"
  ];
  const student = (pen, district, name, mobile, mother, father, centre, centreName) =>
    [pen, district, "Block", "09000000000", "Old School", name, "MALE", mobile, mother, father, "10", "2024-25",
      "Not Studying", "Own school", centre, centreName];
  spreadsheets.source = makeSpreadsheet({
    "All Student Data": makeSheet([
      ["NIOS Centre Mapping - title row"],
      studentHeaders,
      student(21200000001, "AGRA", "RAM KUMAR", 9876500001, "SITA", "SHYAM LAL", "09150207401", "Centre One"),
      student(21200000002, "AGRA", "RAMESH", 9876500002, "GITA", "MOHAN", "09150207402", "Centre Two"),
      student(21200000003, "MATHURA", "RAM KUMAR", 9876500003, "RADHA", "SHYAM", "9160100001", "Centre Three")
    ]),
    "Centre List": makeSheet([
      ["District Code", "District", "Block", "UDISE Code", "Centre Name", "Address", "NIOS AI Code (मान्यता)"],
      ["0915", "AGRA", "BLOCK ONE", "09150207401", "Centre One", "", "G1"],
      ["0915", "AGRA", "BLOCK TWO", "09150207402", "Centre Two", "", "G2"],
      ["0916", "MATHURA", "BLOCK THREE", "09160100001", "Centre Three", "", ""]
    ])
  });
  spreadsheets.source.sheets["Out of Schools student"] = makeSheet([
    ["Student PEN", "District Name", "Student Name", "Father Name", "Current Status", "", ""],
    ["21200000001", "AGRA", "RAM KUMAR", "SHYAM LAL", "Not Studying", "", ""],
    ["", "", "", "", "", "", ""],
    ["21200000002", "AGRA", "RAMESH", "MOHAN", "Not Studying", "", ""]
  ]);
  spreadsheets["1WWifakyqkBoA922wu16bCYBZTjK2NyrxkVC_6eLBIV0"] = makeSpreadsheet({
    "Out of School Student Status - Raw data": makeSheet([
      ["District Name", "Block Name", "Student PEN"],
      ["AGRA", "B1", "1"], ["AGRA", "B2", "2"], ["MATHURA", "B3", "3"], ["", "", ""]
    ])
  });
  spreadsheets.store = makeSpreadsheet({});
  properties.set("MIS_STORE_ID", "store");
  if (options.adminPassword) properties.set("MIS_ADMIN_PASSWORD", options.adminPassword);
  // Point the source id at the test spreadsheet.
  spreadsheets["1_O6YJji1mC3-8n4uhz1IBZnY-4CDXDPM8jBt-tgRcMI"] = spreadsheets.source;
  return { context, spreadsheets };
}

// A fresh valid (Verhoeff) Aadhaar and mobile for each added test student.
let idSeq = 0;
function ids(context) {
  idSeq++;
  const base = String(30000000000 + idSeq * 7);
  for (let d = 0; d < 10; d++) if (context.misAadhaar_(base + d)) return { mobile: "98" + String(10000000 + idSeq).slice(-8), aadhaar: base + d };
  throw new Error("no check digit");
}

const call = (context, body) => JSON.parse(JSON.stringify(context.misHandle_(body)));
const pinOf = (spreadsheets, udise) =>
  spreadsheets.store.sheets["Centre PIN"].rows.find(row => row[2] === udise)[5];

function login(context, spreadsheets, udise) {
  call(context, { action: "login", userId: udise, password: "000000" }); // creates the PIN tab
  const result = call(context, { action: "login", userId: udise, password: pinOf(spreadsheets, udise) });
  assert.equal(result.ok, true, result.error);
  return result.token;
}

test("PIN login: UDISE alone no longer opens a centre; each centre gets one stable 6-digit PIN", () => {
  const { context, spreadsheets } = makeContext();
  assert.equal(call(context, { action: "login", userId: "09150207401", password: "09150207401" }).ok, false);
  assert.equal(call(context, { action: "login", userId: "09150207401", password: "000000" }).ok, false);
  const pins = spreadsheets.store.sheets["Centre PIN"].rows.slice(1);
  assert.equal(pins.length, 3);
  pins.forEach(row => assert.match(row[5], /^\d{6}$/));
  const first = pinOf(spreadsheets, "09150207401");
  const ok = call(context, { action: "login", userId: "9150207401", password: first });
  assert.equal(ok.ok, true);
  assert.equal(ok.centre.name, "Centre One");
  assert.equal(ok.centre.district, "AGRA");
  context.misEnsurePins_(spreadsheets.store);
  assert.equal(pinOf(spreadsheets, "09150207401"), first, "existing PINs never change");
  assert.equal(spreadsheets.store.sheets["Centre PIN"].rows.length, 4, "no duplicate PIN rows");
});

test("wrong PINs are rate limited per centre", () => {
  const { context, spreadsheets } = makeContext();
  for (let i = 0; i < 10; i++) call(context, { action: "login", userId: "09150207402", password: "111111" });
  const blocked = call(context, { action: "login", userId: "09150207402", password: pinOf(spreadsheets, "09150207402") });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /15 मिनट/);
});

test("expired or fake sessions are reported as expired", () => {
  const { context } = makeContext();
  const result = call(context, { action: "home", token: "a".repeat(64) });
  assert.equal(result.ok, false);
  assert.equal(result.expired, true);
});

test("search by name alone (3+ letters), father optional, own centre first, masks other mobiles", () => {
  const { context, spreadsheets } = makeContext();
  const token = login(context, spreadsheets, "09150207401");
  assert.equal(call(context, { action: "search", token, name: "RA" }).ok, false, "too short");
  const byName = call(context, { action: "search", token, name: "ram" });
  assert.equal(byName.ok, true, byName.error);
  assert.equal(byName.total, 3, "RAM KUMAR x2 and RAMESH, no father needed");
  assert.equal(byName.students[0].own, true);
  assert.equal(byName.students[1].name, "RAMESH", "same district before other districts");
  const inMathura = call(context, { action: "search", token, name: "ram", district: "mathura" });
  assert.equal(inMathura.total, 1, "district narrows");
  assert.deepEqual(inMathura.districts, { AGRA: 2, MATHURA: 1 }, "district counts ignore the district filter");
  assert.deepEqual(call(context, { action: "search", token, name: "ramesh" }).districts, { AGRA: 1 }, "only districts with a match");
  assert.equal(call(context, { action: "search", token, name: "ram", father: "mohan" }).total, 1, "father narrows");
  assert.deepEqual(call(context, { action: "home", token }).districts, ["AGRA", "MATHURA"]);
  const result = call(context, { action: "search", token, name: "kumar ram", father: "shyam" });
  assert.equal(result.ok, true);
  assert.equal(result.total, 2);
  assert.equal(result.students[0].own, true);
  assert.equal(result.students[0].mobile, "9876500001");
  assert.equal(result.students[1].listedName, "Centre Three");
  assert.equal(result.students[1].mobile, "XXXXXX0003");
});

test("a listed student is added once; another centre cannot add the same student again", () => {
  const { context, spreadsheets } = makeContext();
  const one = login(context, spreadsheets, "09150207401");
  const added = call(context, { action: "add", ...ids(context), token: one, pen: "21200000003", nios: false });
  assert.equal(added.ok, true, added.error);
  assert.equal(added.entry.type, "List");
  assert.equal(added.entry.listedName, "Centre Three");
  assert.equal(added.entry.nios, false);
  assert.equal(call(context, { action: "add", ...ids(context), token: one, pen: "21200000003" }).error, "यह छात्र पूर्व से आपकी सूची में दर्ज है।");

  const two = login(context, spreadsheets, "09150207402");
  const other = call(context, { action: "add", ...ids(context), token: two, pen: "21200000003" });
  assert.equal(other.ok, false);
  assert.match(other.error, /Centre One/);
  const search = call(context, { action: "search", token: two, name: "ram kumar", father: "shyam" });
  assert.equal(search.students.find(s => s.pen === "21200000003").addedBy, "Centre One");
});

test("new students: name and father required, placeholder mobiles refused, duplicates blocked", () => {
  const { context, spreadsheets } = makeContext();
  const token = login(context, spreadsheets, "09150207401");
  assert.equal(call(context, { action: "add", token, name: "Sonu", father: "" }).ok, false);
  assert.equal(call(context, { action: "add", token, name: "Sonu", father: "Raju", mobile: "9999999999" }).ok, false);
  assert.equal(call(context, { action: "add", token, name: "Sonu", father: "Raju", mobile: "12345" }).ok, false);
  const ok = call(context, { action: "add", ...ids(context), token, name: " Sonu  Kumar ", father: "Raju", mobile: "+91 98765 43210", nios: true, enrolment: "=HYPERLINK(1)" });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.entry.name, "Sonu Kumar");
  assert.equal(ok.entry.mobile, "9876543210");
  assert.equal(ok.entry.nios, true);
  assert.equal(ok.entry.niosOn, "2026-12-23");
  assert.equal(ok.entry.enrolment, "=HYPERLINK(1)", "shown as typed");
  const stored = spreadsheets.store.sheets.Students.rows[1];
  assert.equal(stored[13], "'=HYPERLINK(1)", "stored as text, not a formula");
  assert.equal(call(context, { action: "add", ...ids(context), token, name: "sonu kumar", father: "RAJU" }).ok, false);
  const noIds = call(context, { action: "add", token, name: "Sonu", father: "Raju" });
  assert.equal(noIds.ok, false, "mobile and Aadhaar are required");
  assert.equal(call(context, { action: "add", token, name: "Sonu", father: "Raju", mobile: "9812345670" }).ok, false, "Aadhaar required");
});

test("NIOS status can be updated and entries removed, only by the owning centre", () => {
  const { context, spreadsheets } = makeContext();
  const one = login(context, spreadsheets, "09150207401");
  const two = login(context, spreadsheets, "09150207402");
  const entry = call(context, { action: "add", ...ids(context), token: one, pen: "21200000001" }).entry;
  assert.equal(call(context, { action: "update", token: two, id: entry.id, nios: true }).ok, false);
  assert.equal(call(context, { action: "remove", token: two, id: entry.id }).ok, false);
  const done = call(context, { action: "update", token: one, id: entry.id, nios: true, enrolment: "NIOS123" });
  assert.equal(done.entry.nios, true);
  assert.equal(done.entry.enrolment, "NIOS123");
  assert.equal(done.entry.niosOn, "2026-12-23");
  const undone = call(context, { action: "update", token: one, id: entry.id, nios: false, enrolment: "NIOS123" });
  assert.equal(undone.entry.nios, false);
  assert.equal(undone.entry.enrolment, "");
  assert.equal(undone.entry.niosOn, "");
  const home = call(context, { action: "home", token: one });
  assert.equal(home.entries.length, 1);
  assert.equal(home.list.length, 1);
  assert.equal(home.list[0].addedByMe, true);
  assert.equal(call(context, { action: "remove", token: one, id: entry.id }).ok, true);
  assert.equal(call(context, { action: "home", token: one }).entries.length, 0);
  assert.equal(spreadsheets.store.sheets["Audit Log"].rows.length, 5);
});

test("admin report counts list/new and NIOS done/pending per centre; centres cannot see it", () => {
  const { context, spreadsheets } = makeContext({ adminPassword: "a-long-admin-password" });
  const one = login(context, spreadsheets, "09150207401");
  call(context, { action: "add", ...ids(context), token: one, pen: "21200000001", nios: true });
  call(context, { action: "add", ...ids(context), token: one, name: "New Kid", father: "New Father" });
  assert.equal(call(context, { action: "report", token: one }).ok, false);
  assert.equal(call(context, { action: "adminLogin", password: "wrong" }).ok, false);
  const admin = call(context, { action: "adminLogin", password: "a-long-admin-password" });
  assert.equal(admin.ok, true);
  const report = call(context, { action: "report", token: admin.token });
  const centre = report.centres.find(c => c.udise === "09150207401");
  assert.deepEqual([centre.total, centre.list, centre.fresh, centre.nios, centre.pending], [2, 1, 1, 1, 1]);
  assert.equal(report.centres.length, 3);
  assert.equal(call(context, { action: "entries", token: admin.token }).entries.length, 2);
  assert.equal(call(context, { action: "pins", token: admin.token }).pins.length, 3);
  const all = call(context, { action: "allStudents", token: admin.token });
  assert.deepEqual(all.headers, ["Student PEN", "District Name", "Student Name", "Father Name", "Current Status"]);
  assert.equal(all.rows.length, 2, "blank rows dropped");
  assert.equal(all.rows[1][2], "RAMESH");
  assert.equal(call(context, { action: "allStudents", token: one }).ok, false, "centres cannot download the full list");
  const drop = call(context, { action: "dropouts", token: admin.token });
  assert.equal(drop.total, 3);
  assert.deepEqual(drop.districts, { AGRA: 2, MATHURA: 1 });
  assert.equal(call(context, { action: "dropouts", token: admin.token }).total, 3, "served from cache");
});

test("short admin passwords in Script Properties never allow login", () => {
  const { context } = makeContext({ adminPassword: "short" });
  assert.equal(call(context, { action: "adminLogin", password: "short" }).ok, false);
});

test("name search matches from the start of words, not inside them", () => {
  const { context } = makeContext();
  const m = (target, query) => context.misMatches_(target, context.misWords_(query));
  assert.equal(m("RAM KUMAR", "ram"), true);
  assert.equal(m("RAMESH", "ram"), true);
  assert.equal(m("RAM KUMAR", "kumar ram"), true);
  assert.equal(m("RAM KUMAR", "ramkumar"), true);
  assert.equal(m("HIMANSHU SHRAMA", "ram"), false);
  assert.equal(m("PRAMOD KUMAR", "ram"), false);
  assert.equal(m("R.K. SINGH", "singh"), true);
});

test("mobile helper accepts real numbers only", () => {
  const { context } = makeContext();
  assert.equal(context.misMobile_("09876543210"), "9876543210");
  assert.equal(context.misMobile_("5876543210"), "");
  assert.equal(context.misMobile_("8888888888"), "");
});

test("centre status: NIOS login received and training needed are saved once per centre and shown to admin", () => {
  const { context, spreadsheets } = makeContext({ adminPassword: "a-long-admin-password" });
  const one = login(context, spreadsheets, "09150207401");
  assert.deepEqual(call(context, { action: "home", token: one }).status, { login: "", training: "", updatedAt: "" });
  assert.equal(call(context, { action: "setStatus", token: one, login: "Yes" }).ok, false, "both answers are required");
  assert.equal(call(context, { action: "setStatus", token: one, login: "Maybe", training: "No" }).ok, false);
  assert.equal(call(context, { action: "setStatus", token: one, login: "No", training: "Yes" }).ok, true);
  const changed = call(context, { action: "setStatus", token: one, login: "Yes", training: "Yes" });
  assert.equal(changed.status.login, "Yes");
  const rows = spreadsheets.store.sheets["Centre Status"].rows;
  assert.equal(rows.length, 2, "one row per centre, updated in place");
  assert.deepEqual(rows[1].slice(0, 6), ["09150207401", "Centre One", "AGRA", rows[1][3], "Yes", "Yes"]);
  assert.equal(call(context, { action: "home", token: one }).status.training, "Yes");

  const admin = call(context, { action: "adminLogin", password: "a-long-admin-password" });
  assert.equal(call(context, { action: "setStatus", token: admin.token, login: "Yes", training: "No" }).ok, false, "admin cannot answer for a centre");
  const report = call(context, { action: "report", token: admin.token }).centres;
  const c1 = report.find(c => c.udise === "09150207401"), c2 = report.find(c => c.udise === "09150207402");
  assert.equal(c1.login, "Yes"); assert.equal(c1.training, "Yes"); assert.ok(c1.statusOn);
  assert.equal(c2.login, ""); assert.equal(c2.training, "");
});

test("the mapped list is cached (gzipped chunks) and searches use the cache", () => {
  const { context, spreadsheets } = makeContext();
  const token = login(context, spreadsheets, "09150207401");
  assert.equal(call(context, { action: "search", token, name: "ramesh" }).total, 1);
  assert.ok(spreadsheets.cache.get("mis:students"), "cache written");
  spreadsheets.source.sheets["All Student Data"].rows.push(
    ["21200000009", "AGRA", "Block", "09000000000", "Old School", "RAMESH NEW", "MALE", "", "", "X", "10", "2024-25", "Not Studying", "Own school", "09150207401", "Centre One"]);
  assert.equal(call(context, { action: "search", token, name: "ramesh" }).total, 1, "served from cache");
  spreadsheets.cache.delete("mis:students");
  assert.equal(call(context, { action: "search", token, name: "ramesh" }).total, 2, "re-read after the cache expires");
  const found = call(context, { action: "search", token, name: "ramesh" }).students.find(s => s.pen === "21200000002");
  assert.equal(found.father, "MOHAN"); assert.equal(found.listedName, "Centre Two"); assert.equal(found.mobile, "XXXXXX0002");
});

test("admin pending list: only NIOS-pending entries, with list details for NIOS", () => {
  const { context, spreadsheets } = makeContext({ adminPassword: "a-long-admin-password" });
  const one = login(context, spreadsheets, "09150207401");
  assert.equal(call(context, { action: "add", ...ids(context), token: one, pen: "21200000001", nios: false }).ok, true);
  assert.equal(call(context, { action: "add", ...ids(context), token: one, pen: "21200000002", nios: true }).ok, true);
  assert.equal(call(context, { action: "add", ...ids(context), token: one, name: "NEW CHILD", father: "NEW FATHER", mobile: "9812345678", nios: false }).ok, true);
  assert.equal(call(context, { action: "pendingList", token: one }).ok, false, "centres cannot download it");
  const admin = call(context, { action: "adminLogin", password: "a-long-admin-password" });
  const list = call(context, { action: "pendingList", token: admin.token }).students;
  assert.equal(list.length, 2);
  const listed = list.find(s => s.pen === "21200000001");
  assert.equal(listed.mother, "SITA"); assert.equal(listed.ai, "G1"); assert.match(listed.mobile, /^98\d{8}$/);
  const fresh = list.find(s => s.type === "New");
  assert.equal(fresh.name, "NEW CHILD"); assert.equal(fresh.mobile, "9812345678"); assert.equal(fresh.mother, "");
});

test("new student: mother and Aadhaar saved; Aadhaar validated, unique, masked for centres, full only in the pending list", () => {
  const { context, spreadsheets } = makeContext({ adminPassword: "a-long-admin-password" });
  const one = login(context, spreadsheets, "09150207401");
  const valid = "234123412346"; // passes the Verhoeff check
  assert.equal(call(context, { action: "add", mobile: "9812345670", token: one, name: "A CHILD", father: "A FATHER", aadhaar: "234123412345" }).ok, false, "bad check digit");
  assert.equal(call(context, { action: "add", mobile: "9812345670", token: one, name: "A CHILD", father: "A FATHER", aadhaar: "1234 1234 1234" }).ok, false);
  const added = call(context, { action: "add", token: one, name: "A CHILD", father: "A FATHER", mother: "A MOTHER", mobile: "9812345678", aadhaar: "2341 2341 2346" });
  assert.equal(added.ok, true, added.error);
  assert.equal(added.entry.mother, "A MOTHER"); assert.equal(added.entry.aadhaar, "XXXX XXXX 2346");
  const row = spreadsheets.store.sheets["Students"].rows[1];
  assert.equal(row[17], "A MOTHER"); assert.equal(row[18], valid);
  const two = login(context, spreadsheets, "09150207402");
  const again = call(context, { action: "add", mobile: "9812345670", token: two, name: "OTHER NAME", father: "OTHER", aadhaar: valid });
  assert.equal(again.ok, false); assert.match(again.error, /Centre One/);
  assert.equal(call(context, { action: "home", token: one }).entries[0].aadhaar, "XXXX XXXX 2346");
  const admin = call(context, { action: "adminLogin", password: "a-long-admin-password" });
  assert.equal(call(context, { action: "entries", token: admin.token }).entries[0].aadhaar, "XXXX XXXX 2346");
  assert.equal(call(context, { action: "pendingList", token: admin.token }).students[0].aadhaar, valid);
});

test("an older Students sheet gets the new columns added at the end", () => {
  const { context, spreadsheets } = makeContext();
  const old = ['Record ID', 'Centre UDISE', 'Centre Name', 'District', 'Block', 'Type', 'Student PEN', 'Student Name', 'Father Name', 'Mobile No',
    'Listed Centre UDISE', 'Listed Centre Name', 'NIOS Admission', 'NIOS Enrolment No', 'Added On', 'NIOS Admission On', 'Updated At'];
  spreadsheets.store.sheets["Students"] = makeSheet([old.slice()]);
  const one = login(context, spreadsheets, "09150207401");
  const added = call(context, { action: "add", ...ids(context), token: one, name: "B CHILD", father: "B FATHER", mother: "B MOTHER" });
  assert.equal(added.ok, true, added.error);
  assert.deepEqual(spreadsheets.store.sheets["Students"].rows[0].slice(-2), ["Mother Name", "Aadhaar No"]);
});

test("listed students also need a current mobile and Aadhaar; the centre's mobile is what NIOS gets", () => {
  const { context, spreadsheets } = makeContext({ adminPassword: "a-long-admin-password" });
  const one = login(context, spreadsheets, "09150207401");
  assert.equal(call(context, { action: "add", token: one, pen: "21200000001" }).ok, false, "no mobile / Aadhaar");
  assert.equal(call(context, { action: "add", token: one, pen: "21200000001", mobile: "9812345671" }).ok, false, "no Aadhaar");
  const id = ids(context);
  const added = call(context, { action: "add", token: one, pen: "21200000001", mobile: "9812345671", aadhaar: id.aadhaar });
  assert.equal(added.ok, true, added.error);
  assert.equal(added.entry.mobile, "9812345671");
  const clash = call(context, { action: "add", token: one, name: "SOMEONE", father: "ELSE", mobile: "9812345672", aadhaar: id.aadhaar });
  assert.equal(clash.ok, false, "Aadhaar unique across list and new students");
  const admin = call(context, { action: "adminLogin", password: "a-long-admin-password" });
  const row = call(context, { action: "pendingList", token: admin.token }).students[0];
  assert.equal(row.mobile, "9812345671"); assert.equal(row.aadhaar, id.aadhaar); assert.equal(row.mother, "SITA");
});
