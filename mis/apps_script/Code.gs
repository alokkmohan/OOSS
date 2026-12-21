const MIS_SOURCE_SHEET_ID = '1_O6YJji1mC3-8n4uhz1IBZnY-4CDXDPM8jBt-tgRcMI';
const MIS_SOURCE_TAB = 'All Student Data';
const MIS_CENTRES_TAB = 'Centre-wise Count';
const MIS_STORE_PROPERTY = 'MIS_STORE_ID';
const MIS_ADMIN_PROPERTY = 'MIS_ADMIN_PASSWORD';
const MIS_SESSION_SECONDS = 21600;
const MIS_LOGIN_LIMIT = 12;
const MIS_LOGIN_WINDOW_SECONDS = 900;
const MIS_ADMISSION_HEADERS = [
  'Record ID', 'Centre UDISE', 'Record Type', 'Student PEN', 'Student Name',
  'Father Name', 'Mother Name', 'Last School Name', 'Last UDISE Code',
  'Admission Class', 'Mobile No', 'Aadhaar Last 4', 'Aadhaar Verified',
  'Admission Date', 'NIOS Uploaded', 'NIOS Upload Date', 'NIOS Reference',
  'Created At', 'Updated At'
];
const MIS_AUDIT_HEADERS = ['Time', 'Centre UDISE', 'Action', 'Record ID'];

function setupMisStore() {
  const properties = PropertiesService.getScriptProperties();
  let id = properties.getProperty(MIS_STORE_PROPERTY);
  let ss;
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    ss = SpreadsheetApp.create('NIOS Admission MIS - Private');
    id = ss.getId();
    properties.setProperty(MIS_STORE_PROPERTY, id);
    const firstSheet = ss.getSheets()[0];
    if (firstSheet && firstSheet.getLastRow() === 0) firstSheet.setName('Admissions');
  }
  ensureMisSheet_(ss, 'Admissions', MIS_ADMISSION_HEADERS);
  ensureMisSheet_(ss, 'Audit Log', MIS_AUDIT_HEADERS);
  return { ok: true, spreadsheetUrl: ss.getUrl() };
}

function doGet() {
  return misJson_({ ok: false, error: 'Use the MIS application.' });
}

function doPost(e) {
  try {
    const body = JSON.parse(e && e.postData && e.postData.contents || '{}');
    if (body.action === 'login') return misJson_(misCentreLogin_(body));
    if (body.action === 'adminLogin') return misJson_(misAdminLogin_(body));
    if (body.action === 'logout') {
      const token = String(body.token || '');
      if (/^[a-f0-9]{64}$/.test(token)) CacheService.getScriptCache().remove('mis:session:' + token);
      return misJson_({ ok: true });
    }

    const session = misSession_(body.token);
    if (!session) return misJson_({ ok: false, error: 'Session expired. Please sign in again.' });

    if (body.action === 'students' && session.role === 'centre') {
      return misJson_({ ok: true, students: misMappedStudents_(session.udise) });
    }
    if (body.action === 'admissions' && session.role === 'centre') {
      return misJson_({ ok: true, admissions: misCentreAdmissions_(session.udise) });
    }
    if (body.action === 'saveAdmission' && session.role === 'centre') {
      return misJson_(misSaveAdmission_(session.udise, body.record || {}));
    }
    if (body.action === 'report' && session.role === 'admin') {
      return misJson_({ ok: true, centres: misReport_() });
    }
    return misJson_({ ok: false, error: 'This action is not available for this account.' });
  } catch (error) {
    console.error(error && error.stack ? error.stack : String(error));
    return misJson_({ ok: false, error: 'The request could not be completed. Please try again or contact the MIS administrator.' });
  }
}

