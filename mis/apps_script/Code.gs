// NIOS Admission MIS backend (separate Apps Script project "NIOS Admission MIS").
// Purpose: a centre records the students who come to it, and whether each one's
// NIOS admission is done or still pending. It is NOT a NIOS registration form.
// The map spreadsheet is only read; all MIS data lives in its own private sheet.

const MIS_SOURCE_SHEET_ID = '1_O6YJji1mC3-8n4uhz1IBZnY-4CDXDPM8jBt-tgRcMI';
const MIS_STUDENTS_TAB = 'All Student Data';
const MIS_CENTRES_TAB = 'Centre List';
const MIS_ALL_STUDENTS_TAB = 'Out of Schools student';
// The survey's full dropout list (the same tab the collect app counts as its target).
const MIS_COLLECT_SHEET_ID = '1WWifakyqkBoA922wu16bCYBZTjK2NyrxkVC_6eLBIV0';
const MIS_DROPOUT_TAB = 'Out of School Student Status - Raw data';
const MIS_STORE_PROPERTY = 'MIS_STORE_ID';
const MIS_ADMIN_PROPERTY = 'MIS_ADMIN_PASSWORD';
const MIS_ADMIN_MIN_LENGTH = 12;
const MIS_SESSION_SECONDS = 21600;
const MIS_LOGIN_LIMIT = 10;
const MIS_LOGIN_WINDOW_SECONDS = 900;
const MIS_SEARCH_LIMIT = 50;
const MIS_STUDENT_CACHE_SECONDS = 3600; // the map sheet is synced hourly
const MIS_CACHE_CHUNK = 90000;           // CacheService allows 100 KB per key
const MIS_TZ = 'Asia/Kolkata';

const MIS_ENTRIES_TAB = 'Students';
const MIS_PINS_TAB = 'Centre PIN';
const MIS_AUDIT_TAB = 'Audit Log';
const MIS_ENTRY_HEADERS = [
  'Record ID', 'Centre UDISE', 'Centre Name', 'District', 'Block', 'Type',
  'Student PEN', 'Student Name', 'Father Name', 'Mobile No',
  'Listed Centre UDISE', 'Listed Centre Name', 'NIOS Admission', 'NIOS Enrolment No',
  'Added On', 'NIOS Admission On', 'Updated At', 'Mother Name', 'Aadhaar No'
];
const MIS_COL = {
  id: 0, udise: 1, centreName: 2, district: 3, block: 4, type: 5, pen: 6, name: 7,
  father: 8, mobile: 9, listedUdise: 10, listedName: 11, nios: 12, enrolment: 13,
  addedOn: 14, niosOn: 15, updatedAt: 16, mother: 17, aadhaar: 18
};
const MIS_PIN_HEADERS = ['District', 'Block', 'Centre UDISE', 'Centre Name', 'NIOS AI Code', 'PIN'];
const MIS_AUDIT_HEADERS = ['Time', 'Centre UDISE', 'Action', 'Record ID'];
// One row per centre: has it got its NIOS login ID / password, and does it need training.
const MIS_STATUS_TAB = 'Centre Status';
const MIS_STATUS_HEADERS = ['Centre UDISE', 'Centre Name', 'District', 'Block', 'NIOS Login Received', 'Training Needed', 'Updated At'];

// ---------- setup ----------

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
  }
  ensureMisSheet_(ss, MIS_ENTRIES_TAB, MIS_ENTRY_HEADERS);
  ensureMisSheet_(ss, MIS_AUDIT_TAB, MIS_AUDIT_HEADERS);
  ensureMisSheet_(ss, MIS_STATUS_TAB, MIS_STATUS_HEADERS);
  misEnsurePins_(ss);
  return { ok: true, spreadsheetUrl: ss.getUrl() };
}

// ---------- web app ----------

function doGet() {
  return misJson_({ ok: false, error: 'Use the MIS application.' });
}

function doPost(e) {
  try {
    const body = JSON.parse(e && e.postData && e.postData.contents || '{}');
    return misJson_(misHandle_(body));
  } catch (error) {
    console.error(error && error.stack ? error.stack : String(error));
    return misJson_({ ok: false, error: 'सर्वर पर कार्य पूर्ण नहीं हो सका। कृपया कुछ समय बाद पुनः प्रयास करें।' });
  }
}

