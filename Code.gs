/**
 * SQL Practice Hub - narrow Google Sheets web-app backend.
 *
 * SECURITY MODEL
 * - Deploy as: Execute as ME; access: Anyone (anonymous access is required
 *   for students who do not sign in to Google).
 * - The public web app has only two routes: list published questions and submit.
 * - It never accepts a spreadsheet ID, sheet name, formula, or arbitrary method
 *   from the caller. The target spreadsheet ID is stored in Script Properties
 *   by the owner-run setup function.
 * - This project uses SpreadsheetApp only. It does not use DriveApp, GmailApp,
 *   CalendarApp, UrlFetchApp, or any external Google account service.
 * - The spreadsheet must remain private. The endpoint is public, so basic
 *   validation and throttling reduce abuse but do not provide user authentication.
 */

const HUB = Object.freeze({
  SPREADSHEET_PROPERTY: 'SQL_HUB_SPREADSHEET_ID',
  QUESTIONS_SHEET: 'Questions',
  SECTIONS_SHEET: 'Sections',
  SUBMISSIONS_SHEET: 'Submissions',
  REGISTRATIONS_SHEET: 'Registrations',
  MAX_NAME: 100,
  MAX_EMAIL: 200,
  MAX_QUERY: 12000,
  MIN_SUBMISSION_INTERVAL_SECONDS: 8,
  MAX_SUBMISSIONS_PER_EMAIL_PER_HOUR: 12
});

const QUESTION_HEADERS = Object.freeze([
  'question_id', 'title', 'description', 'difficulty', 'table_name',
  'setup_sql', 'simplified_explanation', 'solution_sql',
  'solution_explanation', 'active', 'sort_order', 'section_id'
]);
const LEGACY_QUESTION_HEADERS = Object.freeze([
  'question_id', 'title', 'description', 'difficulty', 'table_name',
  'setup_sql', 'simplified_explanation', 'solution_sql',
  'solution_explanation', 'active', 'sort_order'
]);
const SECTION_HEADERS = Object.freeze(['section_id', 'section_name', 'active', 'sort_order']);

const SUBMISSION_HEADERS = Object.freeze([
  'timestamp', 'submission_id', 'student_name', 'student_email',
  'question_id', 'submitted_query', 'submission_status', 'execution_status'
]);

const REGISTRATION_HEADERS = Object.freeze([
  'registered_at', 'student_name', 'student_email', 'first_practice_at',
  'last_activity_at', 'practice_events', 'question_submissions', 'engagement_status'
]);

/** Run this once from the spreadsheet-bound Apps Script editor as the owner. */
function setupSqlPracticeHub() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Open Apps Script from the target Google Sheet using Extensions → Apps Script.');

  const props = PropertiesService.getScriptProperties();
  const previousId = props.getProperty(HUB.SPREADSHEET_PROPERTY);
  if (previousId && previousId !== ss.getId()) {
    throw new Error('This script is already configured for another spreadsheet. Do not overwrite it accidentally.');
  }

  const questions = ensureQuestionsAndSectionsSchema_(ss);
  const submissions = getOrCreateSheet_(ss, HUB.SUBMISSIONS_SHEET, SUBMISSION_HEADERS);
  if (questions.getLastRow() < 2) insertSampleQuestion_(questions);

  questions.setFrozenRows(1);
  submissions.setFrozenRows(1);
  questions.autoResizeColumns(1, QUESTION_HEADERS.length);
  ss.getSheetByName(HUB.SECTIONS_SHEET).autoResizeColumns(1, SECTION_HEADERS.length);
  submissions.autoResizeColumns(1, SUBMISSION_HEADERS.length);
  props.setProperty(HUB.SPREADSHEET_PROPERTY, ss.getId());

  // Deliberately do not log student data, the spreadsheet ID, or its URL.
  console.log('SQL Practice Hub setup completed. The spreadsheet ID is stored in Script Properties.');
  return 'Setup completed. Keep this spreadsheet private.';
}

