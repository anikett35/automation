# Dealersip listing: full analysis

Account: CAPITAL CARS on app.dealersip.com. Purpose: explain every part of a car listing in Dealersip, what data it needs, and how our automation fills it.

Source of truth: field map `docs/dealersip-field-map.md` (captured from the live form), API evidence `docs/dealersip-findings.md`.

---

## 1. What one listing is

One car = one **Purchase record** (the form is titled "Make a Purchase" / "Update Purchase #id"). It has 4 tabs:

1. **Transaction**: all car, price, seller, and stock details. Required for posting.
2. **Documents**: upload papers (RC, insurance). Not automated yet.
3. **Photoes**: car photos. Uploaded in a separate step.
4. **Reconditioning / payment**: repair costs and payments. Optional. Not automated.

Public listing = the same record shown on the public site (`capitalcars.in/VehicleDetail/<make>/<model>/stock-<n>`).

---

## 2. Required fields (server rejects or UI blocks without them)

| Field (API name) | Meaning | Rule | Our value source |
|---|---|---|---|
| datPurchaseDate | purchase date | date, YYYY-MM-DD | today (default) |
| chStatus | status | P Published, D Draft, I Inactive | P |
| chTransactionType | type | P Purchase, L Listing | P |
| vcVehicleType | condition | Used or New | Used |
| intTrimID | model + variant | id from dropdown (700+ options) | message `trim:` or map |
| intSellerPartyId | seller | id of a saved party | party 10 (default) |
| decMinimumSellingPrice | min selling price | number | = price (default) |
| vcVIN | VIN | max 20 chars (real VIN = 17) | message `vin:` |
| intYear | year | number | message `year:` |
| bintKilometers | odometer | number, full digits | message `km:` |
| vcExteriorColor | exterior color | text, max 20 | message `color:` |
| vcInteriorColor | interior color | text, max 20 | message `interior:` (default Black) |
| decGrossBuyingPrice | buying price | number | message `price:` |

Also needed by UI but not marked required: decMaximumSellingPrice (default price +10%), chStockNumber (max 10 chars).

---

## 3. Optional fields

| Field | Meaning | Limit | Use |
|---|---|---|---|
| chStockNumber | stock number | max 10 | message `stock:` (9 chars tested) |
| vcRcNumber | registration number | text | message `rc:` |
| vcSellerName / Address / City / State / PostalCode / Phone / AlternatePhone / Email | seller details | 100 / 100 / 50 / 50 / 10 / 11 / 11 / 50 | message `seller:`, `phone:` |
| vcSellerId1 / vcSellerId2 | seller ids (e.g. PAN) | 20 | optional |
| vcSellerPlateNo | number plate | 20 | do NOT publish; optional |
| vcEngineNumber | engine number | 20 | optional |
| decEngineHours | engine hours | number | optional |
| bitFinancingAvailable | financing yes/no | checkbox | default true |
| bitFeatured | featured on site | checkbox | default false |
| specialFeatures | special features flag | checkbox | optional |
| nvcNotes | internal notes | max 500 | notes (internal) |
| nvcHistory | vehicle history | max 5000 | owner count, service history |
| nvcPromotionalContent | sales text | max 1000 | highlights |
| nvcWebsiteContent | website description | hidden | description |
| decTaxAmount, decNetBuyingPrice, decTotalExpenses, decAmountPaid, decMarginPercent | money calc | number | defaults 0 |
| expense* | expense rows | — | not automated |
| intTaxCode | tax | select, e.g. 4 = Tax on Purchase 18% | not automated |
| intPaymentAccountId | payment account | select (11 Bank, 5 Cash) | not automated |

---

## 4. Trim (model) ids: how mapping works

- The dropdown has about 700 options. Each option is `id = make model variant`.
- Mapped so far: 35 Audi A3 STANDARD, 109 Ford Figo TITANIUM, 854 Maruti Suzuki Ciaz ZXI BSIV.
- Not in list: Ford Figo Freestyle, Kia Seltos (any variant), most Kia and others. Kia listing was posted as Audi placeholder (#182). Must be fixed.
- Rule: **no trim id, no post.** Add the model to Dealersip catalog first (Makes & Models), then map id.

---

## 5. Photos

- Upload path (captured from the Photoes tab):
  1. POST `/Inventory/Photoes?id=<pid>`: tab HTML.
  2. POST `/Inventory/PhotoEditor` (pid): editor HTML.
  3. POST `/Inventory/UploadPicture` multipart: `file`, `pid`, `fileName`. Reply `{"status":"success"...}`.
- Repeat per photo. Tested: 4 uploads (#181 one, #182 one, #183 three).
- Recommended: 1 front, 1 rear, 2 side, 1 interior, 1 dashboard. Blur number plates.
- Photo is separate from the create call. A listing can exist without photos.
- Cover photo: `/Inventory/ChangeCoverPhoto` (endpoint seen, not tested).

---

## 6. Documents (not automated)

- RC, insurance, invoices. Documents tab. Not captured yet.

---

## 7. Create flow (automation)

1. Message comes in (WhatsApp or API).
2. Parse message → vehicle object (`src/parse-message.js`).
3. Check required fields. Missing → reply to dealer, do not post.
4. POST `/Inventory/Purchase` (pid=-1) → token.
5. POST `/Inventory/UpdatePurchase` → `{"status":"success","pid":N}`.
6. For each photo: upload (section 5).
7. Reply to dealer with pid and listing link.

Errors:
- `session expired` → re-login (headed, captcha may need a person).
- `Error 2272402191004 / 2062402191007 Error occurred while updating record` → field value rejected. Check stock/VIN length and missing fields.

---

## 8. Known problems in current automation

- Random values used for price, VIN, stock, km when missing. Must not go live.
- "58K" parsed as 58 km (digits only). Needs unit handling.
- Default seller and interior color (Black) may be wrong.
- No trim for many models.
- Duplicate messages create duplicate listings.
- Session expiry needs a person to re-login.
- Documents not automated. Photos need manual trigger from message attachments.

---

## 9. Still unknown (capture next)

- Documents tab upload endpoint.
- Party creation body (`/AcParties/SaveParty`) full fields.
- Trim/model creation in Makes & Models.
- Cover photo and photo delete endpoints.
- Listing delete endpoint.
- Session lifetime (how long login lasts).
