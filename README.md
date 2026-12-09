# SQL Practice Hub

A static SQL learning application hosted on GitHub Pages. Students register with their name and email, solve one question at a time, run SQLite queries in their own browser, submit an answer or choose **I don't know**, and then see the official solution.

## Security design

The Google Sheets integration is a public submission API because students do not sign in to Google. A public endpoint is not a private secret and cannot guarantee that all callers are genuine students. This project narrows the endpoint's capabilities, but it is not a high-stakes examination or identity-verification system.

### What the backend can do

- Return active question text, table setup SQL and prewritten simplifications.
- Append validated student name, email, question ID, submitted SQL and status to one owner-configured spreadsheet.
- Return the official solution after a submission has been accepted and written.

### What the backend does not do

- It does not use `DriveApp`, `GmailApp`, `CalendarApp`, `UrlFetchApp`, OAuth user-profile APIs, or external account services.
- It does not accept a spreadsheet ID, sheet name, file URL, formula, or method name from the browser.
- It does not expose the solution in the normal questions response.
- It does not execute learner SQL on Google's servers. SQLite runs in the learner's browser.
- It does not store query result tables, execution output, access tokens, passwords, or Google credentials.

The Apps Script manifest (`appsscript.json`) explicitly requests the Google Sheets scope only. The spreadsheet ID is placed in **Script Properties** by the owner-run setup function and is not placed in `config.js` or the website. The script itself only opens that configured spreadsheet.

**Important distinction for GitHub:** the `APPS_SCRIPT_URL` value in `config.js` is intentionally public. It is the address of the student-facing API, not the spreadsheet ID, a password, or an OAuth token. The browser must know this URL to request questions and send submissions, so anyone can view it in the public repository and browser developer tools. That is expected and must not be treated as a secret.

The URL identifies a public endpoint, so anyone can attempt to call its documented public operations. The current student API is deliberately limited to returning active question content and accepting a submission. It does not provide an operation to list student submissions, read arbitrary spreadsheet cells, or edit questions. It still permits anonymous callers to submit data using names and email addresses they supply, so these values are not verified identities and abuse protection is limited. Keep the spreadsheet itself Restricted.

The private admin dashboard is a separate Apps Script project. Google Script Properties are scoped to each individual script and are not shared between different scripts, so the spreadsheet ID must be entered separately into the admin project's Script Properties as well. Do not place it in GitHub or either public website. The Sheets OAuth scope is broader than a single spreadsheet, so the safest operating practice is to use a dedicated spreadsheet (and, for stronger account isolation, a dedicated Google account containing no other private files).

### Public endpoint limitations

The web app is deployed as **Execute as: Me** and **Who has access: Anyone** so learners can submit without signing in. Anyone who discovers the endpoint can attempt to send requests. The backend validates values, limits input size, throttles repeat submissions by email and question, uses a script lock for writes, and forces student-controlled strings to plain text to reduce spreadsheet formula injection. These are abuse-reduction controls, not authentication. Email addresses are not verified, and rate limits can be bypassed by changing the submitted email or using many clients. For a larger public launch, add a CAPTCHA such as Cloudflare Turnstile (secret kept in Apps Script Script Properties) or require authenticated learners.

The question content and sample dataset are public by design. The solution is not sent by the normal question-list endpoint; however, because the site is public and does not verify student identity, a technically capable visitor can call the public submission endpoint directly to request a solution. Do not use this design for confidential questions or graded examinations.

## 1. Create a dedicated Google Sheet

1. Create a new Google Spreadsheet used only for SQL Practice Hub. Keep its sharing setting **Restricted**. Do not publish it or share it with students.
2. From that spreadsheet, open **Extensions → Apps Script**. This creates a spreadsheet-bound script project.
3. In Apps Script, paste the contents of `Code.gs` into `Code.gs`.
4. In Apps Script, enable display of the manifest file: **Project Settings → Show `appsscript.json` manifest file in editor**.
5. Replace the manifest contents with the supplied `appsscript.json`. It requests only `https://www.googleapis.com/auth/spreadsheets`; it does not request Drive, Gmail or Calendar scopes.
6. Save the project. From the function list, run `setupSqlPracticeHub()` once. Review the authorization prompt carefully. It should request spreadsheet access, not access to Gmail or all files in Drive.
7. Return to the spreadsheet. The function creates `Questions` and `Submissions` tabs, adds headers, and inserts one sample question if the Questions tab is empty.