/**
 * Safe append-only migration: adds section_id after the original 11 question fields,
 * assigns existing questions to General, and creates the Sections tab if needed.
 */
function ensureQuestionsAndSectionsSchema_(ss) {
  let questions = ss.getSheetByName(HUB.QUESTIONS_SHEET);
  if (!questions) questions = ss.insertSheet(HUB.QUESTIONS_SHEET);
  if (questions.getLastRow() === 0) {
    questions.appendRow(QUESTION_HEADERS);
  } else {
    const oldHeaders = questions.getRange(1, 1, 1, LEGACY_QUESTION_HEADERS.length)
      .getDisplayValues()[0].map(v => String(v || '').trim());
    if (LEGACY_QUESTION_HEADERS.some((h, i) => oldHeaders[i] !== h)) {
      throw new Error('The Questions tab header row does not match the expected format.');
    }
    const sectionHeader = String(questions.getRange(1, QUESTION_HEADERS.length).getDisplayValue() || '').trim();
    if (!sectionHeader) questions.getRange(1, QUESTION_HEADERS.length).setValue('section_id');
    else if (sectionHeader !== 'section_id') throw new Error('The 12th Questions column must be named section_id.');
    if (questions.getLastRow() > 1) {
      const range = questions.getRange(2, QUESTION_HEADERS.length, questions.getLastRow() - 1, 1);
      const values = range.getValues();
      let changed = false;
      values.forEach(row => { if (!String(row[0] || '').trim()) { row[0] = 'general'; changed = true; } });
      if (changed) range.setValues(values);
    }
  }

  let sections = ss.getSheetByName(HUB.SECTIONS_SHEET);
  if (!sections) sections = ss.insertSheet(HUB.SECTIONS_SHEET);
  if (sections.getLastRow() === 0) sections.appendRow(SECTION_HEADERS);
  const actual = sections.getRange(1, 1, 1, SECTION_HEADERS.length)
    .getDisplayValues()[0].map(v => String(v || '').trim());
  if (SECTION_HEADERS.some((h, i) => actual[i] !== h)) {
    throw new Error('The Sections tab header row does not match the expected format.');
  }
  if (sections.getLastRow() < 2) sections.appendRow(['general', 'General', true, 1]);
  sections.setFrozenRows(1);
  return questions;
}

function readPublicSections_(ss) {
  const sheet = ss.getSheetByName(HUB.SECTIONS_SHEET);
  // Fail closed if section configuration is missing. Never expose questions by default. 
  if (!sheet) return {};
  if (sheet.getLastRow() < 2) return {};
  const headers = sheet.getRange(1, 1, 1, SECTION_HEADERS.length).getDisplayValues()[0].map(v => String(v || '').trim());
  if (SECTION_HEADERS.some((h, i) => headers[i] !== h)) throw new Error('The Sections tab header row does not match the expected format.');
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, SECTION_HEADERS.length).getValues();
  const map = {};
  values.forEach(row => {
    const id = cleanText_(row[0], 80).toLowerCase();
    if (!id) return;
    map[id] = {
      section_id: id,
      section_name: cleanText_(row[1] || id, 100),
      active: isActive_(row[2]),
      sort_order: Number(row[3] || 0)
    };
  });
  return map;
}

function isSectionActive_(ss, sectionId) {
  const sections = readPublicSections_(ss);
  return !!(sections[sectionId] && sections[sectionId].active);
}

/**
 * Run this once from the Student API Apps Script editor.
 * Creates only the Registrations tab; it does not alter Questions or Submissions.
 */
function setupRegistrationsSheet() {
  const ss = getSpreadsheet_();
  const sheet = getOrCreateSheet_(ss, HUB.REGISTRATIONS_SHEET, REGISTRATION_HEADERS);
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, REGISTRATION_HEADERS.length);
  console.log('Registrations tab is ready.');
  return 'Registrations tab is ready. Existing question data was not changed.';
}