function misCentreLogin_(body) {
  const udise = misCode_(body.userId);
  const password = String(body.password || '');
  if (!/^\d{11}$/.test(udise) || misCode_(password.replace(/\s/g, '')) !== udise) {
    return { ok: false, error: 'User ID or password is incorrect, or sign-in is temporarily unavailable.' };
  }

  const centre = misCentreInfo_(udise);
  if (!centre) {
    return { ok: false, error: 'User ID or password is incorrect, or sign-in is temporarily unavailable.' };
  }

  const token = misNewToken_();
  CacheService.getScriptCache().put('mis:session:' + token,
    JSON.stringify({ role: 'centre', udise: udise, centreName: centre.name }),
    MIS_SESSION_SECONDS);
  return { ok: true, token: token, role: 'centre', centreName: centre.name, udise: udise };
}

function misAdminLogin_(body) {
  const password = String(body.password || '');
  if (!password || password.length > 512 || !misCheckLoginRate_('admin')) {
    return { ok: false, error: 'Admin password is incorrect, or sign-in is temporarily unavailable.' };
  }
  const expected = PropertiesService.getScriptProperties().getProperty(MIS_ADMIN_PROPERTY) || '';
  if (expected.length < 32 || !misSafeEqual_(password, expected)) {
    return { ok: false, error: 'Admin password is incorrect, or sign-in is temporarily unavailable.' };
  }

  misClearLoginRate_('admin');
  const token = misNewToken_();
  CacheService.getScriptCache().put('mis:session:' + token, JSON.stringify({ role: 'admin' }),
    MIS_SESSION_SECONDS);
  return { ok: true, token: token, role: 'admin' };
}

function misSession_(token) {
  const value = String(token || '');
  if (!/^[a-f0-9]{64}$/.test(value)) return null;
  const cached = CacheService.getScriptCache().get('mis:session:' + value);
  return cached ? JSON.parse(cached) : null;
}

function misCheckLoginRate_(identity) {
  const cache = CacheService.getScriptCache();
  const key = 'mis:login:' + misPasswordHash_(String(identity), 'rate-limit');
  const count = Number(cache.get(key) || 0);
  if (count >= MIS_LOGIN_LIMIT) return false;
  cache.put(key, String(count + 1), MIS_LOGIN_WINDOW_SECONDS);
  return true;
}

function misClearLoginRate_(identity) {
  CacheService.getScriptCache().remove('mis:login:' +
    misPasswordHash_(String(identity), 'rate-limit'));
}