function misHandle_(body) {
  const action = String(body.action || '');
  if (action === 'login') return misCentreLogin_(body);
  if (action === 'adminLogin') return misAdminLogin_(body);
  if (action === 'logout') {
    const token = String(body.token || '');
    if (/^[a-f0-9]{64}$/.test(token)) CacheService.getScriptCache().remove('mis:session:' + token);
    return { ok: true };
  }

  const session = misSession_(body.token);
  if (!session) return { ok: false, expired: true, error: 'सत्र समाप्त हो गया है। कृपया पुनः लॉगिन करें।' };

  if (session.role === 'centre') {
    if (action === 'home') return misCentreHome_(session);
    if (action === 'search') return misSearch_(session, body);
    if (action === 'add') return misAdd_(session, body);
    if (action === 'update') return misUpdate_(session, body);
    if (action === 'remove') return misRemove_(session, body);
    if (action === 'setStatus') return misSetStatus_(session, body);
  } else if (session.role === 'admin') {
    if (action === 'report') return misReport_();
    if (action === 'entries') return { ok: true, entries: misEntryRows_(misStore_()).map(misEntryObject_) };
    if (action === 'pins') return { ok: true, pins: misPinList_(misStore_()) };
    if (action === 'allStudents') return misAllStudents_();
    if (action === 'dropouts') return misDropouts_();
    if (action === 'pendingList') return misPendingList_();
  }
  return { ok: false, error: 'यह कार्य इस लॉगिन से संभव नहीं है।' };
}

// ---------- login ----------

function misCentreLogin_(body) {
  const udise = misCode_(String(body.userId || '').replace(/\s/g, ''));
  const pin = String(body.password || '').replace(/\s/g, '');
  const fail = { ok: false, error: 'यू-डायस कोड अथवा पिन सही नहीं है।' };
  if (!/^\d{11}$/.test(udise) || !/^\d{6}$/.test(pin)) return fail;
  if (!misCheckLoginRate_('centre:' + udise)) {
    return { ok: false, error: 'अनेक बार गलत पिन दर्ज किया गया है। कृपया 15 मिनट बाद पुनः प्रयास करें।' };
  }

  const store = misStore_();
  let centre = misPinMap_(store).get(udise);
  if (!centre) {
    misEnsurePins_(store);
    centre = misPinMap_(store).get(udise);
  }
  if (!centre || !misSafeEqual_(pin, centre.pin)) return fail;

  misClearLoginRate_('centre:' + udise);
  const info = { udise: udise, name: centre.name, district: centre.district, block: centre.block, ai: centre.ai };
  const token = misNewToken_();
  CacheService.getScriptCache().put('mis:session:' + token,
    JSON.stringify(Object.assign({ role: 'centre' }, info)), MIS_SESSION_SECONDS);
  return { ok: true, token: token, role: 'centre', centre: info };
}

function misAdminLogin_(body) {
  const password = String(body.password || '');
  const fail = { ok: false, error: 'Wrong admin password.' };
  if (!password || password.length > 512) return fail;
  if (!misCheckLoginRate_('admin')) return { ok: false, error: 'Too many wrong attempts. Please try again after 15 minutes.' };
  const expected = PropertiesService.getScriptProperties().getProperty(MIS_ADMIN_PROPERTY) || '';
  if (expected.length < MIS_ADMIN_MIN_LENGTH || !misSafeEqual_(password, expected)) return fail;

  misClearLoginRate_('admin');
  const token = misNewToken_();
  CacheService.getScriptCache().put('mis:session:' + token, JSON.stringify({ role: 'admin' }), MIS_SESSION_SECONDS);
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
  CacheService.getScriptCache().remove('mis:login:' + misPasswordHash_(String(identity), 'rate-limit'));
}

// ---------- centre PINs ----------

function misCentres_() {
  const sheet = SpreadsheetApp.openById(MIS_SOURCE_SHEET_ID).getSheetByName(MIS_CENTRES_TAB);
  if (!sheet) throw new Error('Centre List sheet is missing.');
  const header = misHeader_(sheet, 'UDISE Code');
  const h = header.headers;
  const at = name => h.indexOf(name);
  const ai = h.findIndex(name => String(name).indexOf('NIOS AI Code') === 0);
  const cols = { udise: at('UDISE Code'), name: at('Centre Name'), district: at('District'), block: at('Block') };
  if (Object.keys(cols).some(key => cols[key] < 0)) throw new Error('Centre List headers are missing.');
  const count = sheet.getLastRow() - header.row;
  if (count <= 0) return [];
  return sheet.getRange(header.row + 1, 1, count, h.length).getDisplayValues()
    .map(row => ({
      udise: misCode_(row[cols.udise]),
      name: misText_(row[cols.name]),
      district: misText_(row[cols.district]),
      block: misText_(row[cols.block]),
      ai: ai >= 0 ? misText_(row[ai]) : ''
    }))
    .filter(centre => /^\d{11}$/.test(centre.udise));
}

