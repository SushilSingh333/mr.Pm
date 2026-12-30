# MrMoverPacker Partner App — API guide

**For:** the React Native (Android + iOS) developers building the partner app.
**API version:** v1 · **Last updated:** 26 Dec 2026

The partner app lets a packers-and-movers business ("partner") sign up, get verified, buy a
lead package, receive customer leads, work them, and get support. Everything the app needs
comes from this API. There is nothing else to call.

### What's new (23–26 Dec 2026)

**Must do before the next release:**

- **Cities from Google Maps (26 Dec):** wherever a partner picks a city (sign-up `city`,
  Profile `city` / `serviceCities`, buying a package, asking for leads), let them search
  **any city in India with Google Places**, not only our list. Send our city `id` when it is one
  of ours, else the Google place as `{ "name", "state", "placeId", "lat", "lng" }`. See
  "Cities from Google Maps" in 3.12. Packages for any city no longer refuse cities outside
  `/meta.cities`.
- **ID number before the first purchase, not at sign-up (26 Dec):** sign-up stays short.
  Before buying, a partner needs a **GST number** (the business name is the company name),
  **or** a **PAN**, **or** an **Aadhaar** number. `Partner.buying` and `GET /packages` →
  `buying` say if they can buy (`{ "ready": false, "missing": ["identity"] }`): show "Complete
  your profile to buy a package" **before** Buy. `POST /orders` without it → `409
profile-incomplete`. They also get a notification at sign-up and one reminder a day later
  (`type: "account"`, `data.screen: "profile"`), and a Home `profile` alert. See 3.1 and 3.4.
  Only the **last 4 Aadhaar digits** are kept (`Partner.aadhaarLast4`).

- **Email is required at sign-up** (`422` with `fields.email` without it). A 6-digit code is
  emailed at once → new **Verify your email** screen (`POST /me/email/verify`, Resend:
  `POST /me/email/send-code`). See 3.1 and 3.2.
- New **Forgot password** screens: `POST /auth/forgot-password` → `POST /auth/reset-password`
  (3.1).
- New Home alert type `email`; `Partner.emailVerified`; `missingKeys` may include
  `emailVerified`.

**Added for your requests:**

- `/meta.support` `{ phone, whatsapp }` (no token) and `/meta.privacyUrl` (3.12).
- `GET /leads` returns `counts` for every tab (3.5).
- A file type next to every file id: `mimeType`, `attachmentMimeType`, `proofMimeType`.
- `Order.payment.paidAmount` (whole rupees).
- Own error codes: `too-many-orders`, `too-many-tickets`, `too-many-lead-requests`,
  `feedback-sent-today`, `closed`, `already-verified`, `email-not-sent` (1.2).
- Feedback questions have `topic`; lead questions come only after the partner's first lead
  (3.9).
- `profileCompletion.missingKeys` (stable keys to translate) (3.2).
- Profile text limits, `422` instead of a server error (3.2); any account status can edit the
  profile; a rejected partner who re-sends documents goes back to review.

---

## 1. Basics

|                     |                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Base URL**        | `https://mrmoverpacker.com/api/partner/v1`                                                                                    |
| **Local / staging** | `http://<host>:3000/api/partner/v1`                                                                                           |
| **Format**          | JSON in, JSON out (`Content-Type: application/json`), except file uploads (multipart)                                         |
| **Auth**            | `Authorization: Bearer <token>` on every call except sign-up, sign-in and `/meta`                                             |
| **Times**           | ISO 8601 in UTC, e.g. `2026-12-15T08:30:00.000Z`. Show them in IST on screen. Dates without time (move date) are `YYYY-MM-DD` |
| **Money**           | Whole **rupees** (numbers), e.g. `5900` = ₹5,900                                                                              |
| **IDs**             | Numbers                                                                                                                       |

### 1.1 Response shape

Success:

```json
{ "data": { ... } }
```

Lists also carry paging:

```json
{ "data": [ ... ], "page": 1, "limit": 20, "total": 57 }
```

Error (always this shape, with a matching HTTP status):

```json
{
  "error": {
    "code": "validation",
    "message": "Please check the highlighted fields.",
    "fields": { "phone": "Enter a 10-digit mobile number." }
  }
}
```

Show `error.message` to the user as-is (it is written for them). When `error.fields` is there,
show each message under its input.

### 1.2 Error codes

| HTTP | `code`                                      | What the app should do                                               |
| ---- | ------------------------------------------- | -------------------------------------------------------------------- |
| 401  | `unauthorized`                              | Token missing/expired/revoked → delete the token, go to **Sign in**  |
| 403  | `account-suspended`                         | Account rejected or suspended → show the message + Support           |
| 403  | `account-pending`                           | Reserved: not sent today (unverified partners can use every screen)  |
| 403  | `forbidden`                                 | Not allowed                                                          |
| 404  | `not-found`                                 | Item gone (e.g. a lead taken back) → go back to the list             |
| 409  | `conflict`                                  | E.g. phone already registered, order not in the right state          |
| 409  | `package-not-available`                     | Package no longer sold for this partner → refresh packages           |
| 409  | `service-area-required`                     | The partner has no cities / kinds of move yet → show the picker      |
| 409  | `daily-minimum`                             | Pausing while a package with a daily minimum runs → show the message |
| 409  | `payments-not-ready`                        | Payment details are not set up yet → show the message (call support) |
| 409  | `report-window-closed` / `already-reported` | Bad-lead report not possible                                         |
| 409  | `too-many-orders`                           | 3 orders already waiting → pay or cancel one                         |
| 409  | `too-many-tickets`                          | 10 open tickets → wait for replies                                   |
| 409  | `too-many-lead-requests`                    | 3 open lead requests → we will call                                  |
| 409  | `feedback-sent-today`                       | Feedback already sent in the last 24 hours                           |
| 409  | `closed`                                    | The ticket, complaint or lead request is closed                      |
| 409  | `already-verified`                          | The email is already verified                                        |
| 409  | `profile-incomplete`                        | Buying needs an ID number → open Profile → Business details          |
| 503  | `email-not-sent`                            | Our email service failed → "Try again in a few minutes"              |
| 422  | `validation`                                | Show `fields` messages                                               |
| 423  | `locked`                                    | Too many wrong passwords → show message (try in 15 min)              |
| 429  | `rate-limited`                              | Too many requests → wait and retry                                   |
| 500  | `server`                                    | Show "Something went wrong" + retry                                  |

### 1.3 Limits

- 120 requests per minute per signed-in partner.
- Sign-in: 10 tries per phone (and 30 per network) per 15 min; 5 wrong passwords in a row lock
  the account for 15 min. Sign-up: 10 per network per hour.
- Uploads: one file per request, max **8 MB**, JPG/PNG/WEBP/HEIC or PDF.
- Lists: `limit` up to 50 (default 20).

---

## 2. Sign-in and the token

1. **Sign up** or **sign in** → the response has `token` and `expiresAt` (60 days).
2. Store the token in **secure storage** (`expo-secure-store` / Keychain / Keystore), never in
   AsyncStorage.
3. Send it on every call: `Authorization: Bearer <token>`.
4. On any `401`: delete the token and show Sign in.
5. Changing the password returns a **new token** (all other phones are signed out). Replace
   the stored one.

**Forgot password:** the Sign-in screen has _"Forgot password?"_ → `POST /auth/forgot-password`
(a code to their **verified** email) → `POST /auth/reset-password`. Partners without a verified
email call us (`/meta.support.phone`, no token needed). Staff set a new password from the CMS (Partners → the
partner → New password), which also signs out every phone.

### Account status (`partner.status`)

| Status         | Meaning                                      | App behaviour                                              |
| -------------- | -------------------------------------------- | ---------------------------------------------------------- |
| `pending`      | Signed up, documents not complete            | Show the documents checklist                               |
| `under-review` | All required documents sent; we are checking | Show "We are checking your documents"                      |
| `verified`     | Approved                                     | Full app: can receive leads once a package is active       |
| `suspended`    | Paused by us                                 | Show `statusMessage` + Support; leads/orders refused (403) |
| `rejected`     | Not approved                                 | Show `statusMessage`; they may fix the profile and re-send |

