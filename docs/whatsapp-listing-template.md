# WhatsApp listing template (for dealers)

Send one message per car. Use one line per field, in this format:

```
key: value
```

Keys are not case-sensitive. Leave out a line if you do not know it. Missing required fields mean the car is not posted. We reply with the missing list.

---

## Template (copy, fill, send)

```
make: 
model: 
trim: 
year: 
km: 
price: 
color: 
interior: 
vin: 
stock: 
seller: 
phone: 
owner: 
insurance: 
notes: 
```

Then send photos as a separate WhatsApp image message (see "Photos" below).

---

## Required (must be filled)

| key | what to write | example | rule |
|---|---|---|---|
| make | brand | Maruti Suzuki | exact brand name |
| model | model name | Ciaz ZXI | exact model name |
| trim | dealer system id for the variant | 854 | must be a known id; if unknown, we ask |
| year | manufacturing year | 2020 | 4 digits |
| km | kilometers, full number | 58000 | write full number (not 58K) |
| price | buying price, full number | 500000 | write full number (not 5 lakh) |
| color | exterior color | White | one word or short name |
| vin | VIN | MA3ERLF1S00123456 | 17 characters |
| stock | stock number | D1234 | max 10 characters |

Also send interior color. If it is missing, we use Black, which may be wrong.

| key | what to write | example |
|---|---|---|
| interior | interior color | Black |

---

## Optional (helps the listing)

| key | what to write | example |
|---|---|---|
| seller | seller name | Rahul Sharma |
| phone | seller phone, 10 digits | 9876543210 |
| owner | owner count | 1st owner |
| insurance | insurance type | Comprehensive |
| notes | highlights, one line | Sunroof, ventilated seats, 6 airbags |

Anything else in the message is kept as notes for now (not as separate fields yet).

---

## Example (filled)

```
make: Kia
model: Seltos
trim: 
year: 2021
km: 58000
price: 1150000
color: Grey
interior: Black
vin: MALXXXXXXXXXXXXXX
stock: K58001
seller: Capital Cars
phone: 9999999999
owner: 1st owner
insurance: Comprehensive
notes: Sunroof, ventilated seats, auto adjustable seats, 6 airbags
```

Note: in this example, trim is empty. Kia is not in the dealer system yet, so the car will be held until the trim id is added.

---

## Photos

- Send 4 to 6 photos as separate WhatsApp images, in the same chat, right after the text.
- Order: front, rear, left side, right side, interior, dashboard.
- Blur number plates before sending (or tell us to blur them).
- Max 10 photos per car.
- Photos without text cannot be linked. Send the text message first.

---

## What happens after sending

1. We check all required fields.
2. If something is missing or wrong, we reply with the exact field name and what to fix.
3. If all is fine, we post the car, upload the photos, and reply with the stock number and listing link.
4. If the post fails, we tell you the reason. We do not post placeholder values.

---

## Do NOT send

- Price or km as text with "K", "lakh", or "approx". Use full numbers.
- Random or guessed VIN. Use the real VIN from the RC.
- Duplicate message for the same car. It creates a second listing.