// Adds a PIN row for every Centre List centre that has none. Existing PINs never change.
function misEnsurePins_(store) {
  const sheet = ensureMisSheet_(store, MIS_PINS_TAB, MIS_PIN_HEADERS);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return 0;
  try {
    const have = new Set(misPinRows_(sheet).map(row => misCode_(row[2])));
    const seen = new Set();
    const add = misCentres_().filter(centre => {
      if (have.has(centre.udise) || seen.has(centre.udise)) return false;
      seen.add(centre.udise);
      return true;
    }).map(centre => [centre.district, centre.block, centre.udise, centre.name, centre.ai, misRandomPin_()]
      .map(misSheetSafeText_));
    if (add.length) {
      const range = sheet.getRange(sheet.getLastRow() + 1, 1, add.length, MIS_PIN_HEADERS.length);
      range.setNumberFormat('@');
      range.setValues(add);
    }
    return add.length;
  } finally {
    lock.releaseLock();
  }
}

function misPinRows_(sheet) {
  const last = sheet.getLastRow();
  return last > 1 ? sheet.getRange(2, 1, last - 1, MIS_PIN_HEADERS.length).getDisplayValues() : [];
}

function misPinMap_(store) {
  const map = new Map();
  misPinRows_(ensureMisSheet_(store, MIS_PINS_TAB, MIS_PIN_HEADERS)).forEach(row => {
    const udise = misCode_(row[2]);
    if (/^\d{11}$/.test(udise) && !map.has(udise)) {
      map.set(udise, { district: row[0], block: row[1], udise: udise, name: row[3], ai: row[4], pin: String(row[5]).trim() });
    }
  });
  return map;
}

function misPinList_(store) {
  misEnsurePins_(store);
  return Array.from(misPinMap_(store).values());
}

function misRandomPin_() {
  const hex = Utilities.getUuid().replace(/-/g, '');
  return String(100000 + parseInt(hex.slice(-12), 16) % 900000);
}

// ---------- mapped student list (read-only) ----------

// The mapped list (about 40k students) is read once and kept in the script cache,
// gzipped and split into chunks, so the live name search does not re-read the sheet.
const MIS_STUDENT_FIELDS = ['pen', 'name', 'father', 'mother', 'mobile', 'school', 'district', 'block', 'centre', 'centreName'];

function misListStudents_() {
  const cached = misCachedStudents_();
  if (cached) return cached;
  const students = misReadStudents_();
  misCacheStudents_(students);
  return students;
}

function misCachedStudents_() {
  try {
    const cache = CacheService.getScriptCache();
    const meta = cache.get('mis:students');
    if (!meta) return null;
    const info = JSON.parse(meta);
    const keys = [];
    for (let i = 0; i < info.n; i++) keys.push('mis:students:' + info.v + ':' + i);
    const parts = cache.getAll(keys);
    if (keys.some(key => !parts[key])) return null;
    const packed = keys.map(key => parts[key]).join('');
    const json = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(packed), 'application/x-gzip')).getDataAsString('UTF-8');
    return JSON.parse(json).map(row => {
      const student = {};
      MIS_STUDENT_FIELDS.forEach((field, index) => { student[field] = row[index]; });
      return student;
    });
  } catch (error) {
    console.error(error && error.stack ? error.stack : String(error));
    return null;
  }
}

function misCacheStudents_(students) {
  try {
    const json = JSON.stringify(students.map(student => MIS_STUDENT_FIELDS.map(field => student[field])));
    const packed = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(json, 'application/json')).getBytes());
    const version = Utilities.getUuid().slice(0, 8);
    const parts = {};
    let n = 0;
    for (let i = 0; i < packed.length; i += MIS_CACHE_CHUNK) parts['mis:students:' + version + ':' + (n++)] = packed.slice(i, i + MIS_CACHE_CHUNK);
    const cache = CacheService.getScriptCache();
    cache.putAll(parts, MIS_STUDENT_CACHE_SECONDS);
    cache.put('mis:students', JSON.stringify({ v: version, n: n }), MIS_STUDENT_CACHE_SECONDS);
  } catch (error) {
    console.error(error && error.stack ? error.stack : String(error));
  }
}