function misMappedStudents_(udise) {
  const sheet = SpreadsheetApp.openById(MIS_SOURCE_SHEET_ID).getSheetByName(MIS_SOURCE_TAB);
  if (!sheet) throw new Error('Mapped student sheet is missing.');
  const header = misHeader_(sheet, 'Centre UDISE Code');
  const centreCol = header.headers.indexOf('Centre UDISE Code') + 1;
  const count = sheet.getLastRow() - header.row;
  if (count <= 0) return [];

  const centreCodes = sheet.getRange(header.row + 1, centreCol, count, 1).getDisplayValues();
  const rowNumbers = [];
  centreCodes.forEach((row, index) => {
    if (misCode_(row[0]) === udise) rowNumbers.push(header.row + 1 + index);
  });

  const rows = [];
  let runStart = -1;
  let previous = -2;
  rowNumbers.concat([Infinity]).forEach(rowNumber => {
    if (rowNumber !== previous + 1) {
      if (runStart >= 0) {
        rows.push(...sheet.getRange(runStart, 1, previous - runStart + 1, header.headers.length)
          .getDisplayValues());
      }
      runStart = rowNumber === Infinity ? -1 : rowNumber;
    }
    previous = rowNumber;
  });

  return rows.map(row => ({
    pen: misValue_(row, header.headers, 'Student PEN'),
    name: misValue_(row, header.headers, 'Student Name'),
    fatherName: misValue_(row, header.headers, 'Father Name'),
    motherName: misValue_(row, header.headers, 'Mother Name'),
    mobile: misValue_(row, header.headers, 'Mobile No'),
    lastSchoolName: misValue_(row, header.headers, 'Last School Name'),
    lastUdiseCode: misValue_(row, header.headers, 'Last UDISE Code'),
    lastClass: misValue_(row, header.headers, 'Last Class'),
    eligibleClass: misValue_(row, header.headers, 'Eligible Class to Import')
  })).filter(student => student.pen || student.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function misCentreInfo_(udise) {
  const sheet = SpreadsheetApp.openById(MIS_SOURCE_SHEET_ID).getSheetByName(MIS_CENTRES_TAB);
  if (!sheet) throw new Error('Centre master sheet is missing.');
  const header = misHeader_(sheet, 'Centre UDISE');
  const codeCol = header.headers.indexOf('Centre UDISE');
  const nameCol = header.headers.indexOf('Centre Name');
  const count = sheet.getLastRow() - header.row;
  if (codeCol < 0 || nameCol < 0 || count <= 0) return null;
  const rows = sheet.getRange(header.row + 1, 1, count, header.headers.length).getDisplayValues();
  const row = rows.find(item => misCode_(item[codeCol]) === udise);
  return row ? { name: String(row[nameCol] || '').trim() } : null;
}

function misCentreAdmissions_(udise) {
  const sheet = ensureMisSheet_(misStore_(), 'Admissions', MIS_ADMISSION_HEADERS);
  const count = sheet.getLastRow() - 1;
  if (count <= 0) return [];
  return sheet.getRange(2, 1, count, MIS_ADMISSION_HEADERS.length).getDisplayValues()
    .filter(row => misCode_(row[1]) === udise)
    .map(misAdmissionObject_)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function misSaveAdmission_(udise, input) {
  const type = input.recordType === 'new' ? 'new' : input.recordType === 'mapped' ? 'mapped' : '';
  if (!type) return { ok: false, error: 'Choose a listed student or a new admission.' };

  let base = {};
  const pen = String(input.studentPen || '').trim();
  if (type === 'mapped') {
    if (!pen) return { ok: false, error: 'Select a student from your centre list.' };
    base = misMappedStudents_(udise).find(student => student.pen === pen);
    if (!base) return { ok: false, error: 'That student is not mapped to your centre.' };
  } else {
    const name = misClean_(input.studentName, 120);
    const fatherName = misClean_(input.fatherName, 120);
    const motherName = misClean_(input.motherName, 120);
    const lastSchoolName = misClean_(input.lastSchoolName, 200);
    if (!name || !fatherName || !motherName || !lastSchoolName) {
      return { ok: false, error: 'Enter the student, father, mother, and previous school names.' };
    }
    base = { name: name, fatherName: fatherName, motherName: motherName,
      lastSchoolName: lastSchoolName, lastUdiseCode: '' };
  }

  const admissionClass = String(input.admissionClass || '');
  if (admissionClass !== '10' && admissionClass !== '12') {
    return { ok: false, error: 'Admission class must be 10 or 12.' };
  }
  const mobile = misMobile_(input.mobile || base.mobile);
  if (!mobile) return { ok: false, error: 'Enter a valid 10-digit mobile number.' };
  const aadhaarLast4 = String(input.aadhaarLast4 || '').trim();
  if (aadhaarLast4 && !/^\d{4}$/.test(aadhaarLast4)) {
    return { ok: false, error: 'Enter only the last four Aadhaar digits.' };
  }
  const aadhaarVerified = input.aadhaarVerified === true;
  if (aadhaarVerified && !aadhaarLast4) {
    return { ok: false, error: 'Enter the last four digits before marking Aadhaar verified.' };
  }
  const admissionDate = misDate_(input.admissionDate);
  if (!admissionDate) return { ok: false, error: 'Enter a valid admission date.' };
  const niosUploaded = input.niosUploaded === true;
  const niosUploadDate = niosUploaded ? misDate_(input.niosUploadDate) : '';
  const niosReference = niosUploaded ? misClean_(input.niosReference, 80) : '';
  if (niosUploaded && (!niosUploadDate || !niosReference)) {
    return { ok: false, error: 'For NIOS-uploaded students, enter the upload date and NIOS reference.' };
  }

  const store = misStore_();
  const sheet = ensureMisSheet_(store, 'Admissions', MIS_ADMISSION_HEADERS);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, error: 'Another update is running. Please try again.' };
  try {
    const last = sheet.getLastRow();
    const values = last > 1 ? sheet.getRange(2, 1, last - 1, MIS_ADMISSION_HEADERS.length).getDisplayValues() : [];
    let index = -1;
    const recordId = String(input.recordId || '');
    if (recordId) {
      index = values.findIndex(row => row[0] === recordId && misCode_(row[1]) === udise);
      if (index < 0) return { ok: false, error: 'Admission record not found for this centre.' };
    } else if (type === 'mapped' && pen) {
      index = values.findIndex(row => misCode_(row[1]) === udise && row[2] === 'mapped' && row[3] === pen);
    }

    const now = new Date().toISOString();
    const id = index >= 0 ? values[index][0] : misNewToken_();
    const createdAt = index >= 0 ? values[index][17] : now;
    const row = [
      id, udise, type, type === 'mapped' ? pen : '',
      type === 'mapped' ? base.name : misClean_(input.studentName, 120),
      type === 'mapped' ? base.fatherName : misClean_(input.fatherName, 120),
      type === 'mapped' ? base.motherName : misClean_(input.motherName, 120),
      type === 'mapped' ? base.lastSchoolName : misClean_(input.lastSchoolName, 200),
      type === 'mapped' ? base.lastUdiseCode : '',
      admissionClass, mobile, aadhaarLast4, aadhaarVerified ? 'Yes' : 'No',
      admissionDate, niosUploaded ? 'Yes' : 'No', niosUploadDate, niosReference,
      createdAt, now
    ].map(misSheetSafeText_);
    const targetRow = index >= 0 ? index + 2 : sheet.getLastRow() + 1;
    sheet.getRange(targetRow, 1, 1, row.length).setNumberFormat('@');
    sheet.getRange(targetRow, 1, 1, row.length).setValues([row]);
    let warning = '';
    try {
      misAudit_(store, udise, index >= 0 ? 'updated' : 'created', id);
    } catch (error) {
      console.error(error && error.stack ? error.stack : String(error));
      warning = 'Admission save ho gaya, lekin audit log update nahi hua. MIS admin ko batayein.';
    }
    return { ok: true, record: misAdmissionObject_(row), warning: warning };
  } finally {
    lock.releaseLock();
  }
}

function misReport_() {
  const source = SpreadsheetApp.openById(MIS_SOURCE_SHEET_ID);
  const centresSheet = source.getSheetByName(MIS_CENTRES_TAB);
  if (!centresSheet) throw new Error('Centre master sheet is missing.');
  const sourceHeader = misHeader_(centresSheet, 'Centre UDISE');
  const centreData = centresSheet.getRange(
    sourceHeader.row, 1, centresSheet.getLastRow() - sourceHeader.row + 1,
    centresSheet.getLastColumn()
  ).getDisplayValues();
  const headers = centreData[0] || [];
  const codeCol = headers.indexOf('Centre UDISE');
  const nameCol = headers.indexOf('Centre Name');
  const districtCol = headers.indexOf('District');
  const blockCol = headers.indexOf('Block');
  if ([codeCol, nameCol, districtCol, blockCol].some(index => index < 0)) {
    throw new Error('Centre master headers are missing.');
  }

  const counts = new Map();
  const admissions = ensureMisSheet_(misStore_(), 'Admissions', MIS_ADMISSION_HEADERS);
  const last = admissions.getLastRow();
  if (last > 1) {
    admissions.getRange(2, 1, last - 1, MIS_ADMISSION_HEADERS.length).getDisplayValues().forEach(row => {
      const code = misCode_(row[1]);
      if (!code) return;
      const count = counts.get(code) || { total: 0, mapped: 0, new: 0, niosUploaded: 0, niosPending: 0 };
      count.total++;
      count[row[2] === 'mapped' ? 'mapped' : 'new']++;
      count[row[14] === 'Yes' ? 'niosUploaded' : 'niosPending']++;
      counts.set(code, count);
    });
  }

  return centreData.slice(1).map(row => {
    const code = misCode_(row[codeCol]);
    const count = counts.get(code) || { total: 0, mapped: 0, new: 0, niosUploaded: 0, niosPending: 0 };
    return {
      udise: code, name: row[nameCol], district: row[districtCol], block: row[blockCol],
      total: count.total, mapped: count.mapped, new: count.new,
      niosUploaded: count.niosUploaded, niosPending: count.niosPending
    };
  }).filter(centre => centre.udise);
}

function misAudit_(store, udise, action, recordId) {
  const sheet = ensureMisSheet_(store, 'Audit Log', MIS_AUDIT_HEADERS);
  sheet.appendRow([new Date().toISOString(), udise, action, recordId]);
}

function misAdmissionObject_(row) {
  return {
    id: row[0], recordType: row[2], studentPen: row[3], studentName: row[4],
    fatherName: row[5], motherName: row[6], lastSchoolName: row[7],
    lastUdiseCode: row[8], admissionClass: row[9], mobile: row[10],
    aadhaarLast4: row[11], aadhaarVerified: row[12] === 'Yes',
    admissionDate: row[13], niosUploaded: row[14] === 'Yes',
    niosUploadDate: row[15], niosReference: row[16],
    createdAt: row[17], updatedAt: row[18]
  };
}

function misHeader_(sheet, required) {
  const columns = sheet.getLastColumn();
  if (!columns) throw new Error('Required sheet headers are missing.');
  const top = sheet.getRange(1, 1, Math.min(3, sheet.getLastRow()), columns).getDisplayValues();
  for (let index = 0; index < top.length; index++) {
    if (top[index].indexOf(required) >= 0) return { row: index + 1, headers: top[index] };
  }
  throw new Error('Required sheet headers are missing.');
}

function misValue_(row, headers, name) {
  const index = headers.indexOf(name);
  return index < 0 ? '' : String(row[index] || '').trim();
}

function ensureMisSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else {
    const existing = sheet.getRange(1, 1, 1, headers.length).getDisplayValues()[0];
    if (headers.some((header, index) => existing[index] !== header)) {
      throw new Error('Unexpected columns in the ' + name + ' sheet.');
    }
  }
  return sheet;
}

function misStore_() {
  const id = PropertiesService.getScriptProperties().getProperty(MIS_STORE_PROPERTY);
  if (!id) throw new Error('Run setupMisStore() before using the MIS.');
  return SpreadsheetApp.openById(id);
}

function misCode_(value) {
  const code = String(value === null || value === undefined ? '' : value).trim().replace(/\.0$/, '');
  return /^\d{10}$/.test(code) ? '0' + code : code;
}

function misClean_(value, maxLength) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, maxLength);
}

function misSheetSafeText_(value) {
  const text = String(value === null || value === undefined ? '' : value);
  return /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
}

function misMobile_(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 12 && digits.slice(0, 2) === '91' ? digits.slice(2) :
    digits.length === 10 ? digits : '';
}

function misDate_(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = new Date(date + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
}

function misPasswordHash_(password, salt) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(salt) + '\u0000' + String(password),
    Utilities.Charset.UTF_8
  );
  return Utilities.base64Encode(bytes);
}

function misSafeEqual_(left, right) {
  const a = String(left);
  const b = String(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    difference |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function misRandomHex_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
}

function misNewToken_() {
  return misRandomHex_();
}

function misJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