Partners can buy a package before they are verified; leads only flow once **verified** and
the package is **active**. `pending` and `under-review` partners can use **every** endpoint (no
`account-pending` today; `/leads` is simply empty). `suspended` and `rejected` partners get
`403 account-suspended` from packages, orders (buy, pay, cancel) and leads; everything else
(profile, documents, support, complaints, notifications, `/home`) still works. A `rejected`
partner who sends all required documents again goes back to `under-review`.

---

## 3. Endpoints

### 3.1 Auth

#### `POST /auth/signup`

```json
{
  "businessName": "Shree Packers & Movers",
  "ownerName": "Ramesh Kumar",
  "phone": "9876543210",
  "password": "at-least-8-chars",
  "email": "ramesh@example.com",
  "gstNumber": "29ABCDE1234F1Z5",
  "panNumber": null,
  "aadhaarNumber": null,
  "city": 12,
  "acceptAgreement": true,
  "referralCode": "MPK7Q2ZD"
}
```

**`email` is required.** `city` (a city id from `/meta`) and `referralCode` are optional.
Password: 8+ characters.

**ID number: optional at sign-up, needed before the first purchase.** Keep it off the sign-up
form (or as an optional step). Ask for it on Profile → Business details, with a choice: "I
have GST" or "I don't have GST".

- **With GST:** `gstNumber` (15 characters, e.g. `29ABCDE1234F1Z5`) and `businessName` as the
  company name. The PAN inside the GST number is filled in for them.
- **Without GST:** `panNumber` (e.g. `ABCDE1234F`) **or** `aadhaarNumber` (12 digits; spaces
  are fine).

Numbers are checked for their shape and check digit (GST and Aadhaar), so typing mistakes
come back as `422` with `fields.gstNumber`, `fields.panNumber` or `fields.aadhaarNumber`.
None given is fine at sign-up; buying is closed until one is added (see "Before buying" in
3.4). **We keep only the last 4 digits of an Aadhaar number** (Aadhaar rules); the partner
uploads the card itself as a document.
`acceptAgreement` must be `true`: show an "I accept the partner agreement" checkbox, with the
agreement as a link when `/meta.agreement.url` is set (it is `null` until that page is
published). Phone may be typed with `+91`, spaces or a leading 0.

→ `201` `{ "data": { "token": "...", "expiresAt": "...", "partner": Partner, "emailCodeSent": true } }`
→ `409 conflict` if the phone is already registered (`fields.phone`).

**After sign-up, show "Verify your email":** we have just emailed a 6-digit code to their
address (`emailCodeSent`; `false` only if our email service failed: offer **Resend code**).
They type it → `POST /me/email/verify`. They may skip it and verify later from Home (the
`email` alert) or Profile, but without a verified email they cannot reset a forgotten password
themselves.
→ `422` with `fields.referralCode` if the code does not exist (ask them to check it or leave it
empty). Show the referral code box only when `/meta.features.referrals` is `true`.

#### `GET /auth/referral-code/:code` (no token)

Check a referral code while it is typed on the sign-up screen (any case, spaces ignored).
Codes are always **8 characters: `MP` + 6** from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no 0/O,
1/I/L). Check once 8 characters are typed.

→ `200` `{ "data": { "valid": true, "businessName": "Shree Packers & Movers" } }` → show
"Referred by Shree Packers & Movers". → `404 not-found` → "This code is not valid".

#### `POST /auth/login`

```json
{ "phone": "9876543210", "password": "..." }
```

→ `200` `{ "data": { "token", "expiresAt", "partner": Partner } }`
→ `401 unauthorized` wrong phone or password (same message for an unknown phone), `423 locked`,
`429` too many tries.

#### `POST /auth/logout`

```json
{ "pushToken": "ExponentPushToken[xxxx]", "everywhere": false }
```

Both optional. Send this phone's push token so it stops receiving this partner's alerts.
`everywhere: true` signs out every phone. Then delete the stored token.

#### `POST /auth/password`

```json
{ "currentPassword": "...", "newPassword": "..." }
```

→ `200` `{ "data": { "token", "expiresAt", "passwordChanged": true } }` — store the new token.
Wrong current password → `422` with `fields.currentPassword`.

#### `POST /auth/forgot-password` (no token) — "Forgot password?"

```json
{ "phone": "9876543210" }
```

→ `200` `{ "data": { "sent": true, "message": "If this number has an account with a verified email, we have emailed it a 6-digit code. Check your inbox and spam.", "expiresInMinutes": 15 } }`

The answer is **the same for every number** (so nobody can test who is a partner). The code
only goes to a **verified** email. Show the message, then the "Enter code + new password"
screen, with a line: "No email? Call us" (`/meta.support.phone`).

#### `POST /auth/reset-password` (no token)

```json
{ "phone": "9876543210", "code": "482913", "password": "new-password" }
```