function misReadStudents_() {
  const sheet = SpreadsheetApp.openById(MIS_SOURCE_SHEET_ID).getSheetByName(MIS_STUDENTS_TAB);
  if (!sheet) throw new Error('Mapped student sheet is missing.');
  const header = misHeader_(sheet, 'Centre UDISE Code');
  const names = {
    pen: 'Student PEN', district: 'District Name', block: 'Block Name', school: 'Last School Name',
    name: 'Student Name', mobile: 'Mobile No', mother: 'Mother Name', father: 'Father Name',
    centre: 'Centre UDISE Code', centreName: 'Centre Name'
  };
  const idx = {};
  Object.keys(names).forEach(key => {
    idx[key] = header.headers.indexOf(names[key]);
    if (idx[key] < 0) throw new Error('Mapped student column missing: ' + names[key]);
  });
  const width = Math.max.apply(null, Object.keys(idx).map(key => idx[key])) + 1;
  const count = sheet.getLastRow() - header.row;
  if (count <= 0) return [];
  return sheet.getRange(header.row + 1, 1, count, width).getValues().map(row => ({
    pen: misText_(row[idx.pen]),
    name: misText_(row[idx.name]),
    father: misText_(row[idx.father]),
    mother: misText_(row[idx.mother]),
    mobile: misText_(row[idx.mobile]),
    school: misText_(row[idx.school]),
    district: misText_(row[idx.district]),
    block: misText_(row[idx.block]),
    centre: misCode_(row[idx.centre]),
    centreName: misText_(row[idx.centreName])
  })).filter(student => student.pen && student.name);
}

function misPublicStudent_(student, session, addedBy) {
  const own = student.centre === session.udise;
  const added = addedBy.get(student.pen);
  return {
    pen: student.pen, name: student.name, father: student.father, mother: student.mother,
    school: student.school, district: student.district, block: student.block,
    mobile: own ? student.mobile : misMaskMobile_(student.mobile),
    listedUdise: student.centre, listedName: student.centreName, own: own,
    addedByMe: !!added && added.udise === session.udise,
    addedBy: added && added.udise !== session.udise ? added.centreName : ''
  };
}

function misAddedMap_(rows) {
  const map = new Map();
  rows.forEach(row => {
    const pen = String(row[MIS_COL.pen] || '').trim();
    if (pen && !map.has(pen)) map.set(pen, { udise: misCode_(row[MIS_COL.udise]), centreName: row[MIS_COL.centreName] });
  });
  return map;
}

// ---------- centre actions ----------

function misCentreHome_(session) {
  const rows = misEntryRows_(misStore_());
  const added = misAddedMap_(rows);
  const entries = rows.filter(row => misCode_(row[MIS_COL.udise]) === session.udise)
    .map(misEntryObject_)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const all = misListStudents_();
  const list = all.filter(student => student.centre === session.udise)
    .map(student => misPublicStudent_(student, session, added))
    .sort((a, b) => a.name.localeCompare(b.name));
  const districts = Array.from(new Set(all.map(student => student.district).filter(Boolean))).sort();
  return { ok: true, entries: entries, list: list, districts: districts, status: misStatusMap_(misStore_()).get(session.udise) || misBlankStatus_() };
}

function misSearch_(session, body) {
  // Name alone is enough (live search while typing); father's name and district narrow it.
  const nameWords = misWords_(body.name);
  const fatherWords = misWords_(body.father);
  const district = misNorm_(body.district);
  if (!nameWords.length || nameWords.join('').length < 3) {
    return { ok: false, error: 'कृपया छात्र का नाम लिखें (न्यूनतम 3 अक्षर)।' };
  }
  const added = misAddedMap_(misEntryRows_(misStore_()));
  const rank = student => student.centre === session.udise ? 0
    : misNorm_(student.district) === misNorm_(session.district) ? 1 : 2;
  const startsWith = student => misWords_(student.name)[0] && misWords_(student.name)[0].indexOf(nameWords[0]) === 0 ? 0 : 1;
  const matched = misListStudents_().filter(student =>
    misMatches_(student.name, nameWords) && (!fatherWords.length || misMatches_(student.father, fatherWords)));
  // District counts are for the name (and father) match, before the district filter,
  // so the centre only sees districts where such a student exists.
  const districts = {};
  matched.forEach(student => { if (student.district) districts[student.district] = (districts[student.district] || 0) + 1; });
  const hits = matched.filter(student => !district || misNorm_(student.district) === district)
    .sort((a, b) => rank(a) - rank(b) || startsWith(a) - startsWith(b) || a.name.localeCompare(b.name));
  return {
    ok: true,
    total: hits.length,
    districts: districts,
    students: hits.slice(0, MIS_SEARCH_LIMIT).map(student => misPublicStudent_(student, session, added))
  };
}

