# Dealersip purchase posting: findings

Site: https://app.dealersip.com (dealer account: CAPITAL CARS). Evidence gathered 2026-11-19 from a live browser session and from HTTP replays. All test records use dummy data.

## 1. Authentication and session

- Login page: `GET /Login`. Form `#loginForm`, fields `email`, `password`, submit `input[type=submit]` (value "Login"). It is not a `<button>`.
- Login is protected by **Google reCAPTCHA Enterprise** (`/recaptcha/enterprise/*`). A hidden `gtoken` field is filled before submit.
  - Headless Chromium (Playwright default) did **not** get past the check: the POST returned the login page again with no error text.
  - Headed Chromium with the same code logged in and landed on `/`.
  - Do not try to bypass the captcha. Log in headed, or with a real browser profile the dealer account already trusts.
- After success the server redirects to `/` (via `/SelectDealership?aone=1`). The session is server-side.
- Cookies after login:
  - `ASP.NET_SessionId` (HttpOnly): the server session that carries auth. It is the only auth cookie seen.
  - `_ga`, `_ga_GYHEBY099X`, `_GRECAPTCHA` (analytics / captcha, not needed).
  - localStorage on `app.dealersip.com`: `blueCode`, `sidebarPin`, `lastka`, `AutoNest.WebOptiTasks.*`, `localSettings`, `_grecaptcha`. The page sets most of these itself after Home loads, so `login()` visits `/Home/` before it saves state.
- Background calls seen on every page: `/Home/CheckNotifications`, `/Home/ActiveDwVisitors`, `/Home/PeekChatRequests` (POST), SignalR `/signalr/*`. None are needed to post a purchase.
- Session expiry is not confirmed. The client treats a redirect to `/Login` as "session expired" and throws.

## 2. Anti-forgery token (`__RequestVerificationToken`)

- ASP.NET MVC anti-forgery. The token is **not** in the static HTML of `/Inventory/list`.
- The token is created when the purchase form is loaded:
  - `POST /Inventory/Purchase` with body `pid=-1` (the "+ Purchase" button does this, found by capturing the request in Playwright).
  - Response is the modal HTML. It contains `<input name="__RequestVerificationToken" ... value="...">` inside `<form id="UpdatePurchase">`.
  - That response also sets a `__RequestVerificationToken` cookie, which the cookie jar keeps.
- Token + cookie must be sent together. Using the token from the page without the cookie-setting load returned errors in earlier attempts.
- The token is sent as a form field in the save body. No extra header was needed (see §4).

## 3. Create / update a purchase (the listing)

Endpoint: `POST /Inventory/UpdatePurchase`
- `Content-Type: application/x-www-form-urlencoded; charset=UTF-8`
- `X-Requested-With: XMLHttpRequest`
- Body: 48 form fields. Names captured from the live `<form id="UpdatePurchase">`. They use Hungarian-style prefixes: `dat` date, `ch` char/code, `vc` varchar, `int` int, `dec` decimal, `bint` bigint, `bit` bool, `nvc` text, plus `expense*` for expense rows.

Field map (see `buildPurchaseForm` in `src/dealersip-client.js`):

| Field | Meaning | Value used |
|---|---|---|
| `idPurchaseID` | record id, `-1` = new | `-1` |
| `datPurchaseDate` | purchase date | `YYYY-MM-DD` |
| `chStatus` | P Published, D Draft, I Inactive | `P` |
| `chTransactionType` | P Purchase, L Listing | `P` |
| `vcVehicleType` | Used / New | `Used` |
| `intTrimID` | Model & Trim/Variant id | `35` = "Audi A3 STANDARD" |
| `intSellerPartyId` | seller party id | `10` = "Dummy Seller QA" |
| `vcSellerName`, `vcSellerAddress`, `vcSellerCity`, `vcSellerState`, `vcSellerPostalCode`, `vcSellerPhone`, `vcSellerEmail` | seller details | dummy |
| `decGrossBuyingPrice` | buying price | `500000` |
| `decMinimumSellingPrice`, `decMaximumSellingPrice` | selling range | `500000`, `550000` |
| `chStockNumber` | stock no. | **9 chars max in tests** (see §5) |
| `vcVIN` | VIN | **17 chars** (`TESTDUMMY` + 8 digits) |
| `intYear` | year | `2020` |
| `bintKilometers` | odometer | `45000` |
| `vcExteriorColor`, `vcInteriorColor` | colours | `White`, `Black` (both required by UI) |
| `bitFinancingAvailable` | financing flag | `true` |
| `expensePaymentsJson` | payments JSON array | `[]` |
| all other `tax*`, `expense*`, `nvc*`, `dec*Tax*` | optional | empty / `0.00` |

Success response (JSON):
```json
{"status":"success","pid":176,"message":"Added successfully, you can upload pictures and attach documents now.","action":""}
```
Failure response (JSON, HTTP 200):
```json
{"status":"error","message":"Error 2062402191007. Error occurred while updating record. Please refresh the page and try again."}
```