→ `200` `{ "data": { "token", "expiresAt", "partner": Partner } }` — they are **signed in**
(store the token). Every other phone is signed out, a locked account is unlocked, and we email
them "Your password was changed".
→ `422`: `fields.code` ("Wrong code. 4 tries left." / "Too many wrong tries. Ask for a new
code." / "This code has expired. Ask for a new one."), `fields.password`, `fields.phone`.
A code works once, for 15 minutes, 5 tries.

---

### 3.2 Profile & documents

#### `GET /me` → `Partner`

```json
{
  "id": 7,
  "businessName": "Shree Packers & Movers",
  "ownerName": "Ramesh Kumar",
  "phone": "9876543210",
  "email": "ramesh@example.com",
  "emailVerified": true,
  "address": "Sector 62, Noida",
  "city": { "id": 12, "name": "Noida" },
  "serviceCities": [{ "id": 12, "name": "Noida" }],
  "moveKinds": ["local-household", "intercity-household"],
  "about": null,
  "yearsInBusiness": 8,
  "teamSize": 15,
  "gstNumber": null,
  "panNumber": "ABCDE1234F",
  "aadhaarLast4": "0124",
  "status": "under-review",
  "statusMessage": null,
  "paused": false,
  "dailyLeadCap": null,
  "dailyLeadMin": 5,
  "canPause": false,
  "buying": { "ready": true, "missing": [] },
  "relationshipManager": { "name": "Sanjay Kumar", "phone": "9xxxxxxxxx", "email": "..." },
  "profileCompletion": {
    "percent": 80,
    "missing": ["Email", "PAN card"],
    "missingKeys": ["email", "pan"]
  },
  "photo": { "fileId": 88, "mimeType": "image/jpeg" },
  "createdAt": "2026-12-15T07:00:00.000Z"
}
```

`profileCompletion` drives the progress ring on Profile. `missing` is English text;
**`missingKeys` are stable keys to translate**: the profile fields `businessName`, `ownerName`,
`email`, `emailVerified`, `identity` (no GST, PAN or Aadhaar number), `address`, `city`,
`serviceCities`, `moveKinds`, and the required document kinds
`aadhaar`, `pan`, `bank-proof`. `relationshipManager` may be `null`. `photo` is `null` until
they add one; show initials then.

#### `PATCH /me`

Send only what changed. Editable: `businessName`, `ownerName`, `email`, `address`, `about`,
`gstNumber`, `panNumber`, `aadhaarNumber` (stored as `aadhaarLast4`), `yearsInBusiness`, `teamSize`, `city` (id), `serviceCities` (array
of city ids), `moveKinds` (array of values from `/meta.moveKinds`), `paused` (boolean: stop
new leads, e.g. on holiday), `dailyLeadCap` (number or `null`).

**ID numbers:** checked as at sign-up. A partner who has one cannot remove their last one
(`422` with `fields.identity`). Show Aadhaar as `XXXX XXXX` + `aadhaarLast4`.

**Email:** it cannot be removed (`422` with `fields.email`). Changing it makes
`emailVerified` `false` and **emails a code to the new address straight away**: show the
"Verify your email" screen. A code only works for the address it was sent to, so a code sent
to an earlier address stops working.

Longest text accepted (also at sign-up): `businessName` 100, `ownerName` 100, `email` 254,
`address` 500, `about` 1000, `gstNumber` 20, `panNumber` 20 characters. Longer → `422` with
the field in `fields`. Any account status may edit the profile (a `rejected` partner fixes what
we asked for, then sends documents again).

**`serviceCities` and `moveKinds` decide which packages the app offers them** (the leads
themselves follow the packages they buy). Ask for them during onboarding. → `200` updated `Partner`.

**Daily minimum.** `dailyLeadMin` is how many leads a day their running packages promise (each
package's minimum, added up, never more than the leads left; `0` = none). While it is above 0:

- `paused: true` → `409 daily-minimum` (show the message; `canPause` is `false`, so hide or
  disable the "Pause leads" switch and say "Your package gives you at least 5 leads a day").
- `dailyLeadCap` below it → `422` with `fields.dailyLeadCap` ("At least 5 a day while your
  package runs."). `null` (no limit) is always fine.
- Only our team can pause them (from the CMS). When a package with a minimum is approved,
  paused leads are switched back on (they get an `account` push).

#### `POST /me/email/verify`

```json
{ "code": "482913" }
```

→ `200` updated `Partner` (`emailVerified: true`). `422` with `fields.code`: "Wrong code. 4 tries
left." / "Too many wrong tries. Ask for a new code." / "This code has expired. Ask for a new
one." A code works for 15 minutes, 5 tries.

#### `POST /me/email/send-code` — "Resend code"

No body. → `200` `{ "data": { "sent": true, "to": "ra****@gmail.com", "expiresInMinutes": 15, "resendAfterSeconds": 60 } }`.
A new code replaces the old one. `429 rate-limited` within 60 seconds of the last code (show a
60-second countdown on the button), `409 already-verified`, `422` with `fields.email` when they
have no email, `503 email-not-sent` if our email service failed (try again later).

#### `GET /me/documents`

```json
{
  "data": {
    "documents": [
      {
        "kind": "aadhaar",
        "label": "Aadhaar card",
        "required": true,
        "status": "approved",
        "reviewNote": null,
        "fileId": 31,
        "mimeType": "image/jpeg",
        "uploadedAt": "..."
      },
      {
        "kind": "pan",
        "label": "PAN card",
        "required": true,
        "status": "rejected",
        "reviewNote": "Photo is blurred",
        "fileId": 32,
        "mimeType": "application/pdf",
        "uploadedAt": "..."
      },
      {
        "kind": "gst",
        "label": "GST certificate",
        "required": false,
        "status": "missing",
        "reviewNote": null,
        "fileId": null,
        "mimeType": null,
        "uploadedAt": null
      }
    ],
    "allRequiredSubmitted": false
  }
}
```

Kinds: `aadhaar`, `pan`, `bank-proof` (required); `gst`, `business-proof`, `photo` (optional).
Use the list in `/meta.documentKinds`. A business logo can be uploaded too (`kind: "logo"`);
it is not part of this checklist.

Document `status`: `missing` · `submitted` (waiting) · `approved` · `rejected` (show
`reviewNote`, let them upload again). Uploading again replaces what the checklist shows.

#### `POST /me/documents` (multipart upload)

Form fields: `file` (the image/PDF) and the document kind, sent **either** as
`_payload` = `{"kind":"pan"}` **or** in the URL: `POST /me/documents?kind=pan`.

```ts
const form = new FormData();
form.append('file', { uri: photo.uri, name: 'pan.jpg', type: 'image/jpeg' } as any);
form.append('_payload', JSON.stringify({ kind: 'pan' }));
await fetch(`${API}/me/documents`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` }, // do NOT set Content-Type yourself
  body: form,
});
```

→ `201` `{ "data": { "fileId", "documents", "allRequiredSubmitted" } }`. When all required
documents are in, the account moves to `under-review` automatically (also from `rejected`:
sending documents again asks us to review again).

**File types.** Every file id comes with its type, so the app knows whether to show an image
or a PDF: `mimeType` next to `fileId`, `attachmentMimeType` next to `attachmentFileId`,
`proofMimeType` next to `proofFileId` (e.g. `image/jpeg`, `image/png`, `application/pdf`).

#### `POST /me/photo` (multipart) — profile photo

Form field `file`: a photo (JPG, PNG, WEBP, HEIC; max 8 MB; no PDF). Replaces any earlier
photo (the old file is deleted). → `201` updated `Partner`. **Every new photo gets a new
`photo.fileId`**, so caching images by URL is safe. Crop it square in the app before sending.

#### `DELETE /me/photo`

Removes the photo. → `200` updated `Partner` (`photo: null`).

#### `GET /files/:id`

Downloads one of the partner's own files (the raw image/PDF, not JSON). Send the token header.
Use it to show the profile photo, a document thumbnail, or a payment screenshot. React Native's
`Image` can send the header:

```tsx
<Image
  source={{
    uri: `${API}/files/${partner.photo.fileId}`,
    headers: { Authorization: `Bearer ${token}` },
  }}