function misAdd_(session, body) {
  const nios = body.nios === true;
  const enrolment = nios ? misClean_(body.enrolment, 40) : '';
  // Every student a centre adds needs a current mobile and the full Aadhaar (proof for NIOS).
  const mobile = misMobile_(body.mobile);
  if (!mobile) return { ok: false, error: 'कृपया छात्र का 10 अंकों का सही मोबाइल नंबर दर्ज करें।' };
  const aadhaar = misAadhaar_(body.aadhaar);
  if (!aadhaar) return { ok: false, error: 'कृपया छात्र का 12 अंकों का सही आधार नंबर दर्ज करें।' };
  let base;
  if (body.pen) {
    const pen = String(body.pen).trim();
    const student = misListStudents_().find(item => item.pen === pen);
    if (!student) return { ok: false, error: 'यह छात्र सूची में उपलब्ध नहीं है।' };
    base = {
      type: 'List', pen: pen, name: student.name, father: student.father, mobile: mobile,
      listedUdise: student.centre, listedName: student.centreName, mother: student.mother, aadhaar: aadhaar
    };
  } else {
    const name = misClean_(body.name, 120);
    const father = misClean_(body.father, 120);
    if (!misWords_(name).length || !misWords_(father).length) {
      return { ok: false, error: 'कृपया नवीन छात्र का नाम एवं पिता का नाम दर्ज करें।' };
    }
    base = { type: 'New', pen: '', name: name, father: father, mobile: mobile, listedUdise: '', listedName: '',
      mother: misClean_(body.mother, 120), aadhaar: aadhaar };
  }

  const store = misStore_();
  const sheet = ensureMisSheet_(store, MIS_ENTRIES_TAB, MIS_ENTRY_HEADERS);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, error: 'अभी अन्य कार्य प्रगति पर है। कृपया कुछ क्षण बाद पुनः प्रयास करें।' };
  try {
    const rows = misEntryRows_(store);
    if (base.type === 'List') {
      const existing = rows.find(row => String(row[MIS_COL.pen]).trim() === base.pen);
      if (existing) {
        return { ok: false, error: misCode_(existing[MIS_COL.udise]) === session.udise
          ? 'यह छात्र पूर्व से आपकी सूची में दर्ज है।'
          : 'यह छात्र पूर्व से ' + existing[MIS_COL.centreName] + ' की सूची में दर्ज है।' };
      }
    } else {
      const key = misNorm_(base.name) + '|' + misNorm_(base.father);
      const duplicate = rows.some(row => misCode_(row[MIS_COL.udise]) === session.udise &&
        misNorm_(misPlain_(row[MIS_COL.name])) + '|' + misNorm_(misPlain_(row[MIS_COL.father])) === key);
      if (duplicate) return { ok: false, error: 'इसी नाम एवं पिता के नाम वाला छात्र पूर्व से आपकी सूची में दर्ज है।' };
    }
    const sameAadhaar = rows.find(row => String(row[MIS_COL.aadhaar] || '').replace(/\D/g, '') === base.aadhaar);
    if (sameAadhaar) {
      return { ok: false, error: misCode_(sameAadhaar[MIS_COL.udise]) === session.udise
        ? 'इस आधार नंबर वाला छात्र पूर्व से आपकी सूची में दर्ज है।'
        : 'इस आधार नंबर वाला छात्र पूर्व से ' + sameAadhaar[MIS_COL.centreName] + ' की सूची में दर्ज है।' };
    }

    const now = new Date().toISOString();
    const today = misToday_();
    const row = [
      misNewToken_(), session.udise, session.name, session.district, session.block, base.type,
      base.pen, base.name, base.father, base.mobile, base.listedUdise, base.listedName,
      nios ? 'Yes' : 'No', enrolment, today, nios ? today : '', now, base.mother, base.aadhaar
    ].map(misSheetSafeText_);
    const range = sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length);
    range.setNumberFormat('@');
    range.setValues([row]);
    misAuditSafe_(store, session.udise, 'added ' + base.type, row[0]);
    return { ok: true, entry: misEntryObject_(row) };
  } finally {
    lock.releaseLock();
  }
}

