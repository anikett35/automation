# Car-listing automation (WhatsApp → Dealersip)

A dealer sends a car (details card or text, plus photos) on WhatsApp to the Wapkit number
**+91 98230 15151**. This service reads it and lists the car on **Dealersip**, which publishes
it on **capitalcars.in**. If something is missing (price, VIN, model, …) it asks the dealer on
WhatsApp first.

This is a separate service. It does not change Wapkit; it uses Wapkit's public webhook and API.

```
Dealer 98000 00001 ──WhatsApp──► Wapkit (98230 15151)
                                    │ webhook message.received (signed X-Wapkit-Signature)
                                    ▼
                          this service  POST /webhooks/wapkit
                                    │ GET  /api/v1/media/:id        (photos, Wapkit API key)
                                    │ AI reads the details card
                                    │ Dealersip: create listing + upload photos
                                    ▼
                          POST /api/v1/messages/send  → reply to the dealer on WhatsApp
```

## Layout

| Path | What |
|---|---|
| `src/server.ts` | HTTP server: webhook, health, admin |
| `src/automation.ts` | intake, batching per sender, listing flow, Dealersip session |
| `src/wapkit.ts` | webhook signature check, Wapkit API client |
| `src/dealersip/` | Dealersip HTTP client, text parser, trim matcher, AI card reader |
| `src/store.ts` | state: Redis (`REDIS_URL`) or a local JSON file |
| `scripts/capture-session.js` | opens Dealersip login; you log in; sends the session to the service or copies it |
| `scripts/set-session.ts` | stores a Dealersip session where the service runs |
| `scripts/simulate.ts` | local test without WhatsApp (real AI + real Dealersip) |
| `tests/` | `npm test` |
| `research/` | the original investigation scripts (Playwright, kept for reference) |
| `docs/` | findings about Dealersip's internal API and the WhatsApp template |

## Run locally

```
npm install
cp .env.example .env        # fill it in
npm test
npm start                   # http://localhost:4100/health
```

Local test with real Dealersip, no WhatsApp needed:
```
npm run session:capture                                   # log in to Dealersip in the window
npm run simulate -- --state state/session.json --text-file car.txt front.jpg side.jpg
npm run simulate -- --state state/session.json --text "price: 6.5 lakh" --text "vin: MA3..."
```

## Deploy (server)

1. Copy this folder to the server (Node 20+), then `npm ci --omit=dev`.
2. Create `.env` from `.env.example`. Use `REDIS_URL` in production.
3. Run it as a service (PM2 or systemd): `npm start`. Port `PORT` (default 4100).
4. nginx: expose it over HTTPS, e.g. `https://automation.spedrix.com` → `127.0.0.1:4100`.
5. In the **Wapkit dashboard** (account that owns 98230 15151):
   - Settings → API keys: create a key → `WAPKIT_API_KEY`.
   - Settings → Webhooks: add `https://automation.spedrix.com/webhooks/wapkit`, event
     **message.received**, set a secret → same value in `WAPKIT_WEBHOOK_SECRET`.
   - Inbox → each dealer chat (98000 00001, 98000 00002) → **Always hand to a human: OFF**.
     When it is ON, Wapkit sends no webhook for that number and cars never arrive.
6. Wapkit must be deployed with `GET /api/v1/media/:messageId` (Wapkit commit `55e6c3be`).
7. Store the Dealersip login (see below). Check `GET /health`.

## Dealersip login (session)

Dealersip's login has reCAPTCHA, so a person logs in; the service only keeps that session alive
(every 4 minutes). When it is lost, the log shows `session_lost` (and `ALERT_TO` gets a WhatsApp);
cars sent meanwhile wait and are posted after the new login is stored.

From your PC (easiest): set `SERVICE_URL` and `ADMIN_TOKEN` in this folder's `.env`, then
```
npm run session:capture
```
log in in the window → the session is sent to the service. Or manually:
```
curl -X POST https://automation.spedrix.com/admin/dealersip-session \
  -H "Authorization: Bearer <ADMIN_TOKEN>" -H "Content-Type: application/json" \
  -d '{"cookie":"ASP.NET_SessionId=<value>"}'
```
Or on the server: `npm run session:set -- --cookie "ASP.NET_SessionId=<value>"`.

## Dealer conversation on WhatsApp

The dealer sends photos and whatever details they have (any format, any language mix). 30 seconds
later (3 seconds for a typed reply to a question) the bot asks for everything missing **in one
message** ("4.4 lakh, 54000 km, black interior"). When only one detail is missing, or a model has to
be picked, it asks that alone, with options to tap (or reply with the number). When everything is
there it shows the listing and asks where to post (`CONFIRM_BEFORE_POST=1`). A car without a VIN
cannot go on the website: it is posted on Facebook and Instagram right after the client step.
`src/conversation.ts`.

## Dealer commands on WhatsApp

- send details + photos, then wait 3 minutes or send **done**
- answer the bot's questions with `key: value` lines, e.g. `price: 6.5 lakh`, `vin: MA3…`
- **cancel** drops the current car

Fastest message: the RC number, price, km and photos. Dealersip's RC lookup ("Fill" button,
`POST /Inventory/GetRcVerification`, see `src/dealersip/rc.ts`) fills make, model, trim, year,
fuel, VIN, colour, owners and insurance:

```
rc: MH12AB1234
price: 3.5 lakh
km: 60000
interior: Black
```

Each RC is looked up once and cached for 30 days (a lookup can use a paid Dealersip credit).
Only car fields are kept; the owner's name, address and phone from the RC are never stored.
Typed `key: value` lines win over the RC, the RC wins over what the AI reads.

## Conflicts the bot handles (`src/conflicts.ts`)

| Case | What happens |
|---|---|
| Two different cars in one batch (make and model) | nothing posted, dealer asked to send one car at a time |
| Photo with another make's badge | photo left off the listing, dealer told |
| New car while another waits for details | old car dropped, dealer told, new car handled |
| RC belongs to a different car than the text | RC not used, dealer asked to check |
| Price below Rs 50,000 or above Rs 5 crore | not posted, dealer asked for the price |
| Correction sent while the bot is reading | read again before posting |
| Same VIN already listed | not posted again |
| Auto-reply bot on the dealer's phone | no reply to batches without a car; no repeated questions |
| Model not in the Dealersip list | dealer gets the closest Dealersip models to pick from |

Test without posting: `npm run e2e -- --dry-run --state state/session.json --text "rc: MH12AB1234" --text "price: 3.5 lakh" --text "km: 60000"`