/>
```

---

### 3.3 Home

#### `GET /home`

```json
{
  "data": {
    "partner": { "id": 7, "businessName": "...", "ownerName": "...", "status": "verified" },
    "profileCompletion": { "percent": 100, "missing": [] },
    "packages": [Order],
    "leads": {
      "new": 2,
      "dueToday": 3,
      "thisMonth": 18,
      "wonThisMonth": 4,
      "today": 3,
      "todayMinimum": 5
    },
    "unreadNotifications": 5,
    "pendingOrders": 0,
    "complaintsToAnswer": 1,
    "alerts": [
      { "type": "package-ending", "message": "Local Household 50 ends in 5 days." }
    ],
    "relationshipManager": { "name": "...", "phone": "...", "email": "..." }
  }
}
```

`leads.new` = leads in stage `new` (not called or updated yet; opening a lead does not change
its stage). `leads.today` = leads received today (IST); `leads.todayMinimum` = what their
packages promise a day (0 = none). Show "Today: 3 of at least 5" when it is above 0.

`packages` = active (and used-up) packages, soonest ending first. `alerts[].type` (final list):
`complaint` (always first: open Complaints), `documents`, `review`, `account`, `profile`,
`email` (add or verify their email: open the "Verify your email" screen), `package`,
`package-ending`, `paused` — use it to pick an icon and where tapping goes. Treat
an unknown type as a plain message. Orders waiting for payment are not in `alerts`; use
`pendingOrders` for that card.

---

### 3.4 Packages & orders (buying)

**The buying flow (agreed 15 Dec 2026):**

1. `GET /packages` → partner picks one.
2. `POST /orders` → order `awaiting-payment` with `payWith` (amount, UPI ID, UPI link, QR image, bank details, reference).
3. The app shows the QR / "Pay with UPI" button (open `payWith.upiLink`) / bank details.
4. Partner pays, then enters the **UTR** and attaches the **screenshot** → `POST /orders/:id/payment` → `payment-submitted`.
5. Our team checks the bank and approves → order `active` (push notification `payment-approved`). Or rejects with a reason (`payment-rejected`) → partner can send proof again.

#### `GET /packages` → `Package[]`

**Before buying:** the response also says whether this partner can buy yet:

```json
{ "data": [Package], "buying": { "ready": false, "missing": ["identity"] } }
```

When `ready` is `false`, show a card above the packages: "Complete your profile to buy a
package: add your GST number (with company name), or your PAN or Aadhaar number", with a
button to Profile → Business details, and disable Buy. (`missing` uses the same keys as
`profileCompletion.missingKeys`; today only `identity`.) `POST /orders` without it →
`409 profile-incomplete` with `fields.identity`. The same is on the Partner as
`Partner.buying`.

```json
{
  "id": 3,
  "name": "Starter 60",
  "tier": "starter",
  "description": "60 leads in the cities you choose",
  "cities": [],
  "anyCity": true,
  "maxCities": 3,
  "moveKinds": [
    "local-household",
    "intercity-household",
    "office",
    "vehicle",
    "labour-only",
    "single-item",
    "international"
  ],
  "anyMoveKind": true,
  "leadCount": 60,
  "validityDays": 60,
  "price": 6000,
  "gstRate": 18,
  "gstAmount": 1080,
  "total": 7080,
  "priceIncludesGst": false,
  "pricePerLead": 118,
  "maxPerDay": null,
  "dailyLeadMin": 5,
  "badLeadAllowancePct": 15,
  "highlights": ["Each lead shared with at most 2 movers"]
}
```

**The partner picks their cities and kinds of move when buying** (several of each):

- **Cities:** when `anyCity` is `true`, the partner may pick **any city** (Google Places
  search, see 3.12); otherwise only the package's `cities`. At most `maxCities` (`null` = no
  limit). Show the picked cities as chips.
- **Kinds of move:** offer `moveKinds` (labels from `/meta.moveKinds`), multi-select.
- If a list has exactly one option, pre-select it.

Money: `total` is what they pay, GST included. `price` is before GST and `gstAmount` the GST
(usually GST is added on top: ₹6,000 + ₹1,080 = ₹7,080; when `priceIncludesGst` is `true` our
team typed a final price with GST inside it). `pricePerLead` = `total` ÷ leads, GST included
(₹7,080 ÷ 60 = ₹118). Show the card as **60 leads · ₹7,080** (`total`), "₹6,000 + ₹1,080 GST",
"₹118 per lead".

`dailyLeadMin` (or `null`) = the package gives at least this many leads a day while it runs,
when enough enquiries come in for the picked cities and kinds. Show it on the card ("At least 5
leads a day") and before buying: while it runs, the partner cannot pause leads or set a lower
daily limit. `maxPerDay` (or `null`) is the most a day; a minimum is never above it.

Packages are shown when they match the partner's profile cities/kinds (or have no list).

#### `GET /packages/:id` → `Package`

#### `POST /orders`

```json
{
  "packageId": 3,
  "cities": [12, 9],
  "moveKinds": ["local-household", "office"]
}
```

**Where the picks come from:**

1. `cities` / `moveKinds` sent with the order (ids like `12`, or names like `"Noida"` /
   `"Home move, local"`; an array or a comma-separated string). Best: send them.
2. If not sent: the partner's profile (`serviceCities` / `moveKinds` from `PATCH /me`),
   limited to what the package offers.
3. If the package offers only one option, it is filled in.

The partner's leads come from exactly these cities and kinds of move, and their profile is
updated to include them.

Refusals:

- `409 payments-not-ready`: our payment details are not set up yet (`/meta.features.payments`
  is `false`; show "Buying opens soon, call us" instead of the Buy button).
- `409 service-area-required`: nothing sent and the profile has no cities or no kinds → show
  the city / kind picker (`fields` says which is missing).
- `409 package-not-available`: their area is set but this package covers none of it.
- `422 validation`: what was picked is wrong, e.g. more cities than `maxCities`
  (`fields.cities`: "This package covers up to 3 cities. Pick which ones.").

In `service-area-required` and `validation`, the `fields` keys are **`cities`** and
**`moveKinds`** (never `serviceCities`).

→ `201` `Order` (below; its `cities` and `moveKinds` are what they picked). At most 3 orders
can be waiting (unpaid or payment being checked) at a time (`409 too-many-orders`).

#### `GET /orders?status=active,exhausted&page=1` → `Order[]`

`status` filter is optional (comma-separated).

#### `GET /orders/:id` → `Order`

```json
{
  "id": 41,
  "orderNumber": "MPP-20261215-K3J9Q",
  "status": "active",
  "statusLabel": "Active",
  "packageId": 3,
  "packageName": "Local Household 50",
  "moveKinds": ["local-household"],
  "cities": [{ "id": 12, "name": "Noida" }],
  "leadCount": 50,
  "validityDays": 60,
  "price": 6000,
  "gstRate": 18,
  "gstAmount": 1080,
  "total": 7080,
  "leads": { "total": 50, "delivered": 12, "credited": 1, "left": 39 },
  "startsAt": "2026-12-15T09:00:00.000Z",
  "endsAt": "2027-02-13T09:00:00.000Z",
  "daysLeft": 60,
  "payment": {
    "method": "upi",
    "utr": "412345678901",
    "paidAmount": 7080,
    "proofFileId": 77,
    "proofMimeType": "image/jpeg",
    "submittedAt": "..."
  },
  "rejectionNote": null,
  "createdAt": "...",
  "payWith": {
    "amount": 7080,
    "payeeName": "MrMoverPacker",
    "upiId": "mrmoverpacker@okaxis",
    "upiLink": "upi://pay?pa=...&pn=...&am=7080.00&cu=INR&tn=MPP-20261215-K3J9Q",
    "qrImageUrl": "https://res.cloudinary.com/.../qr.png",
    "bankDetails": "A/c name ..., A/c no ..., IFSC ...",
    "instructions": "Pay the exact amount, then send the UTR...",
    "reference": "MPP-20261215-K3J9Q"
  }
}
```

`payWith` is only present while the order is `awaiting-payment` or `rejected`.
`payWith.qrImageUrl` is a **full public URL** (no token needed). `leads.left` = what the
partner can still receive. A credited bad lead adds one back.

**Order `status`:** `awaiting-payment` → `payment-submitted` → `active` → `exhausted` (all
leads used) / `expired` (past `endsAt`). Also `rejected` (payment not confirmed; show
`rejectionNote`, allow re-sending proof) and `cancelled`. Unpaid orders are cancelled after
a few days.

#### `POST /orders/:id/payment` (multipart)

Fields: `file` (screenshot, optional but strongly encouraged) and in `_payload` (or the URL):
`utr` (required, 6–40 characters, the bank/UPI reference), `method` (`upi` | `bank-transfer` |
`cash` | `other`, default `upi`), `paidAmount` (optional, **whole rupees**, rounded if not;
defaults to the order total).
Without a screenshot a plain JSON body works too.

```ts
form.append('file', { uri, name: 'payment.jpg', type: 'image/jpeg' } as any);
form.append('_payload', JSON.stringify({ utr: '412345678901', method: 'upi' }));
```

→ `200` `Order` (`payment-submitted`). Allowed when `awaiting-payment` or `rejected`.

#### `POST /orders/:id/cancel` → `200` `Order` (only `awaiting-payment`)

---

### 3.5 Leads

The `id` of a lead in the app is the partner's **own copy** of it. A lead is shared with **at
most 2 partners**; `sharedWithPartners` says 1 or 2 (never who the other is).

#### `GET /leads?stage=new,contacted&q=sharma&due=today&page=1` → `LeadSummary[]`

All parameters optional:

- `stage` — comma-separated stages (below). Tabs: **New** (`new`), **Follow-up**
  (`follow-up,scheduled`), **Quoted** (`quoted`), **Won** (`won`), **Lost** (`lost`), **All** (none).
- `due=today` — follow-ups, surveys and quotes due today or overdue, soonest first (the same
  leads as Home's `leads.dueToday`).
- `q` — search by customer name, phone, from or to.

```json
{
  "id": 905,
  "receivedAt": "2026-12-15T08:31:02.000Z",
  "stage": "new",
  "dueAt": null,
  "quoteAmount": null,
  "viewed": false,
  "customer": { "name": "Aashish", "phone": "9876500000" },
  "move": {
    "service": "Home Shifting",
    "moveKind": "local-household",
    "from": "Sector 62, Noida",
    "to": "Indirapuram, Ghaziabad",
    "pickupCity": { "id": 12, "name": "Noida" },
    "dropCity": { "id": 9, "name": "Ghaziabad" },
    "moveDate": "2026-12-20"
  }
}
```

Show unviewed leads in bold. Newest first.

The list response also has **`counts`** for every tab, for the same `q` and `due` (whatever
`stage` is open): `all` plus one per stage. Add stages up for a tab that covers several
(Follow-up = `follow-up` + `scheduled`).

```json
{
  "data": [LeadSummary],
  "page": 1,
  "limit": 20,
  "total": 4,
  "counts": {
    "all": 23,
    "new": 4,
    "contacted": 3,
    "not-reachable": 1,
    "follow-up": 5,
    "quoted": 3,
    "scheduled": 1,
    "won": 4,
    "lost": 2
  }
}
```

#### `GET /leads/:id` → `LeadDetail` (marks it viewed)

```json
{
  "...all LeadSummary fields...": "",
  "customer": { "name": "Aashish", "phone": "9876500000", "email": "a@example.com" },
  "move": {
    "...": "",
    "size": "2 BHK",
    "distanceKm": 14,
    "customerNote": "Lift available, 4th floor"
  },
  "sharedWithPartners": 2,
  "lostReason": null,
  "notes": [{ "body": "Call after 6 pm", "at": "..." }],
  "...": "notes come OLDEST first: reverse them to show the newest on top",
  "contact": { "count": 1, "firstAt": "..." },
  "badLead": null,
  "canReportUntil": "2026-12-17T08:31:02.000Z"
}
```

`badLead` (after a report): `{ reason, note, decision: "pending"|"credited"|"rejected", decisionNote, reportedAt, decidedAt }`.
`canReportUntil` is `null` when the report window has passed or it was already reported.

#### `PATCH /leads/:id` — move it along the pipeline

```json
{ "stage": "follow-up", "dueAt": "2026-12-16T12:30:00.000Z" }
{ "stage": "quoted", "quoteAmount": 8500 }
{ "stage": "scheduled", "dueAt": "2026-12-18T04:30:00.000Z" }
{ "stage": "lost", "lostReason": "price" }
```

Rules (else `422` with `fields`): `follow-up` and `scheduled` need `dueAt`; `quoted` needs
`quoteAmount`; `lost` needs `lostReason`. → `200` `LeadDetail`.

- **Any stage can follow any stage**, including reopening a `won` or `lost` lead (partners fix
  mistakes).
- **`dueAt` is kept** when the lead moves to a stage without a date (send `dueAt: null` to
  clear it). It only counts for "due today" in `follow-up`, `scheduled` and `quoted`.
- `quoteAmount`: whole rupees, more than 0.

**Stages:** `new` · `contacted` · `not-reachable` · `follow-up` · `quoted` · `scheduled` (survey/move) · `won` · `lost`.

#### `POST /leads/:id/contact` — call this when the partner taps Call or WhatsApp

```json
{}
```

Records a contact attempt (moves `new` → `contacted`). Call it on every tap; the server counts
**at most one attempt every 15 minutes** (`contact.count`), so quick repeated taps count once.
Three counted attempts (so spread over at least 30 minutes) make a "wrong number" report
credit automatically. Then open the dialler (`tel:`) or WhatsApp (`https://wa.me/91<phone>`).