function misUpdate_(session, body) {
  const id = String(body.id || '');
  const nios = body.nios === true;
  const enrolment = nios ? misClean_(body.enrolment, 40) : '';
  const store = misStore_();
  const sheet = ensureMisSheet_(store, MIS_ENTRIES_TAB, MIS_ENTRY_HEADERS);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, error: 'अभी अन्य कार्य प्रगति पर है। कृपया कुछ क्षण बाद पुनः प्रयास करें।' };
  try {
    const rows = misEntryRows_(store);
    const index = rows.findIndex(row => row[MIS_COL.id] === id && misCode_(row[MIS_COL.udise]) === session.udise);
    if (index < 0) return { ok: false, error: 'यह प्रविष्टि आपकी सूची में उपलब्ध नहीं है।' };
    const row = rows[index].slice();
    row[MIS_COL.nios] = nios ? 'Yes' : 'No';
    row[MIS_COL.enrolment] = misSheetSafeText_(enrolment);
    row[MIS_COL.niosOn] = nios ? (row[MIS_COL.niosOn] || misToday_()) : '';
    row[MIS_COL.updatedAt] = new Date().toISOString();
    const range = sheet.getRange(index + 2, 1, 1, row.length);
    range.setNumberFormat('@');
    range.setValues([row]);
    misAuditSafe_(store, session.udise, nios ? 'nios yes' : 'nios no', id);
    return { ok: true, entry: misEntryObject_(row) };
  } finally {
    lock.releaseLock();
  }
}

function misRemove_(session, body) {
  const id = String(body.id || '');
  const store = misStore_();
  const sheet = ensureMisSheet_(store, MIS_ENTRIES_TAB, MIS_ENTRY_HEADERS);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, error: 'अभी अन्य कार्य प्रगति पर है। कृपया कुछ क्षण बाद पुनः प्रयास करें।' };
  try {
    const rows = misEntryRows_(store);
    const index = rows.findIndex(row => row[MIS_COL.id] === id && misCode_(row[MIS_COL.udise]) === session.udise);
    if (index < 0) return { ok: false, error: 'यह प्रविष्टि आपकी सूची में उपलब्ध नहीं है।' };
    sheet.deleteRow(index + 2);
    misAuditSafe_(store, session.udise, 'removed', id);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

// ---------- centre status (NIOS login received / training needed) ----------

function misBlankStatus_() {
  return { login: '', training: '', updatedAt: '' };
}

function misStatusMap_(store) {
  const sheet = ensureMisSheet_(store, MIS_STATUS_TAB, MIS_STATUS_HEADERS);
  const last = sheet.getLastRow();
  const map = new Map();
  if (last > 1) {
    sheet.getRange(2, 1, last - 1, MIS_STATUS_HEADERS.length).getDisplayValues().forEach(row => {
      const udise = misCode_(row[0]);
      if (udise) map.set(udise, { login: row[4], training: row[5], updatedAt: row[6] });
    });
  }
  return map;
}

function misSetStatus_(session, body) {
  const yesNo = value => value === 'Yes' || value === 'No' ? value : '';
  const login = yesNo(body.login);
  const training = yesNo(body.training);
  if (!login || !training) return { ok: false, error: 'कृपया दोनों प्रश्नों के लिए हाँ अथवा नहीं का चयन करें।' };
  const store = misStore_();
  const sheet = ensureMisSheet_(store, MIS_STATUS_TAB, MIS_STATUS_HEADERS);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, error: 'अभी अन्य कार्य प्रगति पर है। कृपया कुछ क्षण बाद पुनः प्रयास करें।' };
  try {
    const last = sheet.getLastRow();
    const codes = last > 1 ? sheet.getRange(2, 1, last - 1, 1).getDisplayValues().map(row => misCode_(row[0])) : [];
    const index = codes.indexOf(session.udise);
    const updatedAt = new Date().toISOString();
    const row = [session.udise, session.name, session.district, session.block, login, training, updatedAt];
    const range = sheet.getRange(index < 0 ? last + 1 : index + 2, 1, 1, row.length);
    range.setNumberFormat('@');
    range.setValues([row]);
    misAuditSafe_(store, session.udise, 'status login ' + login + ' training ' + training, '');
    return { ok: true, status: { login: login, training: training, updatedAt: updatedAt } };
  } finally {
    lock.releaseLock();
  }
}

// ---------- admin report ----------