/**
 * Run this owner-only diagnostic from the Student API editor.
 * It checks the required tabs and header rows without changing any student data.
 */
function testStudentApiSetup() {
  const ss = getSpreadsheet_();
  const expected = [
    [HUB.QUESTIONS_SHEET, QUESTION_HEADERS],
    [HUB.SECTIONS_SHEET, SECTION_HEADERS],
    [HUB.SUBMISSIONS_SHEET, SUBMISSION_HEADERS],
    [HUB.REGISTRATIONS_SHEET, REGISTRATION_HEADERS]
  ];
  const results = expected.map(([name, headers]) => {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return { sheet: name, status: 'MISSING' };
    if (sheet.getLastRow() < 1) return { sheet: name, status: 'EMPTY' };
    const actual = sheet.getRange(1, 1, 1, headers.length).getDisplayValues()[0]
      .map(value => String(value || '').trim());
    const matches = headers.every((header, index) => actual[index] === header);
    return { sheet: name, status: matches ? 'OK' : 'HEADER_MISMATCH' };
  });
  const failed = results.filter(result => result.status !== 'OK');
  const report = {
    status: failed.length ? 'CHECK_REQUIRED' : 'READY',
    sheets: results
  };
  console.log(JSON.stringify(report));
  if (failed.length) {
    throw new Error('Student API setup check failed: ' + failed.map(item => item.sheet + ' (' + item.status + ')').join(', '));
  }
  return 'Student API setup is ready. Required tabs and headers are correct.';
}

function getSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty(HUB.SPREADSHEET_PROPERTY);
  if (!id) throw new Error('The backend has not been configured by its owner.');
  // The ID comes only from owner-controlled Script Properties, never from a request.
  return SpreadsheetApp.openById(id);
}

function getOrCreateSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
  } else {
    const existing = sheet.getRange(1, 1, 1, headers.length).getDisplayValues()[0];
    if (headers.some((h, i) => String(existing[i] || '').trim() !== h)) {
      throw new Error('The header row in the ' + name + ' tab is incorrect. Restore the documented headers before setup.');
    }
  }
  return sheet;
}

function insertSampleQuestion_(sheet) {
  sheet.appendRow([
    'Q001',
    'Find employees earning more than their department average salary.',
    'You are given an EMPLOYEES table containing employee details, their department and salary. Return employees whose salary is greater than the average salary of their own department.',
    'Intermediate',
    'EMPLOYEES',
    "CREATE TABLE employees (employee_id INTEGER PRIMARY KEY, name TEXT NOT NULL, dept_id INTEGER, salary REAL);\nINSERT INTO employees VALUES (101, 'John', 10, 50000);\nINSERT INTO employees VALUES (102, 'Sarah', 10, 70000);\nINSERT INTO employees VALUES (103, 'Mike', 20, 60000);\nINSERT INTO employees VALUES (104, 'David', 20, 40000);\nINSERT INTO employees VALUES (105, 'Priya', 10, 80000);",
    'Imagine a company with employees in different departments. Each department has its own average salary.\n\nYour task is to:\n1. Calculate the average salary for each department.\n2. Compare each employee’s salary with the average for their department.\n3. Return only employees whose salary is higher than that average.\n\nYou still need to decide how to write the SQL query.',
    'SELECT e.employee_id,\n       e.name,\n       e.dept_id,\n       e.salary\nFROM employees e\nWHERE e.salary > (\n    SELECT AVG(e2.salary)\n    FROM employees e2\n    WHERE e2.dept_id = e.dept_id\n);',
    'The inner query calculates the average salary for the department of the current employee. The outer query compares each employee’s salary with that department average. Only employees whose salary is greater than the average are returned.\n\nThis is an example of a correlated subquery.',
    true,
    1,
    'general'
  ]);
}