#### `POST /leads/:id/notes`

```json
{ "body": "Customer wants Sunday morning" }
```

Up to 2000 characters. → `201` `LeadDetail`.

#### `POST /leads/:id/report` — "Report a problem with this lead"

```json
{ "reason": "wrong-number", "note": "Switched off, tried 3 times" }
```

`reason` from `/meta.badLeadReasons`. `note` (5+ characters) is required except for
`wrong-number` and `duplicate`; for those two any note is accepted, even a short one. Notes
over 1000 characters are cut to 1000. Allowed once per lead, within `badLeadReportHours` (default 48) of receiving it.
Clear cases are **credited at once** (the lead goes back to the package): a duplicate of a
customer they already got, or a wrong number after 3 counted call attempts — within the
package's bad-lead allowance (`badLeadAllowancePct`). Everything else is reviewed by our team
and the partner gets a `bad-lead-decided` notification. → `201` `LeadDetail`.

---

### 3.6 Notifications & push

#### `GET /notifications?unread=true&page=1`

```json
{
  "data": [
    {
      "id": 301,
      "type": "new-lead",
      "title": "New lead: Home Shifting",
      "body": "Sector 62 to Indirapuram · 20 Dec",
      "data": { "leadId": 905 },
      "read": false,
      "createdAt": "..."
    }
  ],
  "page": 1,
  "limit": 20,
  "total": 33,
  "unread": 5
}
```

**Types and where tapping goes:**

| `type`                                  | `data`          | Open                          |
| --------------------------------------- | --------------- | ----------------------------- |
| `new-lead`                              | `leadId`        | Lead detail                   |
| `lead-taken-back`                       | `leadId`        | Leads list (the lead is gone) |
| `bad-lead-decided`                      | `leadId`        | Lead detail                   |
| `payment-approved` / `payment-rejected` | `orderId`       | Order detail                  |
| `package-ending` / `package-ended`      | `orderId`       | Packages (renew)              |
| `ticket-reply`                          | `ticketId`      | Ticket chat                   |
| `documents`                             | —               | Documents                     |
| `complaint` / `complaint-update`        | `complaintId`   | Complaint detail              |
| `referral`                              | —               | Refer a friend                |
| `lead-request`                          | `leadRequestId` | Lead requests                 |
| `account`                               | —               | Profile / Home                |

#### `POST /notifications/read`

```json
{ "ids": [301, 302] }
```

or `{ "all": true }` → `{ "data": { "marked": 2 } }`

#### Push notifications (Expo)

The backend sends push through **Expo's push service** (works for Android and iOS).

1. Use `expo-notifications`. Ask permission after sign-in.
2. On Android create a channel with id **`leads`** (importance HIGH, sound on) — the backend sends `channelId: "leads"`.
3. Get the token: `(await Notifications.getExpoPushTokenAsync({ projectId })).data` → looks like `ExponentPushToken[xxxx]`.
4. Register it (after every sign-in and app start; tokens can change):

```json
POST /devices
{ "token": "ExponentPushToken[xxxx]", "platform": "expo", "deviceName": "Redmi Note 12", "appVersion": "1.0.0" }
```

5. On sign-out: `POST /auth/logout` with `pushToken`, or `POST /devices/remove` `{ "token": "..." }`.
6. Every push carries `data.type` plus the ids above (`leadId`, `orderId`, `ticketId`) and `data.notificationId` — handle taps (app open or closed) by routing on `data.type`, then mark it read.

A phone belongs to one partner: registering it under another sign-in moves it.

---

### 3.7 Support

#### `GET /support`

```json
{
  "data": {
    "relationshipManager": { "name": "Sanjay Kumar", "phone": "9xxxxxxxxx", "email": "..." },
    "phone": "+91 ...",
    "whatsapp": "+91 ...",
    "email": "support@mrmoverpacker.com",
    "hours": "Mon–Sat, 9 AM – 8 PM",
    "ticketCategories": [{ "value": "payment", "label": "Payment" }]
  }
}
```

Help & Support screen: RM card with **Call**, plus Call us / WhatsApp / Email, plus **Raise a
ticket** and **My tickets**.

#### `GET /tickets?page=1` → `TicketSummary[]`

```json
{
  "id": 12,
  "subject": "Payment not reflected",
  "category": "payment",
  "status": "in-progress",
  "statusLabel": "In progress",
  "lastMessageAt": "...",
  "lastFromStaff": true,
  "createdAt": "..."
}
```

Show a dot when `lastFromStaff` is true (a reply is waiting).

#### `POST /tickets`

```json
{
  "category": "payment",
  "subject": "Payment not reflected",
  "message": "I paid at 2 pm, UTR 41234...",
  "relatedOrderId": 41,
  "relatedLeadId": null
}
```

→ `201` `Ticket`. Subject 3–150 characters, message 5–4000. `relatedOrderId` / `relatedLeadId`
are optional (open the ticket from an order or lead screen and pass it). At most 10 open
tickets per partner (`409 too-many-tickets`). Replies: 1–4000 characters.

#### `GET /tickets/:id` → `Ticket`

```json
{
  "...TicketSummary": "",
  "relatedOrderId": 41,
  "relatedLeadId": null,
  "messages": [
    {
      "from": "partner",
      "authorName": null,
      "body": "I paid at 2 pm...",
      "attachmentFileId": null,
      "attachmentMimeType": null,
      "at": "..."
    },
    {
      "from": "staff",
      "authorName": "Sanjay Kumar",
      "body": "Received, approving now.",
      "attachmentFileId": null,
      "attachmentMimeType": null,
      "at": "..."
    }
  ]
}
```

#### `POST /tickets/:id/messages`

```json
{ "body": "Thank you" }
```