function misReport_() {
  const store = misStore_();
  const pins = misPinList_(store);
  const blank = () => ({ total: 0, list: 0, fresh: 0, nios: 0, pending: 0 });
  const counts = new Map();
  misEntryRows_(store).forEach(row => {
    const udise = misCode_(row[MIS_COL.udise]);
    const count = counts.get(udise) || blank();
    count.total++;
    count[row[MIS_COL.type] === 'List' ? 'list' : 'fresh']++;
    count[row[MIS_COL.nios] === 'Yes' ? 'nios' : 'pending']++;
    counts.set(udise, count);
  });
  const status = misStatusMap_(store);
  const centres = pins.map(centre => {
    const answer = status.get(centre.udise) || misBlankStatus_();
    return Object.assign({
      udise: centre.udise, name: centre.name, district: centre.district, block: centre.block, ai: centre.ai,
      login: answer.login, training: answer.training, statusOn: answer.updatedAt
    }, counts.get(centre.udise) || blank());
  });
  return { ok: true, centres: centres };
}

// Students who came to a centre but whose NIOS admission is still pending, with the
// details NIOS needs to complete the entry (shared with NIOS by the admin).
function misPendingList_() {
  const store = misStore_();
  const pins = misPinMap_(store);
  const listed = new Map(misListStudents_().map(student => [student.pen, student]));
  const students = misEntryRows_(store).filter(row => row[MIS_COL.nios] !== 'Yes').map(row => {
    const entry = misEntryObject_(row);
    const student = entry.pen ? listed.get(String(entry.pen).trim()) || null : null;
    const centre = pins.get(misCode_(entry.udise)) || {};
    return {
      district: entry.district, block: entry.block, centreName: entry.centreName, udise: entry.udise, ai: centre.ai || '',
      type: entry.type, pen: entry.pen, name: entry.name, father: entry.father,
      mother: entry.mother || (student ? student.mother : ''),
      mobile: entry.mobile,
      aadhaar: String(row[MIS_COL.aadhaar] || '').replace(/\D/g, ''), addedOn: entry.addedOn
    };
  }).sort((a, b) => a.district.localeCompare(b.district) || a.centreName.localeCompare(b.centreName) || a.name.localeCompare(b.name));
  return { ok: true, students: students };
}

// The full out-of-school list from the map sheet, as the admin downloads it.
// Rows are returned as plain arrays to keep the response small (about 40k rows).
function misAllStudents_() {
  const sheet = SpreadsheetApp.openById(MIS_SOURCE_SHEET_ID).getSheetByName(MIS_ALL_STUDENTS_TAB);
  if (!sheet) throw new Error('Out of Schools student sheet is missing.');
  const header = misHeader_(sheet, 'Student PEN');
  let width = header.headers.length;
  while (width > 0 && !String(header.headers[width - 1]).trim()) width--;
  const count = sheet.getLastRow() - header.row;
  const rows = count > 0
    ? sheet.getRange(header.row + 1, 1, count, width).getDisplayValues().filter(row => row.some(cell => cell !== ''))
    : [];
  return { ok: true, headers: header.headers.slice(0, width), rows: rows };
}

// District-wise count of the survey's dropout list, cached for 6 hours.
function misDropouts_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('mis:dropouts');
  if (cached) return JSON.parse(cached);
  const sheet = SpreadsheetApp.openById(MIS_COLLECT_SHEET_ID).getSheetByName(MIS_DROPOUT_TAB);
  if (!sheet) throw new Error('Dropout list sheet is missing.');
  const header = misHeader_(sheet, 'District Name');
  const col = header.headers.indexOf('District Name') + 1;
  const count = sheet.getLastRow() - header.row;
  const districts = {};
  let total = 0;
  if (count > 0) {
    sheet.getRange(header.row + 1, col, count, 1).getDisplayValues().forEach(row => {
      const district = misText_(row[0]);
      if (!district) return;
      districts[district] = (districts[district] || 0) + 1;
      total++;
    });
  }
  const result = { ok: true, total: total, districts: districts, generatedAt: new Date().toISOString() };
  cache.put('mis:dropouts', JSON.stringify(result), 21600);
  return result;
}

// ---------- store helpers ----------

function misEntryRows_(store) {
  const sheet = ensureMisSheet_(store, MIS_ENTRIES_TAB, MIS_ENTRY_HEADERS);
  const last = sheet.getLastRow();
  return last > 1 ? sheet.getRange(2, 1, last - 1, MIS_ENTRY_HEADERS.length).getDisplayValues() : [];
}