/** Public read endpoint. It deliberately omits solution_sql and solution_explanation. */
function doGet(e) {
  try {
    const action = String((e && e.parameter && e.parameter.action) || 'questions');
    if (action !== 'questions') return json_({ success: false, error: 'Unsupported request.' });

    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(HUB.QUESTIONS_SHEET);
    const sectionMap = readPublicSections_(ss);
    if (!sheet || sheet.getLastRow() < 2) {
      return json_({ success: true, sections: [], questions: [] });
    }

    const rows = sheet.getDataRange().getValues();
    const headers = rows.shift().map(v => String(v).trim());
    const activeQuestions = rows.map(row => rowObject_(headers, row))
      .filter(q => isActive_(q.active))
      .map(q => {
        const sectionId = cleanText_(q.section_id || 'general', 80).toLowerCase();
        return { raw: q, sectionId: sectionId, section: sectionMap[sectionId] || null };
      })
      .filter(item => item.section && item.section.active)
      .sort((a, b) => {
        const sectionOrder = Number(a.section.sort_order || 0) - Number(b.section.sort_order || 0);
        return sectionOrder || (Number(a.raw.sort_order || 0) - Number(b.raw.sort_order || 0));
      });

    const counts = {};
    activeQuestions.forEach(item => { counts[item.sectionId] = (counts[item.sectionId] || 0) + 1; });
    const sections = Object.keys(counts).map(id => ({
      section_id: id,
      section_name: sectionMap[id].section_name,
      active: true,
      sort_order: Number(sectionMap[id].sort_order || 0),
      question_count: counts[id]
    })).sort((a, b) => a.sort_order - b.sort_order || a.section_name.localeCompare(b.section_name));

    const questions = activeQuestions.map(item => {
      const q = item.raw;
      return {
        question_id: cleanText_(q.question_id, 80),
        title: cleanText_(q.title, 300),
        description: cleanMultilineText_(q.description, 3000),
        difficulty: cleanText_(q.difficulty || 'Practice', 40),
        table_name: cleanText_(q.table_name, 100),
        setup_sql: String(q.setup_sql || '').slice(0, 20000),
        simplified_explanation: cleanMultilineText_(q.simplified_explanation, 3000),
        section_id: item.sectionId,
        section_name: item.section.section_name,
        active: true,
        sort_order: Number(q.sort_order || 0)
      };
    });
    return json_({ success: true, sections: sections, questions: questions });
  } catch (err) {
    console.error('Question request failed: ' + safeError_(err));
    return json_({ success: false, error: 'Questions are temporarily unavailable. Please try again later.' });
  }
}

