/**
 * SlovakLab leads → Google Sheet + Meta Conversions API.
 * Receives one row per form submission from scriptContact.js (logLeadToSheet), appends it
 * to the "Leads" sheet, then sends a "Lead" event to Meta — only with ads consent.
 * Later: filter the qualified ones and upload them to Google Ads
 * (Tools → Conversions → Uploads) using the gclid + date columns.
 *
 * Updating from the previous version:
 *  1. Replace the whole file with this one → Save.
 *  2. Project Settings → Script Properties → add META_TOKEN (Conversions API access token).
 *     Never put the token in this file, in the sheet or in the website code.
 *  3. Run setupMeta() once from the editor and allow access. It adds the new columns.
 *  4. Deploy → Manage deployments → edit → Version "New version" (the /exec URL stays the same).
 *
 * Testing: add a Script Property META_TEST_CODE with the code from Events Manager → Test Events.
 * Delete it afterwards. Meta still counts test events, so send only one or two.
 *
 * @OnlyCurrentDoc  (the script can only touch this one spreadsheet)
 */
const SHEET_NAME = 'Leads';
const SITE_URL = 'https://slovaklab.com';
const META_PIXEL_ID = '835435028872316';
const META_API_VERSION = 'v26.0';

const COLUMNS = [
  'date', 'form', 'name', 'phone', 'phone_e164', 'messenger', 'details', 'email_sent',
  'ads_consent', 'analytics_consent', 'gclid', 'fbclid',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'landing_page', 'page', 'language', 'event_id',
  'qualified', 'notes',   // filled in by hand
  // New columns go at the end, so the existing rows stay aligned
  'user_agent', 'fbp', 'fbc', 'source', 'meta_status'
];
const NEW_FROM = COLUMNS.indexOf('user_agent');

function doPost(e) {
  const data = JSON.parse(e.postData.contents);

  // Browser identifiers are kept only with ads consent
  if (data.ads_consent !== 'yes') {
    data.user_agent = '';
    data.fbp = '';
    data.fbc = '';
  }
  data.source = leadSource_(data);
  data.meta_status = 'pending';
  data.qualified = '';
  data.notes = '';

  // 1. Save the lead first: a problem with Meta must never lose it
  let sheet, row;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    sheet = getSheet_();
    // Cells are limited to 500 chars; a leading = + - @ is escaped so nothing runs as a formula
    const cell = value => {
      const text = String(value == null ? '' : value).slice(0, 500);
      return /^[=+\-@]/.test(text) ? "'" + text : text;
    };
    sheet.appendRow(COLUMNS.map(key => key === 'date' ? new Date(data.date || Date.now()) : cell(data[key])));
    SpreadsheetApp.flush();
    row = sheet.getLastRow();
  } finally {
    lock.releaseLock();
  }

  // 2. Then tell Meta and write down what happened
  let status;
  try {
    status = sendToMeta_(data);
  } catch (err) {
    status = 'error: ' + String(err && err.message || err).slice(0, 200);
  }
  try {
    // The row may have moved if someone sorted the sheet meanwhile: check the event_id first
    const idCell = sheet.getRange(row, COLUMNS.indexOf('event_id') + 1);
    if (String(idCell.getValue()) === String(data.event_id || '')) {
      sheet.getRange(row, COLUMNS.indexOf('meta_status') + 1).setValue(status);
    }
  } catch (err) {
    console.error('Could not write meta_status: ' + err);
  }

  return ContentService.createTextOutput('ok');
}

// Sends one Lead event. Returns a short text for the meta_status column.
// Only the hashed phone and browser identifiers go to Meta: never name, details, messenger or notes.
function sendToMeta_(data) {
  if (data.ads_consent !== 'yes') return 'not sent: no ads consent';
  // The site asks the visitor to try again when the email fails, and the Pixel stays silent too.
  // Sending here as well would count the same person twice.
  if (data.email_sent !== 'yes') return 'not sent: form email failed';
  if (!data.event_id) return 'not sent: no event_id';
  if (!data.user_agent) return 'not sent: no user_agent';

  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('META_TOKEN');
  if (!token) return 'not sent: META_TOKEN is missing';

  const user = { client_user_agent: String(data.user_agent) };
  const digits = String(data.phone_e164 || '').replace(/\D/g, '');   // country code included, no "+"
  if (digits) user.ph = [sha256_(digits)];
  if (/^fb\.\d+\.\d+\./.test(data.fbp || '')) user.fbp = String(data.fbp);
  if (/^fb\.\d+\.\d+\./.test(data.fbc || '')) user.fbc = String(data.fbc);

  if (!user.ph && !user.fbp && !user.fbc) return 'not sent: nothing to match on';

  const path = /^\/[^\s?#]*$/.test(data.page || '') ? data.page : '/';
  const event = {
    event_name: 'Lead',
    event_time: eventTime_(data.date),
    event_id: String(data.event_id),   // same ID as the Pixel's Lead, so Meta counts it once
    action_source: 'website',
    event_source_url: SITE_URL + path,
    user_data: user,
    custom_data: { content_name: String(data.form || ''), content_category: 'lead_form' }
  };

  const payload = { data: JSON.stringify([event]), access_token: token };
  const testCode = props.getProperty('META_TEST_CODE');
  if (testCode) payload.test_event_code = testCode;

  const response = UrlFetchApp.fetch(
    'https://graph.facebook.com/' + META_API_VERSION + '/' + META_PIXEL_ID + '/events',
    { method: 'post', payload: payload, muteHttpExceptions: true }
  );
  const code = response.getResponseCode();
  if (code === 200) return testCode ? 'sent (test)' : 'sent';

  let message = '';
  try { message = JSON.parse(response.getContentText()).error.message; } catch (err) { /* not JSON */ }
  return ('error ' + code + ': ' + message).slice(0, 250);
}

// Unix seconds. Uses the current time if the date is missing, in the future or older than Meta's 7 days.
function eventTime_(date) {
  const now = Math.floor(Date.now() / 1000);
  const time = Math.floor(new Date(date).getTime() / 1000);
  return time > now - 6 * 86400 && time <= now ? time : now;
}

function sha256_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map(byte => ('0' + (byte & 0xff).toString(16)).slice(-2))
    .join('');
}

// fbclid is also added to links in unpaid posts, so "Facebook / Instagram" is not always an ad
function leadSource_(data) {
  if (data.gclid) return 'Google Ads';
  if (data.fbclid) return 'Facebook / Instagram';
  return data.utm_source || 'direct / unknown';
}

// Run once from the editor: adds the new columns and checks that the token is there.
function setupMeta() {
  const sheet = getSheet_();
  const missing = COLUMNS.length - sheet.getMaxColumns();
  if (missing > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), missing);

  const range = sheet.getRange(1, 1, 1, COLUMNS.length);
  const header = range.getValues()[0].map(String);
  COLUMNS.forEach((name, i) => {
    const isNewAndEmpty = i >= NEW_FROM && header[i] === '';
    if (header[i] !== name && !isNewAndEmpty) {
      throw new Error('Column ' + (i + 1) + ' is "' + header[i] + '", expected "' + name + '". Nothing was changed in the header.');
    }
  });
  range.setValues([COLUMNS]);

  const hasToken = !!PropertiesService.getScriptProperties().getProperty('META_TOKEN');
  console.log('Columns are ready. META_TOKEN: ' + (hasToken ? 'found' : 'MISSING — add it in Project Settings → Script Properties'));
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