function misEntryObject_(row) {
  const c = MIS_COL;
  return {
    id: row[c.id], udise: row[c.udise], centreName: row[c.centreName], district: row[c.district],
    block: row[c.block], type: row[c.type], pen: row[c.pen], name: misPlain_(row[c.name]),
    father: misPlain_(row[c.father]), mobile: row[c.mobile], listedUdise: row[c.listedUdise],
    listedName: row[c.listedName], nios: row[c.nios] === 'Yes', enrolment: misPlain_(row[c.enrolment]),
    addedOn: row[c.addedOn], niosOn: row[c.niosOn], updatedAt: row[c.updatedAt],
    mother: misPlain_(row[c.mother]), aadhaar: misMaskAadhaar_(row[c.aadhaar])
  };
}

function misAuditSafe_(store, udise, action, recordId) {
  try {
    ensureMisSheet_(store, MIS_AUDIT_TAB, MIS_AUDIT_HEADERS)
      .appendRow([new Date().toISOString(), udise, action, recordId]);
  } catch (error) {
    console.error(error && error.stack ? error.stack : String(error));
  }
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

function ensureMisSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else {
    const existing = sheet.getRange(1, 1, 1, headers.length).getDisplayValues()[0];
    const first = headers.findIndex((header, index) => existing[index] !== header);
    if (first >= 0) {
      // New columns are only ever added at the end; fill in their headers once.
      if (existing.slice(first).some(value => value !== '')) throw new Error('Unexpected columns in the ' + name + ' sheet.');
      sheet.getRange(1, first + 1, 1, headers.length - first).setValues([headers.slice(first)]).setFontWeight('bold');
    }
  }
  return sheet;
}

function misStore_() {
  const id = PropertiesService.getScriptProperties().getProperty(MIS_STORE_PROPERTY);
  if (!id) throw new Error('Run setupMisStore() before using the MIS.');
  return SpreadsheetApp.openById(id);
}

// ---------- small helpers ----------

function misCode_(value) {
  const code = String(value === null || value === undefined ? '' : value).trim().replace(/\.0$/, '');
  return /^\d{10}$/.test(code) ? '0' + code : code;
}

function misText_(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

function misClean_(value, maxLength) {
  return misText_(value).replace(/\s+/g, ' ').slice(0, maxLength);
}

// Removes the apostrophe that misSheetSafeText_ adds in front of formula-like text.
function misPlain_(value) {
  const text = String(value || '');
  return /^'[\s]*[=+\-@]/.test(text) ? text.slice(1) : text;
}

function misNorm_(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9\u0900-\u097F]/g, '');
}

function misWords_(value) {
  return String(value || '').toUpperCase().split(/[^A-Z0-9\u0900-\u097F]+/)
    .filter(word => word.length >= 2);
}

// Every typed word must be the start of a word in the name ("RAM" matches RAM, RAMESH,
// RAM KUMAR; not SHRAMA or PRAMOD). A typed word may also run across a space
// ("RAMKUMAR" matches RAM KUMAR).
function misMatches_(target, words) {
  const parts = misWords_(target);
  const joined = parts.map((part, index) => parts.slice(index).join(''));
  return words.every(word => joined.some(tail => tail.indexOf(word) === 0));
}

function misSheetSafeText_(value) {
  const text = String(value === null || value === undefined ? '' : value);
  return /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
}

// A real Indian mobile: 10 digits starting 6-9, not a placeholder such as 9999999999.
function misMobile_(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.slice(0, 2) === '91') digits = digits.slice(2);
  if (digits.length === 11 && digits.charAt(0) === '0') digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits) || /^(\d)\1{9}$/.test(digits)) return '';
  return digits;
}

// 12 digits, not starting with 0 or 1, valid Verhoeff check digit.
function misAadhaar_(value) {
  const digits = String(value || '').replace(/[\s-]/g, '');
  if (!/^[2-9]\d{11}$/.test(digits) || /^(\d)\1+$/.test(digits)) return '';
  const d = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
    [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
  const p = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],
    [4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
  let c = 0;
  digits.split('').reverse().forEach((ch, i) => { c = d[c][p[i % 8][Number(ch)]]; });
  return c === 0 ? digits : '';
}

function misMaskAadhaar_(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 12 ? 'XXXX XXXX ' + digits.slice(-4) : '';
}

function misMaskMobile_(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 4 ? 'XXXXXX' + digits.slice(-4) : '';
}

function misToday_() {
  return Utilities.formatDate(new Date(), MIS_TZ, 'yyyy-MM-dd');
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

function misNewToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
}

function misJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