/** Public submission endpoint. Only the documented fixed fields are persisted. */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents || e.postData.contents.length > 18000) {
      throw new Error('Invalid request size.');
    }
    const payload = JSON.parse(e.postData.contents);
    if (!payload || typeof payload !== 'object') throw new Error('Invalid request.');

    const action = String(payload.action || '');
    if (action === 'register') {
      const registration = handleRegistrationEvent_(payload, 'register');
      return json_({ success: true, registration_status: registration.engagement_status });
    }
    if (action === 'activity') {
      const registration = handleRegistrationEvent_(payload, 'practice');
      return json_({ success: true, registration_status: registration.engagement_status });
    }
    if (action !== 'submit') throw new Error('Unsupported request.');

    const name = cleanText_(payload.student_name, HUB.MAX_NAME);
    const email = cleanText_(payload.student_email, HUB.MAX_EMAIL).toLowerCase();
    const questionId = cleanText_(payload.question_id, 80);
    const query = String(payload.submitted_query || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, HUB.MAX_QUERY);
    const status = payload.submission_status === 'DONT_KNOW' ? 'DONT_KNOW' : 'SUBMITTED';
    const executionStatus = ['SUCCESS', 'ERROR', 'NOT_RUN'].includes(String(payload.execution_status || '').toUpperCase())
      ? String(payload.execution_status).toUpperCase() : 'NOT_RUN';

    if (name.length < 2) throw new Error('Please provide a valid name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Please provide a valid email address.');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(questionId)) throw new Error('Invalid question.');
    if (status === 'SUBMITTED' && !query.trim()) throw new Error('Write a query or choose “I don’t know”.');
    if (status === 'DONT_KNOW' && query.trim()) throw new Error('Invalid “I don’t know” response.');

    const ss = getSpreadsheet_();
    const qSheet = ss.getSheetByName(HUB.QUESTIONS_SHEET);
    const sSheet = ss.getSheetByName(HUB.SUBMISSIONS_SHEET);
    const rSheet = ss.getSheetByName(HUB.REGISTRATIONS_SHEET);
    if (!qSheet || !sSheet || !rSheet) throw new Error('Backend setup is incomplete. Run setupRegistrationsSheet() from the Student API project.');
    const question = findQuestion_(qSheet, questionId);
    if (!question || !isActive_(question.active)) throw new Error('This question is no longer available.');
    const sectionId = cleanText_(question.section_id || 'general', 80).toLowerCase();
    if (!isSectionActive_(ss, sectionId)) throw new Error('This practice section is no longer available.');

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    let submissionId;
    try {
      // Check and update throttles under the same lock to reduce concurrent bypasses.
      enforceRateLimit_(email, questionId);
      submissionId = Utilities.getUuid();
      // Keep a single registration row per email and update its engagement status.
      upsertRegistration_(rSheet, name, email, 'submit');
      // Formula-injection guard: force all student-controlled values to plain text.
      sSheet.appendRow([
        new Date(), submissionId, safeSheetText_(name), safeSheetText_(email),
        safeSheetText_(questionId), safeSheetText_(query), safeSheetText_(status),
        safeSheetText_(executionStatus)
      ]);
    } finally {
      lock.releaseLock();
    }

    // Only after the row is written do we reveal the solution to the caller.
    return json_({
      success: true,
      submission_id: submissionId,
      solution_sql: String(question.solution_sql || '').slice(0, 12000),
      solution_explanation: cleanMultilineText_(question.solution_explanation, 3000)
    });
  } catch (err) {
    const message = safeError_(err);
    console.warn('Submission rejected: ' + message);
    return json_({ success: false, error: publicError_(message) });
  }
}

function handleRegistrationEvent_(payload, eventType) {
  const name = cleanText_(payload.student_name, HUB.MAX_NAME);
  const email = cleanText_(payload.student_email, HUB.MAX_EMAIL).toLowerCase();
  if (name.length < 2) throw new Error('Please provide a valid name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Please provide a valid email address.');

  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(HUB.REGISTRATIONS_SHEET);
  if (!sheet) throw new Error('Registration tracking is not initialized. Run setupRegistrationsSheet() in the Student API project.');

  if (eventType === 'practice') {
    const questionId = cleanText_(payload.question_id, 80);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(questionId)) throw new Error('Invalid question.');
    const questionSheet = ss.getSheetByName(HUB.QUESTIONS_SHEET);
    const question = questionSheet ? findQuestion_(questionSheet, questionId) : null;
    if (!question || !isActive_(question.active)) throw new Error('This question is no longer available.');
    const sectionId = cleanText_(question.section_id || 'general', 80).toLowerCase();
    if (!isSectionActive_(ss, sectionId)) throw new Error('This practice section is no longer available.');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return upsertRegistration_(sheet, name, email, eventType);
  } finally {
    lock.releaseLock();
  }
}

/**
 * One Registrations row per email. The status helps identify people who only
 * registered and never ran a question, as well as those who practised or submitted.
 */
