/**
 * Capital Cars stock sheet: web app that the car bot calls after posting a car.
 *
 * Setup (in the Capital Cars Google account):
 * 1. Create a Google Sheet "Capital Cars - Stock". Leave the first tab empty: this script writes the header.
 * 2. Extensions > Apps Script. Paste this file. Project Settings > Script properties: add SECRET
 *    with a long random value (the same value goes in Render as STOCK_SHEET_SECRET).
 * 3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Copy the URL
 *    (ends in /exec) into Render as STOCK_SHEET_URL.
 * 4. Share the sheet: General access "Anyone with the link" - Viewer. Wapkit's Inventory reads it.
 *
 * Staff can edit the sheet by hand: change Price, set Status to Sold, add rows. The bot only adds
 * new rows and updates the row with the same Stock No.
 */

var HEADERS = ['Stock No', 'Car', 'Make', 'Model', 'Variant', 'Year', 'Fuel', 'Transmission', 'KM', 'Owners', 'Colour', 'Price', 'Status', 'Link', 'Posted On'];
var FIELDS = ['stockNo', 'car', 'make', 'model', 'variant', 'year', 'fuel', 'transmission', 'km', 'owners', 'colour', 'price', 'status', 'link', 'postedOn'];

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function sheet() {
  var tab = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  if (tab.getLastRow() === 0) {
    tab.appendRow(HEADERS);
    tab.setFrozenRows(1);
  }
  return tab;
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
