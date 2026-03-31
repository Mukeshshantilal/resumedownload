/**
 * LinkedIn Resume harvest → Google Sheet
 *
 * IMPORTANT: Create this script FROM the spreadsheet:
 *   Google Sheet → Extensions → Apps Script
 *   (So the project is “bound” to the file — do not use a standalone script project,
 *   or getActiveSpreadsheet() will fail when the Web App runs.)
 *
 * SETUP (one time):
 * 1. Open your Google Sheet (or create a new one).
 * 2. Extensions → Apps Script → paste this entire file → Save (💾).
 * 3. Run `setupApplicantsSheet` once from the Run dropdown (authorize when asked).
 * 4. Deploy → New deployment → Type: Web app
 *    - Execute as: Me
 *    - Who has access: Anyone (or Anyone with Google account — then only logged-in users can POST)
 * 5. Copy the Web app URL (ends with /exec) and paste it into the extension as GOOGLE_SHEET_WEB_APP_URL
 *    in content.js (or use chrome.storage later).
 *
 * Each POST appends ONE row — rows appear one by one as the extension collects data.
 *
 * HR-facing columns only (no internal IDs, errors, aria-labels, or raw JSON).
 * Redeploy the Web app after changing this script (Deploy → Manage deployments → Edit → Version → New).
 */

/** Name of the tab that will receive rows (created by setup if missing). */
var APPLICANTS_SHEET_NAME = "Applicants";

/** Column headers (row 1). Must match the order in appendApplicantRow_(). */
var HEADER_ROW = [
  "Collected at (ISO)",
  "Name",
  "Detail URL",
  "Resume URL",
  "Screening Q&A (text)",
];

/**
 * Run this once from the Apps Script editor to create the sheet + headers.
 */
function setupApplicantsSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(APPLICANTS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(APPLICANTS_SHEET_NAME);
  }
  sheet.clear();
  sheet.getRange(1, 1, 1, HEADER_ROW.length).setValues([HEADER_ROW]);
  sheet.setFrozenRows(1);
  SpreadsheetApp.flush();
  Logger.log("Sheet '" + APPLICANTS_SHEET_NAME + "' ready with headers.");
}

/**
 * Web app entry: POST JSON body (one applicant per request).
 * Example body:
 * {
 *   "name": "Jane Doe",
 *   "detailUrl": "https://...",
 *   "resumeUrl": "https://...",
 *   "screeningQuestionsJson": "[{\"question\":\"...\",\"idealAnswer\":\"...\",\"response\":\"...\"}]",
 *   (applicantId, jobId, etc. may be sent but are not written to the sheet)
 *   "collectedAt": "2025-03-26T12:00:00.000Z"
 * }
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: "Missing POST body" }, 400);
    }

    var payload = JSON.parse(e.postData.contents);
    appendApplicantRow_(payload);

    return jsonResponse_({ ok: true, appended: 1 });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) }, 500);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Optional: test from browser without the extension:
 * https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec?name=Test&resumeUrl=https://example.com
 * (Only for quick checks; prefer POST for real data.)
 */
function doGet(e) {
  return ContentService.createTextOutput(
    "Use POST with JSON from the Chrome extension. Deploy as Web app.",
  ).setMimeType(ContentService.MimeType.TEXT);
}

/**
 * Ensures row 1 has all HEADER_ROW labels (migrates older sheets with extra columns).
 */
function ensureApplicantHeaders_(sheet) {
  var lastCol = sheet.getLastColumn();
  if (lastCol < HEADER_ROW.length) {
    sheet.getRange(1, 1, 1, HEADER_ROW.length).setValues([HEADER_ROW]);
    return;
  }
  var existing = sheet.getRange(1, 1, 1, HEADER_ROW.length).getValues()[0];
  var mismatch = false;
  for (var i = 0; i < HEADER_ROW.length; i++) {
    if (String(existing[i] || "") !== HEADER_ROW[i]) {
      mismatch = true;
      break;
    }
  }
  if (mismatch) {
    sheet.getRange(1, 1, 1, HEADER_ROW.length).setValues([HEADER_ROW]);
  }
}

/**
 * Pretty-print screening Q&A for the sheet (wrap text in Sheets for best view).
 */
function formatScreeningReadable_(jsonStr) {
  try {
    var arr = JSON.parse(jsonStr || "[]");
    if (!arr || !arr.length) return "";
    var parts = [];
    for (var i = 0; i < arr.length; i++) {
      var item = arr[i] || {};
      var q = item.question || "";
      var ideal = item.idealAnswer || "";
      var ans = item.response || "";
      parts.push(
        (i + 1) +
          ". Q: " +
          q +
          "\n   Ideal: " +
          ideal +
          "\n   Answer: " +
          ans,
      );
    }
    return parts.join("\n\n");
  } catch (e) {
    return "";
  }
}

function appendApplicantRow_(payload) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(APPLICANTS_SHEET_NAME);
  if (!sheet) {
    setupApplicantsSheet();
    sheet = ss.getSheetByName(APPLICANTS_SHEET_NAME);
  }

  ensureApplicantHeaders_(sheet);

  var collectedAt = payload.collectedAt || new Date().toISOString();
  var screeningJson = payload.screeningQuestionsJson || "[]";

  var row = [
    collectedAt,
    payload.name || "",
    payload.detailUrl || "",
    payload.resumeUrl || "",
    formatScreeningReadable_(screeningJson),
  ];

  sheet.appendRow(row);
}

function jsonResponse_(obj, statusCode) {
  var out = ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
  // Note: Apps Script does not let you set HTTP status codes on Web App responses.
  // Clients should check JSON body for ok: true/false.
  return out;
}
