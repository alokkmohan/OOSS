const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "apps_script", "Code.gs"),
  "utf8"
);
const context = {
  Utilities: {
    DigestAlgorithm: { SHA_256: "sha256" },
    Charset: { UTF_8: "utf8" },
    computeDigest(_algorithm, value) {
      return [...crypto.createHash("sha256").update(value, "utf8").digest()];
    },
    base64Encode(bytes) {
      return Buffer.from(bytes).toString("base64");
    }
  }
};
vm.createContext(context);
vm.runInContext(source, context);

test("normalizes 10-digit UDISE codes and leaves other values intact", () => {
  assert.equal(context.misCode_("9150207401"), "09150207401");
  assert.equal(context.misCode_("09150207401"), "09150207401");
  assert.equal(context.misCode_("not-a-code"), "not-a-code");
});

test("accepts only real ISO admission dates", () => {
  assert.equal(context.misDate_("2026-12-21"), "2026-12-21");
  assert.equal(context.misDate_("2026-02-30"), "");
  assert.equal(context.misDate_("21-12-2026"), "");
});

test("normalizes Indian mobile formats and rejects invalid lengths", () => {
  assert.equal(context.misMobile_("9876543210"), "9876543210");
  assert.equal(context.misMobile_("+91 98765 43210"), "9876543210");
  assert.equal(context.misMobile_("12345"), "");
});

test("escapes formula-like text before saving it in Google Sheets", () => {
  assert.equal(context.misSheetSafeText_("=IMPORTXML()"), "'=IMPORTXML()");
  assert.equal(context.misSheetSafeText_("-1+1"), "'-1+1");
  assert.equal(context.misSheetSafeText_("Student Name"), "Student Name");
});

test("password verification is salted and uses a constant-length comparison", () => {
  const hash = context.misPasswordHash_("random-centre-password", "unique-salt");
  assert.equal(context.misSafeEqual_(hash, context.misPasswordHash_("random-centre-password", "unique-salt")), true);
  assert.equal(context.misSafeEqual_(hash, context.misPasswordHash_("different-password", "unique-salt")), false);
  assert.notEqual(hash, context.misPasswordHash_("random-centre-password", "different-salt"));
});

test("admission validation rejects full Aadhaar numbers before accessing storage", () => {
  const result = context.misSaveAdmission_("09150207401", {
    recordType: "new",
    studentName: "Test Student",
    fatherName: "Test Father",
    motherName: "Test Mother",
    lastSchoolName: "Test School",
    admissionClass: "10",
    mobile: "9876543210",
    aadhaarLast4: "123456789012",
    admissionDate: "2026-12-21",
    niosUploaded: false
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "Enter only the last four Aadhaar digits.");
});

test("NIOS-uploaded admissions require both date and reference", () => {
  const result = context.misSaveAdmission_("09150207401", {
    recordType: "new",
    studentName: "Test Student",
    fatherName: "Test Father",
    motherName: "Test Mother",
    lastSchoolName: "Test School",
    admissionClass: "12",
    mobile: "9876543210",
    admissionDate: "2026-12-21",
    niosUploaded: true
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "For NIOS-uploaded students, enter the upload date and NIOS reference.");
});