`setupSqlPracticeHub()` stores the target spreadsheet ID in the script's private Script Properties. The ID is not copied into the public website. Do not manually put the spreadsheet ID or any access token into `config.js` or any GitHub file.

## 2. Configure the Questions tab

Keep the first row headers unchanged. Add one row per question:

| Column | What to enter |
|---|---|
| `question_id` | Unique ID, e.g. Q002. Use letters, numbers, underscore or hyphen. |
| `title` | The question shown to students. |
| `description` | Full problem statement. Supports Markdown paragraphs, headings, bold/italic text, lists, inline code and fenced code blocks. |
| `difficulty` | Beginner, Intermediate or Advanced. |
| `table_name` | Main table label shown in the UI. |
| `setup_sql` | SQLite `CREATE TABLE` and `INSERT` statements for questions with sample data. Leave blank for `CREATE TABLE` practice so students start with an empty database. |
| `simplified_explanation` | Your prewritten, plain-language explanation. |
| `solution_sql` | Official SQLite solution. |
| `solution_explanation` | Explanation shown with the solution. |
| `active` | TRUE to publish, FALSE to hide. |
| `sort_order` | Numeric order within the chapter, e.g. 1, 2, 3. |
| `section_id` | Chapter ID, such as `day-1` through `day-17`. The private Admin Dashboard provides a Sections / chapters tab to manage chapters and their visibility. |

Only publish SQL and question data you are comfortable making public. Do not put passwords, personal records or other sensitive data in the practice dataset.

## 3. Deploy the Apps Script web app

1. Click **Deploy → New deployment**.
2. Select **Web app**.
3. Set **Execute as** to **Me** (the owner).
4. Set **Who has access** to **Anyone** (anonymous users must be able to submit).
5. Deploy, authorize if prompted, and copy the URL ending in `/exec`.
6. Keep the spreadsheet itself restricted. Do not change its sharing setting to Anyone.

If you change `Code.gs` or `appsscript.json`, save and redeploy a **new version** using **Deploy → Manage deployments → Edit → New version → Deploy**.

## 4. Connect the website

Edit `config.js` and paste the Apps Script Web App URL:

```js
window.SQL_HUB_CONFIG = {
  APPS_SCRIPT_URL: "https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec"
};
```

This URL is a public endpoint identifier, not a password. It will be visible to anyone using the website. Its safety must come from the restricted backend code and account permissions, not from hiding the URL. Never place OAuth tokens, passwords, service-account keys, spreadsheet IDs or other credentials in `config.js`.

When `APPS_SCRIPT_URL` is blank, the app runs in demo mode with a sample question. Demo submissions are not written to Google Sheets.

## 5. Publish on GitHub Pages

1. Upload the application files to the root of the repository: `index.html`, `styles.css`, `app.js`, `config.js`, `.nojekyll`, `Code.gs`, `appsscript.json` and `README.md`.
2. Open the repository's **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**.
4. Select branch `main` and folder `/ (root)`, then save.
5. After deployment, visit `https://YOUR-USERNAME.github.io/sql-practice-hub/`.

The frontend uses a built-in SQL text editor, SQL.js and public CDNs. A Content Security Policy in `index.html` restricts scripts and connections to the required origins. GitHub Pages does not let this static site set every HTTP response security header (for example, `frame-ancestors`); this is one reason not to treat the public page as an authenticated admin portal.

## 6. Student workflow

1. Student enters their name and email.
2. The app records the signup in the private `Registrations` tab, then loads only enabled chapters and published questions.
3. The student chooses one of the visible chapters. Disabled chapters are not listed or described as upcoming.
4. Opening a chapter shows the full list of its published questions. The student can choose any question. Questions are then practised one at a time in the SQL editor.
5. At the end of a question, the student can move to the next question or return to that chapter's question list. At the end of the chapter, the question list remains available; the app does not reveal or automatically open the next chapter.
6. SQL.js creates a fresh in-memory SQLite database from that question's `setup_sql`. If `setup_sql` is blank, the database starts empty for a table-creation exercise.
7. The first **Run query** click for a question records practice activity. Questions with a sample database accept read-only SELECT/CTE statements. Questions with blank `setup_sql` accept CREATE TABLE, INSERT INTO and read-only SELECT statements so students can practise DDL.
8. Student submits the query or selects **I don't know**.
9. Apps Script validates that both the question and its chapter are still enabled, appends the submission to the private `Submissions` tab, and updates their registration status. If a chapter is disabled, new submissions and practice activity for its questions are rejected.