function upsertRegistration_(sheet, name, email, eventType) {
  const now = new Date();
  const lastRow = sheet.getLastRow();
  let targetRow = 0;
  let existing = null;
  if (lastRow >= 2) {
    const emails = sheet.getRange(2, 3, lastRow - 1, 1).getDisplayValues();
    for (let i = 0; i < emails.length; i++) {
      if (String(emails[i][0] || '').trim().toLowerCase() === email) {
        targetRow = i + 2;
        existing = sheet.getRange(targetRow, 1, 1, REGISTRATION_HEADERS.length).getValues()[0];
        break;
      }
    }
  }

  if (!existing) {
    existing = [now, safeSheetText_(name), safeSheetText_(email), '', '', 0, 0, 'REGISTERED_ONLY'];
    targetRow = sheet.getLastRow() + 1;
  } else {
    existing[1] = safeSheetText_(name);
    existing[2] = safeSheetText_(email);
  }

  if (eventType === 'practice' || eventType === 'submit') {
    if (!existing[3]) existing[3] = now;
    existing[4] = now;
  }
  if (eventType === 'practice') {
    existing[5] = Number(existing[5] || 0) + 1;
    if (Number(existing[6] || 0) === 0) existing[7] = 'PRACTISING';
  } else if (eventType === 'submit') {
    existing[6] = Number(existing[6] || 0) + 1;
    existing[7] = 'SUBMITTED';
  }

  sheet.getRange(targetRow, 1, 1, REGISTRATION_HEADERS.length).setValues([existing]);
  return {
    engagement_status: String(existing[7] || 'REGISTERED_ONLY'),
    practice_events: Number(existing[5] || 0),
    question_submissions: Number(existing[6] || 0)
  };
}

function enforceRateLimit_(email, questionId) {
  const cache = CacheService.getScriptCache();
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email + '|' + questionId)
    .map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join('');
  const lastKey = 'last_' + digest;
  const hourKey = 'hour_' + digest + '_' + Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
  if (cache.get(lastKey)) throw new Error('Please wait a few seconds before submitting this question again.');
  const count = Number(cache.get(hourKey) || 0);
  if (count >= HUB.MAX_SUBMISSIONS_PER_EMAIL_PER_HOUR) throw new Error('Submission limit reached for this email and question. Try again later.');
  cache.put(lastKey, '1', HUB.MIN_SUBMISSION_INTERVAL_SECONDS);
  cache.put(hourKey, String(count + 1), 3600);
}

function findQuestion_(sheet, questionId) {
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return null;
  const headers = data.shift().map(v => String(v).trim());
  for (let i = 0; i < data.length; i++) {
    const obj = rowObject_(headers, data[i]);
    if (String(obj.question_id) === questionId) return obj;
  }
  return null;
}

function rowObject_(headers, row) {
  const result = {};
  headers.forEach((h, i) => { result[h] = row[i]; });
  return result;
}
function isActive_(v) { return v === true || String(v).toLowerCase() === 'true' || String(v) === '1' || String(v).toLowerCase() === 'yes'; }
function cleanMultilineText_(v, max) { return String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').trim().slice(0, max); }
function cleanText_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max); }
function safeSheetText_(v) {
  const text = String(v == null ? '' : v);
  return /^\s*[=+@-]/.test(text) ? "'" + text : text;
}
function safeError_(err) { return String(err && err.message ? err.message : err).slice(0, 300); }
function publicError_(message) {
  const lower = String(message || '').toLowerCase();
  if (/wait a few|limit reached|valid name|valid email|write a query|no longer available|invalid|choose|practice section is no longer available/.test(lower)) return message;
  if (/registration tracking is not initialized|run setupregistrationssheet|backend setup is incomplete/.test(lower)) {
    return 'Student records are not fully configured yet. Please contact your instructor.';
  }
  if (/lock timeout|timed out|too many times|quota/.test(lower)) {
    return 'The practice service is temporarily busy. Please try again shortly.';
  }
  return 'Your answer could not be saved. Please try again, and contact your instructor if the problem continues.';
}
function json_(data) { return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON); }