→ `201` `Ticket`. Replying to a `resolved` or `waiting-on-partner` ticket re-opens it.

Ticket statuses: `open` · `in-progress` · `waiting-on-partner` · `resolved` · `closed`
(closed: `409 closed`, start a new ticket). Attachments in tickets come only from our staff for
now (`attachmentFileId` + `attachmentMimeType`, download with `GET /files/:id`).

---

### 3.8 Customer complaints

When a customer complains to us about a partner (no-show, late, damage, overcharging...), our
team records it. The partner gets a `complaint` push, reads it here and gives their side. Our
team then closes it as **Resolved** or **Not upheld** with an outcome the partner sees
(`complaint-update` push). Partners cannot open complaints themselves (that is Support).

#### `GET /complaints?status=open&page=1` → `ComplaintSummary[]`

```json
{
  "data": [
    {
      "id": 21,
      "summary": "Came 3 hours late for the survey",
      "category": "late",
      "categoryLabel": "Late for survey or move",
      "status": "open",
      "statusLabel": "Waiting for your reply",
      "needsReply": true,
      "customerName": "Aashish",
      "leadId": 905,
      "replyBy": "2026-12-17T09:00:00.000Z",
      "createdAt": "...",
      "updatedAt": "..."
    }
  ],
  "page": 1,
  "limit": 20,
  "total": 3,
  "needsReply": 1
}
```

`status` filter optional, comma-separated (the **Closed** tab: `?status=resolved,dismissed`;
an unknown status matches nothing). Statuses: `open` (waiting for the partner: highlight it, show
`replyBy` as a deadline) · `partner-replied` · `resolved` · `dismissed` ("Not upheld").
`leadId` (may be `null`) opens the lead with `GET /leads/:id`. Use `needsReply` for a badge.

#### `GET /complaints/:id` → `Complaint`

```json
{
  "...ComplaintSummary": "",
  "details": "The customer says the team came at 2 pm instead of 11 am and did not call.",
  "messages": [
    {
      "from": "partner",
      "authorName": null,
      "body": "Our truck was stuck...",
      "attachmentFileId": 120,
      "attachmentMimeType": "image/jpeg",
      "at": "..."
    },
    {
      "from": "staff",
      "authorName": "Sanjay Kumar",
      "body": "Did you call the customer?",
      "attachmentFileId": null,
      "attachmentMimeType": null,
      "at": "..."
    }
  ],
  "resolution": "The customer accepted the apology.",
  "resolvedAt": "..."
}
```

`resolution` is set only once it is closed. Show it as the outcome at the top.

#### `POST /complaints/:id/reply` (JSON or multipart)

```json
{ "body": "Our truck was stuck in traffic; we called the customer at 10:30." }
```

5–4000 characters. To add a photo (e.g. proof), send multipart: `file` + `_payload` =
`{"body":"..."}`. → `201` `Complaint` (status `partner-replied`). Closed → `409 closed`.

---

### 3.9 App feedback

#### `GET /feedback/form`

```json
{
  "data": {
    "ratingQuestion": "How would you rate the app?",
    "questions": [
      {
        "id": "6760a1...",
        "question": "Are the lead details correct and genuine?",
        "type": "yes-no",
        "required": true,
        "topic": "leads"
      },
      {
        "id": "6760a2...",
        "question": "What should we improve?",
        "type": "text",
        "required": false,
        "topic": "app"
      }
    ],
    "commentLabel": "Anything else you want to tell us?",
    "lastSentAt": null,
    "canSend": true
  }
}
```

Our team edits the questions in the CMS, so build the form from this list. `type`: `yes-no`
(two buttons), `rating` (1–5 stars) or `text`. When `canSend` is `false` (sent in the last 24
hours) show "Thanks, you sent feedback on <lastSentAt>".

**Questions about leads wait for the first lead.** `topic` is `leads` for questions about leads,
customers or quotes, else `app`. A partner who has never had a lead gets **only the `app`
questions** (the server leaves the others out and does not require them), so the app just
shows what comes back.

#### `POST /feedback`

```json
{
  "rating": 4,
  "answers": { "6760a1...": "yes", "6760a2...": "Faster payment approval" },
  "comment": "Good app",
  "appVersion": "1.0.0",
  "platform": "android"
}
```

`rating` 1–5 is required; `answers` is keyed by question `id` (`"yes"`/`"no"`, a number 1–5,
or text). Missing required answers → `422` with `fields["answers.<id>"]`. → `201`
`{ "data": { "thanks": true, "message": "..." } }`. Once a day → `409 feedback-sent-today`.

---

### 3.10 Refer a friend

Show this menu item only when `/meta.features.referrals` is `true`.

#### `GET /referrals`

```json
{
  "data": {
    "enabled": true,
    "code": "MPK7Q2ZD",
    "link": "https://play.google.com/store/apps/details?id=...",
    "shareMessage": "I get customer enquiries for my packers and movers business from MrMoverPacker. Join with my code MPK7Q2ZD and start getting leads: https://play.google.com/...",
    "rewardLeads": 5,
    "welcomeLeads": 0,
    "headline": "Get 5 free leads",
    "subline": "for every mover who joins with your code and buys their first package",
    "steps": [
      "Share your code...",
      "They sign up...",
      "When their first package payment is confirmed..."
    ],
    "terms": "The reward is given once...",
    "stats": { "joined": 3, "rewarded": 1, "pending": 2, "leadsEarned": 5 },
    "history": [
      {
        "id": 4,
        "businessName": "Test Movers 4",
        "joinedAt": "...",
        "status": "rewarded",
        "statusLabel": "Rewarded",
        "rewardLeads": 5,
        "rewardedAt": "..."
      }
    ]
  }
}
```

Screen: `headline` + `subline`, the code in a big box with **Copy**, a **Share** button
(`Share.share({ message: shareMessage })` from react-native), the three `steps`, a "Terms"
link showing `terms`, and the history list with `stats` on top.

How the reward works (all automatic): the new mover signs up with the code → when their
**first package payment is approved**, the referrer gets `rewardLeads` free leads added to their
running package (or their next one if none is running), and the new mover gets `welcomeLeads`
on that first package. Both get a `referral` push. History `status`: `joined` (no package
yet) · `reward-pending` (earned, waiting for a package) · `rewarded` · `rejected` (not rewarded).

---

### 3.11 Ask for more leads

A partner who wants more leads, or leads in a city they have no package for, asks here. Our
team sees it on their Partner desk (with an alert), calls back, and can reply in the app.
Their requests also tell us where partners want leads.

#### `POST /lead-requests`

```json
{
  "cities": [12, 9],
  "moveKinds": ["local-household"],
  "leadsPerWeek": 15,
  "note": "We have two extra trucks this month."
}
```

`cities` (1–10 city ids from `/meta.cities`) is required; `moveKinds`, `leadsPerWeek` (1–1000)
and `note` (up to 1000 characters, else `422`) are optional. At most 3 open requests →
`409 too-many-lead-requests`.

→ `201`

```json
{
  "data": {
    "id": 5,
    "cities": [{ "id": 12, "name": "Noida" }],
    "moveKinds": ["local-household"],
    "leadsPerWeek": 15,
    "note": "...",
    "status": "new",
    "statusLabel": "New",
    "reply": null,
    "createdAt": "...",
    "matchingPackages": 2
  }
}
```

When `matchingPackages` > 0, show "Packages for these cities are on sale" with a button to
Packages: buying one is the fastest way to get leads there.

#### `GET /lead-requests?page=1` → `LeadRequest[]`

