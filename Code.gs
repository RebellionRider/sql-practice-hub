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
  SUBMISSIONS_SHEET: 'Submissions',
  MAX_NAME: 100,
  MAX_EMAIL: 200,
  MAX_QUERY: 12000,
  MIN_SUBMISSION_INTERVAL_SECONDS: 8,
  MAX_SUBMISSIONS_PER_EMAIL_PER_HOUR: 12
});

const QUESTION_HEADERS = Object.freeze([
  'question_id', 'title', 'description', 'difficulty', 'table_name',
  'setup_sql', 'simplified_explanation', 'solution_sql',
  'solution_explanation', 'active', 'sort_order'
]);

const SUBMISSION_HEADERS = Object.freeze([
  'timestamp', 'submission_id', 'student_name', 'student_email',
  'question_id', 'submitted_query', 'submission_status', 'execution_status'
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

  const questions = getOrCreateSheet_(ss, HUB.QUESTIONS_SHEET, QUESTION_HEADERS);
  const submissions = getOrCreateSheet_(ss, HUB.SUBMISSIONS_SHEET, SUBMISSION_HEADERS);
  if (questions.getLastRow() < 2) insertSampleQuestion_(questions);

  questions.setFrozenRows(1);
  submissions.setFrozenRows(1);
  questions.autoResizeColumns(1, QUESTION_HEADERS.length);
  submissions.autoResizeColumns(1, SUBMISSION_HEADERS.length);
  props.setProperty(HUB.SPREADSHEET_PROPERTY, ss.getId());

  // Deliberately do not log student data, the spreadsheet ID, or its URL.
  console.log('SQL Practice Hub setup completed. The spreadsheet ID is stored in Script Properties.');
  return 'Setup completed. Keep this spreadsheet private.';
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
    1
  ]);
}

/** Public read endpoint. It deliberately omits solution_sql and solution_explanation. */
function doGet(e) {
  try {
    const action = String((e && e.parameter && e.parameter.action) || 'questions');
    if (action !== 'questions') return json_({ success: false, error: 'Unsupported request.' });

    const sheet = getSpreadsheet_().getSheetByName(HUB.QUESTIONS_SHEET);
    if (!sheet || sheet.getLastRow() < 2) return json_({ success: true, questions: [] });

    const rows = sheet.getDataRange().getValues();
    const headers = rows.shift().map(v => String(v).trim());
    const questions = rows.map(row => rowObject_(headers, row))
      .filter(q => isActive_(q.active))
      .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0))
      .map(q => ({
        question_id: cleanText_(q.question_id, 80),
        title: cleanText_(q.title, 300),
        description: cleanMultilineText_(q.description, 3000),
        difficulty: cleanText_(q.difficulty || 'Practice', 40),
        table_name: cleanText_(q.table_name, 100),
        setup_sql: String(q.setup_sql || '').slice(0, 20000),
        simplified_explanation: cleanMultilineText_(q.simplified_explanation, 3000),
        active: true,
        sort_order: Number(q.sort_order || 0)
      }));
    return json_({ success: true, questions: questions });
  } catch (err) {
    // Do not return stack traces, spreadsheet identifiers, or internal details.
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
    if (!payload || payload.action !== 'submit') throw new Error('Unsupported request.');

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
    if (!qSheet || !sSheet) throw new Error('Backend setup is incomplete.');
    const question = findQuestion_(qSheet, questionId);
    if (!question || !isActive_(question.active)) throw new Error('This question is no longer available.');

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    let submissionId;
    try {
      // Check and update throttles under the same lock to reduce concurrent bypasses.
      enforceRateLimit_(email, questionId);
      submissionId = Utilities.getUuid();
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
  if (/wait a few|limit reached|valid name|valid email|write a query|no longer available|invalid|choose/.test(message.toLowerCase())) return message;
  return 'Your submission could not be processed. Please try again later.';
}
function json_(data) { return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON); }
