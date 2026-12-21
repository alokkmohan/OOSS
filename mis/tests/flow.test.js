const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function makeSheet(name, rows) {
  const sheet = {
    name,
    rows,
    getLastRow() {
      return this.rows.length;
    },
    getLastColumn() {
      return this.rows.reduce((max, row) => Math.max(max, row.length), 0);
    },
    getRange(row, column, rowCount, columnCount) {
      return {
        getValues() {
          return Array.from({ length: rowCount }, (_, r) =>
            Array.from({ length: columnCount }, (_, c) => {
              const value = sheet.rows[row - 1 + r] && sheet.rows[row - 1 + r][column - 1 + c];
              return value == null ? "" : value;
            }));
        },
        getDisplayValues() {
          return this.getValues().map(values => values.map(String));
        },
        setValues(values) {
          values.forEach((valuesRow, r) => {
            while (sheet.rows.length < row + r) sheet.rows.push([]);
            valuesRow.forEach((value, c) => {
              sheet.rows[row - 1 + r][column - 1 + c] = value;
            });
          });
          return this;
        },
        setNumberFormat() {
          return this;
        },
        setFontWeight() {
          return this;
        }
      };
    },
    appendRow(row) {
      this.rows.push(row);
    },
    setFrozenRows() {}
  };
  return sheet;
}

function makeSpreadsheet(sheets) {
  return {
    getSheetByName(name) {
      return sheets[name] || null;
    },
    insertSheet(name) {
      sheets[name] = makeSheet(name, []);
      return sheets[name];
    }
  };
}

function makeContext() {
  const spreadsheets = {};
  const properties = new Map();
  const cache = new Map();
  let uuid = 1;
  const context = {
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" },
      Charset: { UTF_8: "utf8" },
      computeDigest(_algorithm, value) {
        return [...crypto.createHash("sha256").update(value, "utf8").digest()];
      },
      base64Encode(bytes) {
        return Buffer.from(bytes).toString("base64");
      },
      getUuid() {
        return `00000000-0000-4000-8000-${String(uuid++).padStart(12, "0")}`;
      }
    },
    SpreadsheetApp: {
      openById(id) {
        if (!spreadsheets[id]) throw new Error("Missing test spreadsheet: " + id);
        return spreadsheets[id];
      }
    },
    PropertiesService: {
      getScriptProperties() {
        return { getProperty: key => properties.get(key) || "" };
      }
    },
    LockService: {
      getScriptLock() {
        return { tryLock: () => true, releaseLock() {} };
      }
    },
    CacheService: {
      getScriptCache() {
        return {
          get: key => cache.get(key) || null,
          put: (key, value) => cache.set(key, value),
          remove: key => cache.delete(key)
        };
      }
    },
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(
    path.join(__dirname, "..", "apps_script", "Code.gs"), "utf8"
  ), context);

  const sourceHeaders = [
    "Student PEN", "Student Name", "Father Name", "Mother Name", "Mobile No",
    "Last School Name", "Last UDISE Code", "Last Class", "Eligible Class to Import",
    "Centre UDISE Code"
  ];
  const sourceId = vm.runInContext("MIS_SOURCE_SHEET_ID", context);
  const storeProperty = vm.runInContext("MIS_STORE_PROPERTY", context);
  const admissionHeaders = vm.runInContext("MIS_ADMISSION_HEADERS", context);
  const auditHeaders = vm.runInContext("MIS_AUDIT_HEADERS", context);
  spreadsheets[sourceId] = makeSpreadsheet({
    "All Student Data": makeSheet("All Student Data", [
      sourceHeaders,
      ["10000000001", "Mapped One", "Father One", "Mother One", "9876543210", "School One", "09150206004", "9", "10", "09150207401"],
      ["20000000002", "Mapped Two", "Father Two", "Mother Two", "9876543211", "School Two", "09150206005", "11", "12", "09150207402"]
    ]),
    "Centre-wise Count": makeSheet("Centre-wise Count", [
      ["Centre UDISE", "Centre Name", "District", "Block"],
      ["09150207401", "Centre One", "Agra", "Block One"],
      ["09150207402", "Centre Two", "Agra", "Block Two"]
    ])
  });
  spreadsheets.store = makeSpreadsheet({
    Admissions: makeSheet("Admissions", [admissionHeaders]),
    "Audit Log": makeSheet("Audit Log", [auditHeaders])
  });
  properties.set(storeProperty, "store");
  return context;
}

test("centre login accepts the centre UDISE as both user ID and password", () => {
  const context = makeContext();
  const result = context.misCentreLogin_({
    userId: "09150207401",
    password: "09150207401"
  });
  assert.equal(result.ok, true);
  assert.equal(result.udise, "09150207401");
  assert.equal(result.centreName, "Centre One");
  assert.equal(context.misSession_(result.token).udise, "09150207401");

  const invalid = context.misCentreLogin_({
    userId: "09150207401",
    password: "wrong"
  });
  assert.equal(invalid.ok, false);
});

test("centre search is scoped and mapped admission updates do not duplicate", () => {
  const context = makeContext();
  const one = context.misMappedStudents_("09150207401");
  const other = context.misMappedStudents_("09150207402");
  assert.equal(one.length, 1);
  assert.equal(one[0].pen, "10000000001");
  assert.equal(other.length, 1);
  assert.equal(other[0].pen, "20000000002");

  const input = {
    recordType: "mapped",
    studentPen: "10000000001",
    admissionClass: "10",
    mobile: "9876543210",
    aadhaarLast4: "1234",
    aadhaarVerified: true,
    admissionDate: "2026-12-21",
    niosUploaded: true,
    niosUploadDate: "2026-12-21",
    niosReference: "NIOS-REF-1"
  };
  const first = context.misSaveAdmission_("09150207401", input);
  assert.equal(first.ok, true);
  assert.equal(first.record.studentName, "Mapped One");
  assert.equal(first.record.niosUploaded, true);

  const updated = context.misSaveAdmission_("09150207401", {
    ...input,
    admissionClass: "12",
    niosUploaded: false,
    niosUploadDate: "",
    niosReference: ""
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.record.id, first.record.id);
  assert.equal(updated.record.admissionClass, "12");
  assert.equal(updated.record.niosUploaded, false);
  assert.equal(context.misCentreAdmissions_("09150207401").length, 1);
});

test("new admission fields are stored separately and admin report exposes totals only", () => {
  const context = makeContext();
  const result = context.misSaveAdmission_("09150207401", {
    recordType: "new",
    studentName: "New Student",
    fatherName: "New Father",
    motherName: "New Mother",
    lastSchoolName: "Previous School",
    admissionClass: "10",
    mobile: "9876543212",
    aadhaarLast4: "4321",
    aadhaarVerified: true,
    admissionDate: "2026-12-21",
    niosUploaded: true,
    niosUploadDate: "2026-12-21",
    niosReference: "NIOS-REF-2"
  });
  assert.equal(result.ok, true);
  assert.equal(result.record.recordType, "new");
  assert.equal(result.record.aadhaarLast4, "4321");
  assert.equal("aadhaar" in result.record, false);

  const report = context.misReport_();
  const centre = report.find(row => row.udise === "09150207401");
  assert.deepEqual({
    total: centre.total,
    new: centre.new,
    niosUploaded: centre.niosUploaded,
    niosPending: centre.niosPending
  }, { total: 1, new: 1, niosUploaded: 1, niosPending: 0 });
  assert.equal("studentName" in centre, false);
});