The `Registrations` tab keeps one row per email address. `engagement_status` is `REGISTERED_ONLY` until the student runs a question, becomes `PRACTISING` after practice activity, and becomes `SUBMITTED` after a question submission. It also stores registration time, first/last practice time, practice events and submission count. Existing rows are updated when the same email registers again rather than duplicated.

## 7. Formatting student-facing question text

The `description`, `simplified_explanation` and `solution_explanation` fields support basic Markdown. Use a blank line between paragraphs, `##` or `###` for headings, `**bold**`, `*italic*`, `- ` for bullet lists, `1. ` for numbered lists, backticks for inline code, three-backtick fences for code blocks, and `> ` for blockquotes. The student page escapes HTML and renders this supported Markdown subset; do not paste HTML into the fields.

For a `CREATE TABLE` practice question, leave `setup_sql` blank. Set `table_name` to the table students are expected to create. The app starts with an empty SQLite database and permits `CREATE TABLE`, `INSERT INTO`, and read-only `SELECT`/SELECT-based CTE statements. Students can run CREATE TABLE first, then run INSERT statements, and then run SELECT statements in separate Run clicks. Their table and rows persist in their private in-browser workspace for that question only and reset when they move to another question. Each run is rolled back if any statement in that run fails. Successful runs are accumulated and the combined SQL script is saved with the student's submission. The editor shows the created schema after successful DDL. For SELECT/JOIN/window-function practice questions, populate `setup_sql` with all required CREATE TABLE and INSERT statements.

## 8. Updating the Student API after this release

The student website frontend updates are committed to the `main` branch and are published through GitHub Pages. The Student API Apps Script backend returns chapter data, hides disabled sections, rejects events for disabled sections, and stores student registrations. Open the existing `SQL Practice Hub - Student API` Apps Script project, replace its `Code.gs` contents with the current version in this repository, save, then choose **Deploy → Manage deployments → Edit → New version → Deploy**. Then select `setupRegistrationsSheet()` in the Apps Script function dropdown and run it once as the owner to create the `Registrations` tab. This helper creates only that tab and does not change the Questions or Submissions tabs. Do not run `setupSqlPracticeHub()` again as part of this update. Keep the student API configured as **Execute as: Me** and **Who has access: Anyone**; keep the spreadsheet Restricted. The existing `/exec` deployment URL remains the same.

## 9. Important limitations

- SQLite and SQL.js are free, but SQLite syntax is not Oracle SQL or PL/SQL.
- The browser is controlled by the learner. Client-side execution output is not tamper-proof, and a learner can inspect public code and network requests.
- The application collects student name and email. Tell students how these details are used and how long submissions are retained. Do not collect more personal information than needed.
- The web app is anonymous and can receive spam despite basic throttling. Monitor Apps Script Executions and the Submissions tab. Consider CAPTCHA or authenticated access before a large public launch.
- Apps Script, Google Sheets and GitHub Pages have service quotas and limits. Test with a small group before sharing widely.

## 8. Troubleshooting

- **No questions appear:** Confirm the Questions tab contains rows under the header and the `active` column is TRUE.
- **Google Sheets connection fails:** Check the `/exec` URL, web app access setting, Apps Script execution history, and whether you redeployed after the last code change.
- **Submissions fail:** Confirm the Submissions tab exists, the bound spreadsheet ID is saved in Script Properties, and the script owner still has access to the spreadsheet.
- **SQL.js fails to load:** Check that the learner's browser can access `cdnjs.cloudflare.com` and that the browser console has no content-security-policy or network errors.
- **CodeMirror fails to load:** Check that `esm.sh` is accessible; the app includes a plain textarea fallback.
