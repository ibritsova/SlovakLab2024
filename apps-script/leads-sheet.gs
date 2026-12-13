/**
 * SlovakLab leads → Google Sheet.
 * Receives one row per form submission from scriptContact.js (logLeadToSheet) and appends it
 * to the "Leads" sheet. Later: filter the qualified ones and upload them to Google Ads
 * (Tools → Conversions → Uploads) using the gclid + date columns.
 *
 * Setup (once):
 *  1. Create a Google Sheet → Extensions → Apps Script → paste this file → Save.
 *  2. Deploy → New deployment → type "Web app": Execute as "Me", Who has access "Anyone".
 *  3. Copy the web app URL (ends in /exec) into LEADS_SHEET_URL in scriptContact.js.
 *  After editing this script: Deploy → Manage deployments → edit → Version "New version"
 *  (the /exec URL stays the same).
 *
 * @OnlyCurrentDoc  (the script can only touch this one spreadsheet)
 */
const SHEET_NAME = 'Leads';
const COLUMNS = [
  'date', 'form', 'name', 'phone', 'phone_e164', 'messenger', 'details', 'email_sent',
  'ads_consent', 'analytics_consent', 'gclid', 'fbclid',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'landing_page', 'page', 'language', 'event_id',
  'qualified', 'notes'   // filled in by hand
];

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const data = JSON.parse(e.postData.contents);
    const sheet = getSheet_();
    // Cells are limited to 500 chars; a leading = + - @ is escaped so nothing runs as a formula
    const cell = value => {
      const text = String(value == null ? '' : value).slice(0, 500);
      return /^[=+\-@]/.test(text) ? "'" + text : text;
    };
    sheet.appendRow(COLUMNS.map(key => key === 'date' ? new Date(data.date || Date.now()) : cell(data[key])));
    return ContentService.createTextOutput('ok');
  } finally {
    lock.releaseLock();
  }
}

function getSheet_() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = book.insertSheet(SHEET_NAME);
    sheet.appendRow(COLUMNS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}