Required by the UI (validation before submit): Model & Trim, Party, Name, Gross Buying Price, VIN, Exterior Color, plus the address/city/state/ZIP/country fields when creating a party.

## 4. Seller party (needed before a purchase)

- Party is chosen from a dropdown. An empty dropdown needs a party first.
- Party creation: "Create New" opens a modal that posts to `POST /AcParties/SaveParty` (`partyEditAddForm`).
- Required in the modal: Party Type (e.g. `Customer (Retail)`), Company Name, Phone, Address, City, State, ZIP, Country. Response was HTTP 200, 579 bytes, and it added the party with id `10` in this account.
- The party body was not captured field by field. Capture it with the same method as §2 before automating party creation.

## 5. Failures found during replay

| Attempt | Result | Likely cause |
|---|---|---|
| Replay with `chStockNumber` = `DUMMY-XXXXXX` (12 chars) | `Error 2062402191007` | Stock number too long |
| Replay with VIN 18 chars | same error | VIN length (fixed: 17) |
| Replay with stock `DUMMY-001` (9 chars) | success | — |

Rule: the form sets `maxlength` 10 on `chStockNumber` and 20 on `vcVIN` (see `docs/dealersip-field-map.md`). A 12-char stock number failed. A 9-char one passed. Keep stock ≤ 10 and VIN = 17 (real VIN length). The server error text does not name the cause; the failure is inferred from tests.

Other test notes:
- Headless login fails (captcha), headed login works.
- A POST to `/Inventory/Purchase` with the wrong body name (`idPurchaseID=-1` instead of `pid=-1`) returns HTTP 500.

## 6. Dummy records created (live site, account CAPITAL CARS)

Successful test posts (each is a real purchase record on the dealer's account):

| pid | How created |
|---|---|
| 166 | Browser UI (form saved manually), stock `DUMMY-001` |
| 167 | Browser replay of captured body, stock `DUMMY-002` |
| 169 | Browser `fetch` with client-equivalent body |
| 172 | Page-context `fetch` with client body |
| 173 | Playwright API trace test |
| 176 | First successful run of `scripts/probe-and-post-dummy.js` |
| 177 | End-to-end run after fresh login |

Also created: the seller party "Dummy Seller QA" (party id 10).

These records are not deleted. Deleting them is a separate action that needs confirmation from the account owner.

## 7. Automation layout

- `src/dealersip-client.js`:
  - `login()`: headed Playwright login, saves `state/session.json`.
  - `sessionRequest()`: Playwright `request` context that reuses the saved cookies. No browser needed after login.
  - `createPurchase(api, vehicle)`: `POST /Inventory/Purchase` (token), then `POST /Inventory/UpdatePurchase`.
- `scripts/probe-and-post-dummy.js`: `login` or `post` mode. Dummy vehicle data is inside the file.
- `src/parse-message.js`: parses WhatsApp text (`key: value` lines) into a vehicle object. Fills account defaults. Lists `missing` fields. Trim lookup currently only `audi a3 standard` → 35.
- `src/server.js`: HTTP API. `POST /api/whatsapp` (plain text or Meta webhook JSON) and `POST /api/listings` (JSON vehicle). Needs header `x-api-key` = `API_KEY` env var. `GET /health`. Returns 502 on Dealersip rejection, 422 on missing fields.
  - Run: `set API_KEY=...` then `node src/server.js`.
  - Example: `curl -X POST localhost:3000/api/whatsapp -H "x-api-key: ..." --data-binary "make: Audi ..."`.
- Stock number and VIN rules are not checked by the parser. Keep stock ≤ 9 chars and VIN = 17 chars.
- Credentials come from env vars `DEALERSIP_EMAIL` and `DEALERSIP_PASSWORD`. They are not stored in code. `.env` and `state/` are in `.gitignore`.
- `state/session.json` holds live session cookies. Treat it as a secret.

Run:
```
set DEALERSIP_EMAIL=...   (PowerShell: $env:DEALERSIP_EMAIL="...")
set DEALERSIP_PASSWORD=...
node scripts/probe-and-post-dummy.js login   # headed browser, may need a manual captcha step
node scripts/probe-and-post-dummy.js post    # one dummy listing over HTTP
```

## 8. Open items

- Trim ids: only `35` is known. A lookup endpoint for Makes/Models/Trims was not captured. It is at `/Vehicles/makes` and `/ManageTrims/Index` in the UI. Capture it before mapping real vehicles.
- Party creation body: capture before automating new sellers.
- Session lifetime and re-login: not measured.
- Image upload (`Photoes` tab) and documents: not captured.
- WhatsApp intake and the team's own API layer are outside this repo. They should call `createPurchase()` with a validated vehicle object (see `requireFields`).