Status: `new` · `in-touch` ("We are in touch") · `done` · `cancelled` ("Withdrawn by the
partner"). `reply` is our team's answer (a `lead-request` push arrives when we reply).

#### `POST /lead-requests/:id/cancel`

The partner withdraws a request they no longer need (only `new` or `in-touch`; otherwise
`409 closed`).
→ `200` the request with `status: "cancelled"`. Our team closes requests as `done`.

---

### 3.12 Meta (no token needed)

#### `GET /meta`

Everything for dropdowns and labels — **fetch at start-up and cache**, don't hard-code:

```json
{
  "data": {
    "moveKinds": [{ "value": "local-household", "label": "Home move, local" }, ...],
    "leadStages": [{ "value": "new", "label": "New" }, ...],
    "lostReasons": [...],
    "badLeadReasons": [{ "value": "wrong-number", "label": "Wrong / switched-off number" }, ...],
    "ticketCategories": [...],
    "ticketStatuses": [...],
    "orderStatuses": [...],
    "documentKinds": [{ "value": "aadhaar", "label": "Aadhaar card", "required": true }, ...],
    "cities": [{ "id": 12, "name": "Noida" }, ...],
    "maxPartnersPerLead": 2,
    "badLeadReportHours": 48,
    "minAppVersion": "1.0.0",
    "allCities": [{ "id": 31, "name": "Agra" }, ...],
    "agreement": { "version": "2026-12-15", "url": null, "text": "Partner agreement…" },
    "support": { "phone": "+91 80903 43030", "whatsapp": "+91 80903 43030" },
    "privacyUrl": "https://mrmoverpacker.com/privacy",
    "complaintCategories": [{ "value": "no-show", "label": "Did not turn up" }, ...],
    "complaintStatuses": [...],
    "features": { "referrals": false, "feedback": true, "complaints": true, "payments": true }
  }
}
```

**Cities:** `cities` = the cities live on our website, where most enquiries come from: show
them as quick suggestions above the search. `allCities` = every city we know (it grows as
partners add cities).

#### Cities from Google Maps

Wherever a partner picks a city (sign-up `city`, `PATCH /me` `city` and `serviceCities`,
`POST /orders` `cities`, `POST /lead-requests` `cities`), each city can be **either** our id
(`12`) **or** a place from **Google Places Autocomplete** (restricted to cities in India:
`types: ["(cities)"]`, `componentRestrictions: { country: "in" }`, with the app's own Android/iOS
Maps key and the Places API on):

```json
{ "name": "Ballia", "state": "Uttar Pradesh", "placeId": "ChIJ…", "lat": 25.76, "lng": 84.15 }
```

`name` is the city's own name (Google's `main_text`, not the full description), **in
English**: ask Google with `language: "en"` even when the app is in Hindi (a name in another
script → `422` "Search the city in English and pick it from the list."). We match it to our
cities: the same name, another spelling ("Gurugram" → Gurgaon, "New Delhi" → Delhi), or a name
that contains one of ours ("Delhi Cantonment" → Delhi). A city we don't have is added to our
list (hidden, not on our website) **only when `lat` and `lng` are sent** (a real map pick;
typed text we don't know → `422` "Pick … from the map search"), and is returned with its new
`id` and name in the response, so later calls can send the `id`. Leads from that city then reach partners
whose package covers it. Errors come in `fields.cities` / `fields.city` /
`fields.serviceCities`. At most 30 cities at once; at most 10 new cities a day per partner.

**Agreement:** `agreement.text` is the partner agreement our team writes in the CMS (plain text;
a blank line = new paragraph). Show it in a sheet when the partner taps "partner agreement" at
sign-up (`url` is an optional web page with the same text).

**Support and privacy:** `support.phone` / `support.whatsapp` are the same numbers as
`GET /support`, available before sign-in ("Forgot password? Call us"); either may be `null`.
`privacyUrl` is our privacy policy page (Profile → Privacy policy).

**Buying:** `features.payments` is `false` until our payment details (UPI ID, QR code or bank
details) are set in the CMS. Then show "Buying in the app opens soon" with a Call button instead
of Buy now. If /meta was stale and the partner taps Buy anyway, `POST /orders` answers
`409 payments-not-ready` with a message that includes our phone number; show it the same way.

**Fixed lists (for Hindi labels):** `ticketCategories`: `package`, `payment`, `lead-quality`,
`app`, `account`, `documents`, `other`. `complaintCategories`: `no-show`, `late`, `damage`,
`overcharging`, `advance-no-service`, `behaviour`, `other`. New values are only added with a
note to the app team; show the server's `label` for any value the app does not know.

**Language:** server texts (`message`, `fields`, notifications, labels) are in English. In
Hindi, show the app's own text by `error.code`, by field name, and by notification `type`.

If the app's version is below `minAppVersion`, show a "please update" screen. `features` says
which optional menu items to show (Refer a friend is switched on by our team in the CMS).

---

## 4. Suggested screens → endpoints

| Screen                                       | Calls                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Splash                                       | `GET /meta`; if token: `GET /home` (401 → Sign in)                                                                 |
| Sign up / Sign in                            | `POST /auth/signup`, `POST /auth/login`, then `POST /devices`                                                      |
| Verify your email (after sign-up, from Home) | `POST /me/email/verify`, Resend: `POST /me/email/send-code`                                                        |
| Forgot password                              | `POST /auth/forgot-password`, then `POST /auth/reset-password`                                                     |
| Onboarding: business, cities, kinds of move  | `PATCH /me`                                                                                                        |
| Documents (KYC)                              | `GET /me/documents`, `POST /me/documents`                                                                          |
| Home                                         | `GET /home`                                                                                                        |
| Packages                                     | `GET /packages` → pick cities + kinds → `POST /orders`                                                             |
| Pay                                          | Order `payWith` → `POST /orders/:id/payment`                                                                       |
| My packages / orders                         | `GET /orders`, `GET /orders/:id`                                                                                   |
| Leads (tabs, search)                         | `GET /leads`                                                                                                       |
| Lead detail                                  | `GET /leads/:id`, `POST /leads/:id/contact`, `PATCH /leads/:id`, `POST /leads/:id/notes`, `POST /leads/:id/report` |
| Notifications                                | `GET /notifications`, `POST /notifications/read`                                                                   |
| Profile / settings                           | `GET /me`, `PATCH /me` (pause leads, daily cap), `POST /auth/password`, `POST /auth/logout`                        |
| Help & support                               | `GET /support`, `GET/POST /tickets`, `GET /tickets/:id`, `POST /tickets/:id/messages`                              |
| Profile photo                                | `POST /me/photo`, `DELETE /me/photo`, `GET /files/:id`                                                             |
| Customer complaints                          | `GET /complaints`, `GET /complaints/:id`, `POST /complaints/:id/reply`                                             |
| App feedback                                 | `GET /feedback/form`, `POST /feedback`                                                                             |
| Refer a friend                               | `GET /referrals`; sign-up: `GET /auth/referral-code/:code`                                                         |
| Ask for more leads                           | `POST /lead-requests`, `GET /lead-requests`, `POST /lead-requests/:id/cancel`                                      |

**Not in this app (agreed):** banner ads, website builder, rider/tempo recruitment, ad banners
on Home, help videos, a "live leads" ticker.

---

## 5. TypeScript starter

Paste into the app (`src/api/partner.ts`) and grow it. Types follow the JSON above.

```ts
import * as SecureStore from 'expo-secure-store';

export const API = 'https://mrmoverpacker.com/api/partner/v1';
const TOKEN_KEY = 'partner-token';

export type City = { id: number; name: string };
export type Option = { value: string; label: string };

export type PartnerStatus = 'pending' | 'under-review' | 'verified' | 'suspended' | 'rejected';
export type OrderStatus =
  | 'awaiting-payment'
  | 'payment-submitted'
  | 'active'
  | 'exhausted'
  | 'expired'
  | 'rejected'
  | 'cancelled';
export type LeadStage =
  'new' | 'contacted' | 'not-reachable' | 'follow-up' | 'quoted' | 'scheduled' | 'won' | 'lost';
export type NotificationType =
  | 'new-lead'
  | 'lead-taken-back'
  | 'bad-lead-decided'
  | 'payment-approved'
  | 'payment-rejected'
  | 'package-ending'
  | 'package-ended'
  | 'ticket-reply'
  | 'documents'
  | 'account'
  | 'complaint'
  | 'complaint-update'
  | 'referral'
  | 'lead-request';

export interface Partner {
  id: number;
  businessName: string;
  ownerName: string;
  phone: string;
  email: string | null;
  /** Verified by a code we emailed; needed for "Forgot password?". */
  emailVerified: boolean;
  address: string | null;
  city: City | null;
  serviceCities: City[];
  moveKinds: string[];
  about: string | null;
  yearsInBusiness: number | null;
  teamSize: number | null;
  gstNumber: string | null;
  panNumber: string | null;
  /** Last 4 digits only; show as XXXX XXXX 1234. */
  aadhaarLast4: string | null;
  status: PartnerStatus;
  statusMessage: string | null;
  paused: boolean;
  dailyLeadCap: number | null;
  dailyLeadMin: number;
  canPause: boolean;
  /** Can they buy a package yet? `missing`: e.g. ["identity"] (no GST, PAN or Aadhaar). */
  buying: { ready: boolean; missing: string[] };
  relationshipManager: { name: string; phone: string | null; email: string | null } | null;
  /** `missing` is English text; translate `missingKeys` (profile fields / document kinds). */
  profileCompletion: { percent: number; missing: string[]; missingKeys: string[] };
  photo: { fileId: number; mimeType: string | null } | null;
  createdAt: string;
}

export interface Session {
  token: string;
  expiresAt: string;
}

export interface Package {
  id: number;
  name: string;
  tier: string | null;
  description: string | null;
  /** Choices for the partner: cities (empty + anyCity = all of /meta.cities) and kinds. */
  cities: City[];
  anyCity: boolean;
  maxCities: number | null;
  moveKinds: string[];
  anyMoveKind: boolean;
  leadCount: number;
  validityDays: number;
  price: number;
  gstRate: number;
  gstAmount: number;
  total: number;
  priceIncludesGst: boolean;
  pricePerLead: number | null;
  maxPerDay: number | null;
  dailyLeadMin: number | null;
  badLeadAllowancePct: number;
  highlights: string[];
}

export interface Order {
  id: number;
  orderNumber: string;
  status: OrderStatus;
  statusLabel: string;
  dailyLeadMin: number | null;
  packageId: number | null;
  packageName: string;
  moveKinds: string[];
  cities: City[];
  leadCount: number;
  validityDays: number;
  price: number;
  gstRate: number;
  gstAmount: number;
  total: number;
  leads: { total: number; delivered: number; credited: number; left: number };
  startsAt: string | null;
  endsAt: string | null;
  daysLeft: number | null;
  payment: {
    method: string | null;
    utr: string | null;
    paidAmount: number | null;
    proofFileId: number | null;
    proofMimeType: string | null;
    submittedAt: string | null;
  };
  rejectionNote: string | null;
  createdAt: string;
  payWith?: {
    amount: number;
    payeeName: string | null;
    upiId: string | null;
    upiLink: string | null;
    qrImageUrl: string | null;
    bankDetails: string | null;
    instructions: string | null;
    reference: string;
  };
}

export interface LeadSummary {
  id: number;
  receivedAt: string;
  stage: LeadStage;
  dueAt: string | null;
  quoteAmount: number | null;
  viewed: boolean;
  customer: { name: string; phone: string };
  move: {
    service: string | null;
    moveKind: string | null;
    from: string | null;
    to: string | null;
    pickupCity: City | null;
    dropCity: City | null;
    moveDate: string | null;
  };
}

export interface LeadDetail extends LeadSummary {
  customer: { name: string; phone: string; email: string | null };
  move: LeadSummary['move'] & {
    size: string | null;
    distanceKm: number | null;
    customerNote: string | null;
  };
  sharedWithPartners: number;
  lostReason: string | null;
  notes: { body: string; at: string }[];
  contact: { count: number; firstAt: string | null };
  badLead: {
    reason: string;
    note: string | null;
    decision: 'pending' | 'credited' | 'rejected';
    decisionNote: string | null;
    reportedAt: string;
    decidedAt: string | null;
  } | null;
  canReportUntil: string | null;
}

/** `GET /leads`: the page, plus every tab's count (`all` and one per stage). */
export interface LeadList {
  data: LeadSummary[];
  page: number;
  limit: number;
  total: number;
  counts: { all: number } & Record<LeadStage, number>;
}

export interface AppNotification {
  id: number;
  type: NotificationType;
  title: string;
  body: string;
  data: {
    leadId?: number;
    orderId?: number;
    ticketId?: number;
    complaintId?: number;
    leadRequestId?: number;
  };
  read: boolean;
  createdAt: string;
}

export interface ComplaintSummary {
  id: number;
  summary: string;
  category: string;
  categoryLabel: string;
  status: 'open' | 'partner-replied' | 'resolved' | 'dismissed';
  statusLabel: string;
  needsReply: boolean;
  customerName: string | null;
  leadId: number | null;
  replyBy: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface Complaint extends ComplaintSummary {
  details: string;
  messages: {
    from: 'partner' | 'staff';
    authorName: string | null;
    body: string;
    attachmentFileId: number | null;
    attachmentMimeType: string | null;
    at: string;
  }[];
  resolution: string | null;
  resolvedAt: string | null;
}

export interface FeedbackForm {
  ratingQuestion: string;
  commentLabel: string;
  lastSentAt: string | null;
  canSend: boolean;
  questions: {
    id: string;
    question: string;
    type: 'yes-no' | 'rating' | 'text';
    required: boolean;
    /** `leads` questions only come once the partner has had a lead. */
    topic: 'leads' | 'app';
  }[];
}

export interface Referrals {
  enabled: boolean;
  code: string;
  link: string | null;
  shareMessage: string;
  rewardLeads: number;
  welcomeLeads: number;
  headline: string;
  subline: string | null;
  steps: string[];
  terms: string | null;
  stats: { joined: number; rewarded: number; pending: number; leadsEarned: number };
  history: {
    id: number;
    businessName: string;
    joinedAt: string;
    status: 'joined' | 'reward-pending' | 'rewarded' | 'rejected';
    statusLabel: string;
    rewardLeads: number;
    rewardedAt: string | null;
  }[];
}

export interface Paged<T> {
  data: T[];
  page: number;
  limit: number;
  total: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}

export const saveToken = (t: string) => SecureStore.setItemAsync(TOKEN_KEY, t);
export const getToken = () => SecureStore.getItemAsync(TOKEN_KEY);
export const clearToken = () => SecureStore.deleteItemAsync(TOKEN_KEY);

/** Call the API. Returns the whole JSON ({data, ...paging}); throws ApiError. */
export async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const token = await getToken();
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) await clearToken(); // then send the user to Sign in
    const e = json?.error ?? {};
    throw new ApiError(
      res.status,
      e.code ?? 'server',
      e.message ?? 'Something went wrong.',
      e.fields,
    );
  }
  return json as T;
}

// Examples
export const login = async (phone: string, password: string) => {
  const { data } = await call<{ data: Session & { partner: Partner } }>('POST', '/auth/login', {
    phone,
    password,
  });
  await saveToken(data.token);
  return data.partner;
};
export const verifyEmail = (code: string) =>
  call<{ data: Partner }>('POST', '/me/email/verify', { code }).then((r) => r.data);
export const resendEmailCode = () => call('POST', '/me/email/send-code');
export const forgotPassword = (phone: string) =>
  call<{ data: { sent: true; message: string } }>('POST', '/auth/forgot-password', { phone });
export const resetPassword = async (phone: string, code: string, password: string) => {
  const { data } = await call<{ data: Session & { partner: Partner } }>(
    'POST',
    '/auth/reset-password',
    { phone, code, password },
  );
  await saveToken(data.token); // they are signed in
  return data.partner;
};
export const leads = (q = '') => call<Paged<LeadSummary>>('GET', `/leads${q}`);
export const lead = (id: number) =>
  call<{ data: LeadDetail }>('GET', `/leads/${id}`).then((r) => r.data);
```

## 6. Testing

- There is no separate staging server: test against `https://mrmoverpacker.com/api/partner/v1`
  with the **test partner account** only (ask Sushil). Our team verifies partners, approves
  payments, sells packages by hand and gives TEST leads from the CMS **Partner desk**
  ("Sell a package", "Give a lead").
- Emails (verification and reset codes) are real: use a mailbox you can read.
- Every flow in this guide is covered by the backend's end-to-end test
  (`apps/cms/src/scripts/verify-partner-api.ts`), which is also a working example of each
  call.
