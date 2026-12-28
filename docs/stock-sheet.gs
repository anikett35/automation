/**
 * Capital Cars stock sheet: web app that the car bot calls after posting a car.
 *
 * Setup (in the Capital Cars Google account):
 * 1. Create a Google Sheet "Capital Cars - Stock". Leave the first tab empty: this script writes the header.
 * 2. Extensions > Apps Script (or a new project at script.google.com with SHEET_ID set). Paste this file, save, select setup and press Run once. It makes
 *    a random SECRET (Project Settings > Script properties) and prints it in the log: put that
 *    value in Render as STOCK_SHEET_SECRET.
 * 3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Copy the URL
 *    (ends in /exec) into Render as STOCK_SHEET_URL.
 * 4. Share the sheet: General access "Anyone with the link" - Viewer. Wapkit's Inventory reads it.
 *
 * Updating a script that is already deployed: paste this file, save, select setup and press Run once
 * (Google asks for permission to use Drive, for car photos). Only after that: Deploy > Manage
 * deployments > Edit > Version: New version > Deploy. The /exec URL and the SECRET stay the same.
 *
 * Staff can edit the sheet by hand: change Price, set Status to Sold, add rows. The bot only adds
 * new rows and updates the row with the same Stock No.
 */

/** The sheet's id (from its URL). Empty = the sheet this script is bound to (Extensions > Apps Script). */
var SHEET_ID = '';

var HEADERS = ['Stock No', 'Car', 'Make', 'Model', 'Variant', 'Year', 'Fuel', 'Transmission', 'KM', 'Owners', 'Colour', 'Price', 'Status', 'Link', 'Posted On', 'Photos'];
var FIELDS = ['stockNo', 'car', 'make', 'model', 'variant', 'year', 'fuel', 'transmission', 'km', 'owners', 'colour', 'price', 'status', 'link', 'postedOn', 'photos'];

/** Drive folder for photos of cars that are not on the website. Made on first use. */
var PHOTO_FOLDER = 'Capital Cars - Stock photos';

/** Run once: creates the shared secret if there is none, and prints it for Render. */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('SECRET');
  if (!secret) {
    secret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('SECRET', secret);
  }
  sheet();
  photoFolder();
  Logger.log('STOCK_SHEET_SECRET=' + secret);
}

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function sheet() {
  var book = SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
  var tab = book.getSheets()[0];
  if (tab.getLastRow() === 0) {
    tab.appendRow(HEADERS);
    tab.setFrozenRows(1);
  } else if (tab.getRange(1, HEADERS.length).getValue() !== HEADERS[HEADERS.length - 1]) {
    // A sheet made before the Photos column: add its header.
    tab.getRange(1, HEADERS.length).setValue(HEADERS[HEADERS.length - 1]);
  }
  return tab;
}

function photoFolder() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('PHOTO_FOLDER_ID');
  if (id) {
    try {
      var known = DriveApp.getFolderById(id);
      if (!known.isTrashed()) return known;
    } catch (err) { /* deleted: make a new one */ }
  }
  var folder = DriveApp.createFolder(PHOTO_FOLDER);
  props.setProperty('PHOTO_FOLDER_ID', folder.getId());
  return folder;
}

/** Saves one photo in Drive, readable by anyone with its link, and returns a direct image link. */
function savePhoto(body) {
  if (!/^image\/(jpeg|png|webp)$/.test(body.mimeType || '') || !body.data) return reply({ ok: false, error: 'Missing photo' });
  var name = String(body.name || 'car').replace(/[^\w.-]+/g, '_').slice(0, 80);
  var file = photoFolder().createFile(Utilities.newBlob(Utilities.base64Decode(body.data), body.mimeType, name));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return reply({ ok: true, url: 'https://lh3.googleusercontent.com/d/' + file.getId() + '=w1600' });
}

/** Row number (1-based) of the stock number, or 0. */
function findRow(tab, stockNo) {
  var last = tab.getLastRow();
  if (last < 2) return 0;
  var ids = tab.getRange(2, 1, last - 1, 1).getValues();
  var wanted = String(stockNo).trim().toUpperCase();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim().toUpperCase() === wanted) return i + 2;
  }
  return 0;
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var body = JSON.parse(e.postData.contents || '{}');
    var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret || body.secret !== secret) return reply({ ok: false, error: 'Wrong secret' });
    if (body.action === 'photo') return savePhoto(body);
    var tab = sheet();

    if (body.action === 'upsert') {
      var row = body.row || {};
      if (!row.stockNo) return reply({ ok: false, error: 'Missing stockNo' });
      var values = FIELDS.map(function (key) { return row[key] === undefined || row[key] === null ? '' : row[key]; });
      var at = findRow(tab, row.stockNo);
      if (at) {
        // Keep a status staff set by hand (Sold) when the bot sends the same car again.
        var current = tab.getRange(at, 1, 1, HEADERS.length).getValues()[0];
        var statusIndex = HEADERS.indexOf('Status');
        if (String(current[statusIndex]).toLowerCase() === 'sold') values[statusIndex] = current[statusIndex];
        // Keep photos already in the row when the bot sends the car again without them.
        var photosIndex = HEADERS.indexOf('Photos');
        if (!values[photosIndex] && current[photosIndex]) values[photosIndex] = current[photosIndex];
        tab.getRange(at, 1, 1, HEADERS.length).setValues([values]);
      } else {
        tab.appendRow(values);
      }
      return reply({ ok: true, updated: Boolean(at) });
    }

    if (body.action === 'sold') {
      var found = findRow(tab, body.stockNo || '');
      if (!found) return reply({ ok: true, found: false });
      tab.getRange(found, HEADERS.indexOf('Status') + 1).setValue('Sold');
      return reply({ ok: true, found: true, car: tab.getRange(found, HEADERS.indexOf('Car') + 1).getValue() });
    }

    return reply({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
