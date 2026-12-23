# MrMoverPacker Partner App — backend plan

**For:** Sushil (backend) and Preeti (app UI). **Status:** Phase 1 backend built (15 Dec 2026); see "As built" below. **Date:** 15 Dec 2026.

We generate moving leads (website, Facebook, IVR). We keep the ones we serve ourselves and
sell the rest to verified packers and movers ("partners") through a partner app. This plan
covers the backend: data, money, how leads are chosen and shared, the API the app calls,
the admin screens, security, and the order we build it in.

Scope agreed on 15 Dec 2026: **packages and everything around them (buying, receiving and
working leads), plus customer support.** Out of scope: banners, partner websites, rider
recruitment, wallet (later).

## As built (15 Dec 2026): where it differs from the plan below

The plan below is kept for its reasoning. Where it differs, **this section and the code win**.
The app developers' guide is [partner-api.md](partner-api.md).

- **Money is in whole rupees**, not paise (prices, GST, totals, quotes).
- **Push is Expo push** (the app is TypeScript React Native/Expo): `partner-devices.platform`
  is `expo` (or `fcm`, kept for later). No web push for partners.
- **Which leads go to partners is ONE simple model (user's call, 15 Dec 2026), replacing the
  time/trigger rules of section 4:** Partner marketplace → Selling → **Leads we keep**: rows of
  city / source / connection name (e.g. "IVR") / kind of move + "how many a day we keep"
  (empty = all). A matching lead stays with our team until that rule has kept its number for
  the day (IST); the rest go to partners. A lead is kept if ANY matching row still has room.
  **All other leads**: give to partners (default) or keep. **Kept leads our team marks Lost**
  go to partners (on by default). Leads given to partners still stay in our CRM. No waiting
  times. Engine: `verdictFor` + `market_keep` (which rule kept the lead; sticky, counts toward
  the day).
- **The package decides the city and kind** a partner receives leads for; their profile cities
  only decide which packages the app offers (fixes partners who bought but never ticked the
  city).
- **Admin control is in the CMS:**
  - **Partner desk** (sidebar, `/admin/partner-desk`, admins + handlers): "Waiting for us"
    (payments to check, partners to verify, support messages, complaint replies, bad-lead
    reports, lead requests, app feedback; the sidebar badge is their total), **Where partners
    want leads** (by city: partners with a package, leads owed, needed a day, given a day,
    kept by us, no partner, asked for) and **What our sharing settings do** (last 7 days
    replayed with today's settings).
  - **Team alerts**: partner sign-up, documents complete, payment sent, support message or
    reply, complaint reply, bad-lead report, lead request, 1-2 star rating → web push to
    admins, handlers and the partner's relationship manager (the existing "Lead alerts"
    switch; `partner/staff-alerts.ts`).
  - On a lead: _Partner selling_ (Automatic / Keep for our team / Give to partners now, plus
    "customer asked not to share"), the decision and why, and _Given to partners_.
  - **Partners → Leads given to partners**: give a lead by hand (or free), take it back,
    decide bad-lead reports.
  - Partners (setting Verified also approves their submitted documents; tabs Business /
    Documents / Orders & leads / Support / History), Lead packages, Partner orders (Payment
    first, then the package as bought, folded; set Active to approve), Partner tickets (a
    partner's reply puts it back to Open), Customer complaints, App feedback, Referrals, Lead
    requests. Partner files and the append-only Partner ledger are off the menu (`group:
false`) and shown on the partner's Documents and History tabs.
  - **Sell a package by hand** (Partner desk button, 23 Dec 2026; the way to sell until in-app
    payment is set up): a new Partner order with only the partner and package picked fills
    itself from the package (priced like the app) and the partner's cities and kinds; created
    as **Active**, it starts at once like an approval (verified partners only).
  - A save the CMS refuses shows its reason on the form (`partner/staff-error.ts`, a 400);
    a plain `Error` in a hook shows only "Something went wrong" in production.
  - Pickers in partner forms have no "+" (create from inside the form): `pickOnly` in
    `partner/index.ts`.
  - **Partner marketplace** global: Selling (above; OFF by default), Payment details,
    Support, Refer a friend, App feedback.
  - A package whose leads are all delivered tells the partner ("All leads delivered").
- **Only admins and lead handlers** can Keep / Give now; salespeople cannot.
- **Packages (16-22 Dec 2026):** a package is leads + price (e.g. 60 / ₹6,000, 130 / ₹11,000,
  230 / ₹20,000); the partner picks cities and kinds of move when buying (package lists only
  limit the choice; `maxCities`); "Price includes GST" option. Orders without picks use the
  profile; `409 service-area-required` when there is none.
- **Daily minimum ("Minimum leads a day", per package, copied to the order, Sajan sir's ask):**
  while a package with one runs, the partner cannot pause (`409 daily-minimum`) or set a daily
  limit below it; partners below today's minimum are served first; optionally (Selling tab)
  leads we would keep go to them; approving such a package unpauses the partner; the Partner
  desk lists "Today's lead minimums" and the team gets one alert from 5 PM IST when some are
  behind. Only staff can pause such a partner.
- **Lead requests** can be withdrawn by the partner (`cancelled`); note up to 1000 characters.
- **Added 15 Dec 2026 (app team's request):**
  - **Customer complaints** (Partners → Customer complaints): staff log a complaint against a
    partner (optionally one of their leads); the partner replies in the app (text + photo);
    staff close it as Resolved / Not upheld with an outcome. 48-hour reply-by.
  - **App feedback** (Partners → App feedback): stars + CMS-set questions + comment, once a day.
  - **Refer a friend** (Partners → Referrals; settings in Partner marketplace → Refer a friend,
    OFF by default): each partner has a code; when a mover who joined with it gets their first
    package approved, the referrer gets free leads (extra leads on their running package, or
    the next one), the new mover optional welcome leads. No wallet, so the reward is leads.
  - **Profile photo** from the app (shown on the partner in the CMS; staff can remove it).
  - A partner with orders, leads, complaints or tickets cannot be deleted (suspend instead).
  - No email verification (user's call).
- **No OpenAPI file or mock server**: the guide plus the end-to-end test
  (`apps/cms/src/scripts/verify-partner-api.ts`, 117 checks) is the contract.
- The partner agreement link is a CMS setting and stays empty until that page exists.
- Code: `apps/cms/src/partner/` (collections, engine, API), lead classification in
  `src/lib/lead-classify.ts` + `src/fields/lead-classification.ts`. Sweep timer:
  `deploy/mrpackermover-partner-tick.{service,timer}` (every 5 min, `PARTNER_TICK_SECRET`).
  Partner files are private, on disk at `PARTNER_FILES_DIR` (default
  `apps/cms/private-uploads/partner-files`), never on Cloudinary.

Decisions already made:

| Question                     | Decision                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Partner login                | Phone + password (OTP can be added later)                                                                                                                     |
| Payment                      | Partner pays by UPI/bank, our admin approves; online payment later                                                                                            |
| Partners per lead            | Up to **2**                                                                                                                                                   |
| Which leads are sold         | **Automatic rules** (admin can still hold or push any lead)                                                                                                   |
| Payment flow (15 Dec)        | App shows our **QR code**; partner pays, uploads the screenshot + UTR; admin approves. No wallet for now                                                      |
| App language (15 Dec)        | **TypeScript**                                                                                                                                                |
| Left out of the app (15 Dec) | Buy Banner, Create Website, Join as Rider / Tempo Rider, home-screen ad banners, help videos, and the live leads ticker (it only creates fear of missing out) |

---

## 1. What makes this better than LogisticMart

From the study of their app (D:\LogisticMart-study), these are the promises we build in
from day one, not bolt on later:

1. **2 partners per lead, never more, shown on every lead.** They sell to 4.
2. **A real bad-lead button.** Wrong number, fake, duplicate: the partner reports it in the
   app, clear cases are credited automatically, the rest reviewed within a day. They make
   you raise a ticket and are "non-refundable".
3. **A short price list.** A handful of packages per city, not 92 cards.
4. **Leads only to verified partners** (documents checked by us). Their worst reviews are
   about unverified movers.
5. **Customers know.** Our forms say their request may go to up to 2 verified partners
   (required by India's DPDP Act anyway), and a customer who comes back is never sold twice.
6. **Partners see their numbers:** leads received, contacted, quoted, won, and how fast they
   respond, so they renew because it works, not because a pop-up says so.

---

## 2. Architecture

- **Same backend as the website and CRM:** the Payload CMS on the droplet, same Postgres,
  same `leads` table. A sold lead is the _same_ lead our team sees, so there is one history,
  one customer, and repeat contacts still join it.
- **Partners are not staff users.** They get their own account type (like website customers),
  their own token, and only ever see leads given to them, through a dedicated API:
  `https://mrmoverpacker.com/api/partner/v1/...`. They never touch `/admin` or the general
  REST API.
- **The partner app** (Preeti) is a client of that API only. Works the same for a native
  Android/iOS app or a web app.
- **Background work** (timed rules, package expiry, reminders) runs from a systemd timer every
  5 minutes, the same way our 2 PM page release runs today.

```
 Website / Facebook / IVR ──► leads (one table) ──► our sales team (CRM, as today)
                                     │
                         marketplace rules decide
                                     │  (immediately, or after our team's window)
                                     ▼
                          lead-allocations (max 2 per lead)
                                     │
                                     ▼
            partner app ◄── /api/partner/v1 ◄── partner's active package
```

---

## 3. Data model

New collections (tables) and the few fields added to existing ones. Money is stored in
**paise** (whole numbers), times in UTC, shown in IST.

### 3.1 Leads: two things we need first (all our leads benefit)

Today a lead only has free-text pickup and drop. To sell by city and kind of move, each lead
gets a **classification**, filled automatically when it arrives and editable by staff:

| Field         | Type                        | Filled from                                              |
| ------------- | --------------------------- | -------------------------------------------------------- |
| `pickupCity`  | link to Locations (city)    | pickup text, matched to our cities, localities, pincodes |
| `dropCity`    | link to Locations (city)    | drop text, same way                                      |
| `moveKind`    | select                      | service + cities + distance (table below)                |
| `marketplace` | group (staff-only, see 7.4) | state of selling this lead                               |

`moveKind` values (the "kinds of move" packages are sold for):

| moveKind              | Means                                                        |
| --------------------- | ------------------------------------------------------------ |
| `local-household`     | home move within one city (same city, or under 40 km)        |
| `intercity-household` | home move between cities                                     |
| `office`              | office or commercial shifting                                |
| `vehicle`             | car or bike transport only                                   |
| `labour-only`         | packing, unpacking, loading or unloading only (no transport) |
| `single-item`         | a few items, small loads                                     |
| `international`       | abroad                                                       |
| `other`               | anything we can't classify (never sold automatically)        |

`marketplace` group on the lead (only staff can change it; anonymous lead creation can never
set it):

| Field              | Meaning                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `state`            | `ours` (default, we keep it) · `queued` (waiting for its sell time) · `offered` (with partners) · `held` (staff said keep) · `not-sellable` |
| `sellAfter`        | when it becomes sellable (our team's first-chance window)                                                                                   |
| `ruleName`         | which rule made it sellable (for the audit trail)                                                                                           |
| `soldCount`        | how many partners got it (0-2)                                                                                                              |
| `heldBy`, `heldAt` | who held it back                                                                                                                            |

### 3.2 `partners`: the partner business account

| Field                                         | Notes                                                                                              |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `businessName`, `ownerName`                   |                                                                                                    |
| `phone`                                       | unique, 10-digit core, the login                                                                   |
| `email`                                       | optional, verified later                                                                           |
| `address`, `city` (link)                      |                                                                                                    |
| `serviceCities`                               | links to Locations (cities) they work in                                                           |
| `moveKinds`                                   | which kinds of move they do                                                                        |
| `gstNumber`, `panNumber`                      | optional at signup, needed for verification                                                        |
| `status`                                      | `pending` (signed up) → `under-review` (documents sent) → `verified` → `suspended` / `rejected`    |
| `verifiedBy`, `verifiedAt`, `rejectionReason` |                                                                                                    |
| `relationshipManager`                         | link to our staff user (shown in the app with a Call button)                                       |
| `paused`                                      | partner can pause lead delivery (holiday, full)                                                    |
| `dailyLeadCap`                                | optional, partner-set limit per day                                                                |
| `score`                                       | computed: response speed, contact rate, complaints (see 6.5)                                       |
| login security                                | `passwordHash`, `sessionVersion`, `failedLogins`, `lockedUntil`, `lastLoginAt` (same as customers) |

### 3.3 `partner-documents`: KYC files (private)

Aadhaar, PAN, GST certificate, cancelled cheque/bank proof, business proof, photo.
`partner`, `kind`, `file`, `status` (`submitted` / `approved` / `rejected`), `reviewNote`,
`reviewedBy`. **Stored on the droplet, not on public Cloudinary**, readable only by admins
and by the partner who uploaded it, through the API. Never in a public URL.

### 3.4 `lead-packages`: the price list (admin-managed)

| Field                                 | Notes                                                   |
| ------------------------------------- | ------------------------------------------------------- |
| `name`                                | e.g. "Local Household 50"                               |
| `tier`                                | starter / standard / pro (keep it to three)             |
| `moveKinds`                           | which kinds of move it covers                           |
| `cities`                              | which cities it is sold in                              |
| `leadCount`                           | leads included                                          |
| `validityDays`                        | days to use them (e.g. 60); unused leads expire with it |
| `price`                               | paise, before GST                                       |
| `gstRate`                             | e.g. 18                                                 |
| `maxPerDay`                           | optional pacing so 50 leads don't arrive in one hour    |
| `badLeadAllowance`                    | max credits as % of leads (e.g. 15%)                    |
| `active`, `sortOrder`, `highlights[]` | display                                                 |

### 3.5 `partner-subscriptions`: a package bought by a partner (also the order)

| Field                                           | Notes                                                                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `partner`, `package`                            |                                                                                                                                 |
| snapshot                                        | name, leads, validity, kinds, cities, price, GST, total **copied at purchase** so later price changes never change an old order |
| `status`                                        | `awaiting-payment` → `payment-submitted` → `active` → `exhausted` / `expired`; or `rejected` / `cancelled` / `refunded`         |
| `payment`                                       | method (UPI / bank / cash), amount, `utr` reference, `proof` (screenshot), `submittedAt`                                        |
| `approvedBy`, `approvedAt`, `rejectionNote`     | our staff                                                                                                                       |
| `startsAt`, `endsAt`                            | set on approval: `endsAt = startsAt + validityDays`                                                                             |
| `leadsTotal`, `leadsDelivered`, `leadsCredited` | remaining = total + credited - delivered                                                                                        |
| `invoiceNumber`                                 | sequential, for GST invoices (phase 2 PDF)                                                                                      |

A partner may have several active subscriptions (e.g. local + intercity). A lead uses up the
subscription that matches it and **ends soonest** (so nothing expires unused).

### 3.6 `lead-allocations`: one lead given to one partner (the heart of it)

| Field                                       | Notes                                                                                                                 |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `lead`, `partner`, `subscription`           | unique per (lead, partner); at most 2 per lead                                                                        |
| `deliveredAt`, `viewedAt`, `firstContactAt` |                                                                                                                       |
| `stage`                                     | partner's own pipeline: `new` → `contacted` / `not-reachable` → `follow-up` → `quoted` → `scheduled` → `won` / `lost` |
| `dueAt`                                     | next follow-up or survey time                                                                                         |
| `quoteAmount`                               | paise                                                                                                                 |
| `notes[]`                                   | partner's own notes, with time                                                                                        |
| `lostReason`                                | price, chose other mover, postponed, not interested…                                                                  |
| `badLead`                                   | `reason`, `note`, `reportedAt`, `decision` (`credited` / `rejected` / `pending`), `decidedBy`, `decidedAt`            |
| `customerRating`                            | optional later: did the customer rate this partner                                                                    |

Partners never see our `noteLog`, staff names, source IP, raw payloads or each other.
They see: customer name, phone, email, pickup, drop, date, size, items/notes, service,
and **"shared with N partners"** (1 or 2), never who.

### 3.7 Support

- **`partner-tickets`**: `partner`, `category` (package, payment, lead quality, app, account,
  documents, other), `subject`, `messages[]` (from partner or staff, text, attachment, time),
  `status` (`open` → `in-progress` → `waiting-on-partner` → `resolved` → `closed`),
  `assignedTo` (staff), `relatedSubscription`, `relatedAllocation`, `firstResponseAt`,
  `resolvedAt` (for response-time reporting).
- **Help & support** in the app comes from data we already have: the partner's
  relationship manager, our support phone, email, WhatsApp and `SUPPORT_HOURS`.

### 3.8 `partner-notifications` and devices

- **`partner-notifications`**: `partner`, `type` (new-lead, payment-approved,
  payment-rejected, package-ending, package-ended, bad-lead-decided, ticket-reply,
  documents-reviewed, account), `title`, `body`, `data` (e.g. allocation id), `readAt`.
  The app's bell list.
- **`partner-devices`**: `partner`, `platform` (`fcm` for Android/iOS app, `webpush` for a
  web app), `token` / web-push keys, `lastSeenAt`. Every notification is saved in the list
  **and** pushed to the partner's devices. Push uses Firebase Cloud Messaging (free) for the
  native app, and our existing web-push code for a web app.

### 3.9 `partner-marketplace` (settings, one record)

| Setting                 | Default                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `enabled`               | off until launch                                                                                                              |
| `maxPartnersPerLead`    | 2                                                                                                                             |
| `ourFirstChanceMinutes` | e.g. 30: our team's window before a lead can be sold                                                                          |
| `rules[]`               | see section 4                                                                                                                 |
| `neverSell`             | sources or conditions we never sell (e.g. leads from logged-in customers, repeat customers, leads our team already contacted) |
| `badLeadReportHours`    | 48: how long a partner has to report                                                                                          |
| `autoCreditReasons`     | which bad-lead reasons are credited without review                                                                            |
| `paymentInstructions`   | our UPI id, QR, bank details shown when a partner buys                                                                        |
| `staleAfterHours`       | 24: never sell a lead older than this                                                                                         |

### 3.10 `partner-ledger` (audit, append-only)

Every lead delivered, credited, every payment approved or rejected, every status change of a
partner: one row each, never edited. This is what we show a partner who disputes a number,
and what an accountant reads.

---

## 4. Which leads are sold: the rules engine

A lead is checked when it is created, when it changes, and every 5 minutes by the timer.

**Hard filters (a lead is never sold if any is true):**

- marketplace switched off, or the lead is `held` by staff
- `moveKind` is `other`, or no city could be found
- status is won, invalid or duplicate, or the phone fails validation
- older than `staleAfterHours`, or the move date has passed
- a repeat contact of a lead already sold (same phone in 30 days)
- any `neverSell` condition matches
- our team has already contacted the customer (status beyond `assigned`) unless a rule says
  "sell after we mark it lost for reason X"

**Rules (first match wins, each can be switched on/off and has a name for the audit trail):**

| #   | Example rule             | When it sells                                                                 |
| --- | ------------------------ | ----------------------------------------------------------------------------- |
| 1   | City we don't serve      | pickup city not in our own service cities → **immediately**                   |
| 2   | Kind of move we don't do | e.g. `international`, `vehicle` → **immediately**                             |
| 3   | Nobody took it           | still unassigned or not contacted after `ourFirstChanceMinutes` → **then**    |
| 4   | We passed on it          | our team marks it lost with reason "not our area/size/date" → **immediately** |

Each rule has conditions: cities in / not in, move kinds, sources, statuses, minimum
lead age, and an action (`sell now` / `sell after N minutes`). Staff can always
**Hold** (we keep it) or **Sell now** from the lead screen.

**Who gets it (up to 2 partners):**

1. Partners that are `verified`, not paused, under their daily cap, serving the lead's
   pickup city and move kind, with an active subscription covering both and leads left.
2. Not a partner who already got this customer's phone in the last 30 days.
3. Ranked fairly: the partner who is furthest behind their package's expected pace goes
   first (so a 50-lead package bought a month ago doesn't starve), ties broken by who
   waited longest since their last lead, then by score.
4. The lead is given in **one database transaction** that locks the subscription rows, so
   two leads arriving together can never oversell a package or give a lead to 3 partners.
5. Each partner gets a push notification and a bell entry; the lead's `marketplace.state`
   becomes `offered`.

If only one partner qualifies, the lead goes to one, and the second slot is filled later if
another qualifies within a short time (configurable).

### 4.1 Admin control: automatic AND by hand

The rules do the routine work; an admin can see and override every decision, at any time.

**On any lead (the "Partners" panel on the lead screen):**

| Action                        | What it does                                                                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hold (keep for us)**        | the lead is never sold, whatever the rules say, until un-held                                                                                               |
| **Sell now (automatic pick)** | skip the waiting window; the engine picks the best 1-2 partners                                                                                             |
| **Give to partner…**          | admin chooses the partner(s) by hand (search by name, city); the system checks the 2-partner limit and their package, and shows why a partner can't take it |
| **Free / goodwill lead**      | give it without using the partner's package (e.g. compensation, trial)                                                                                      |
| **Take back**                 | removes a partner's access to the lead and returns the lead to their package (e.g. sent by mistake); the partner is notified                                |
| **Swap partner**              | take back from one, give to another, in one step                                                                                                            |
| **Why?**                      | shows the decision trail: which rule matched or didn't, which partners were considered and why each was picked or skipped                                   |

**Across all leads (the Marketplace screen):**

| View              | Shows                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Queue**         | leads waiting for their sell time, with a countdown and Hold / Sell now buttons                                                                                      |
| **Offered today** | every lead given out, to whom, by rule or by which admin                                                                                                             |
| **Unsold**        | sellable leads no partner could take (no package in that city or kind): shows where we need more partners                                                            |
| **Held**          | leads we are keeping                                                                                                                                                 |
| **Master switch** | pause all automatic selling instantly (manual giving still works)                                                                                                    |
| **Rules**         | turn each rule on/off, edit its conditions and timing, and **test a rule** against the last 7 days of leads before switching it on ("this would have sold 23 leads") |

Every automatic and manual action is written to the ledger with who did it and why, so the
answer to "why did this partner get this lead?" is always one click away.

**Who can do what:** admins can do everything; handlers (who distribute leads today) can
Hold, Sell now, Give and Take back; salespeople can only Hold a lead they are working, so a
lead in active conversation is never sold from under them.

---

## 5. Money: packages, orders and payment approval

**Buying, step by step:**

1. Partner opens Packages: sees only packages for their cities and kinds of move.
2. Taps Buy: an order (subscription) is created as `awaiting-payment`, and the app shows our
   UPI id / QR / bank details and the exact amount with GST.
3. Partner pays outside the app, then enters the UTR number and attaches the screenshot:
   status `payment-submitted`. Our team gets an alert.
4. Our admin opens Payments to approve, checks the bank, taps **Approve** (or Reject with a
   reason). On approve: `active`, `startsAt` = now, ledger row, partner notified, leads
   start flowing.
5. Unpaid orders expire after 3 days.

**Rules that protect both sides:**

- Price, GST and lead count are copied onto the order at purchase.
- Unused leads expire with the package; the app shows "ends in N days" and reminds at 7 and
  2 days.
- Bad-lead credits are added to the same subscription and extend nothing else.
- Every rupee and every lead is in the ledger.
- Later (phase 2): online payment (Razorpay) slots into step 3 with the same statuses, a
  wallet, and GST invoice PDFs.

---

## 6. The partner's day: the lead workflow

### 6.1 Receiving

Push notification "New lead: Home shifting, Indirapuram to Noida, 20 Dec" → opens the lead.
Opening it records `viewedAt`. The phone number is shown in full (they paid for it), with
Call and WhatsApp buttons, and the app records the tap as a contact attempt.

### 6.2 Working

The partner moves it through their pipeline: contacted / not reachable / follow-up (with a
date) / quoted (with amount) / scheduled (survey or move date) / won / lost (with reason).
Lists: New, Follow-up today, Quoted, Won, Lost, All; search by name, phone, area.

### 6.3 Bad lead

"Report a problem" on a lead, within 48 hours, with a reason:

| Reason                                                      | Auto-credited?         |
| ----------------------------------------------------------- | ---------------------- |
| Wrong / switched-off number (with 3 call attempts recorded) | yes                    |
| Duplicate (same customer already given to them)             | yes, the system checks |
| Fake / test / abusive                                       | review                 |
| Customer says they never asked                              | review                 |
| Already moved / booked elsewhere before we sold it          | review                 |
| Outside the city or kind of move the lead said              | review                 |

Credits are capped per package (`badLeadAllowance`); every decision is notified with the
reason. "Not interested" or "price too high" is not a bad lead (that is sales).

### 6.4 Support

Tickets with categories and a message thread, the RM's Call button, our WhatsApp. Staff
answer from the CMS; the partner gets a push on every reply.

### 6.5 Partner score (used for ranking and for warnings)

Response speed (time from delivery to first contact), contact rate, complaints from
customers, bad-lead report rate. Shown to the partner as tips ("partners who call within 10
minutes win 3x more"), and to us to warn or suspend.

---

## 7. Security and privacy

1. **Separate partner tokens.** Signed with their own key and an audience claim, so a partner
   token can never act as a website-customer session or the reverse. Sent as
   `Authorization: Bearer <token>`; 30-day sessions; "sign out everywhere" by bumping
   `sessionVersion`; admin can reset a partner's password.
2. **Least data.** A partner can only read allocations whose `partner` is them; every
   endpoint checks it server-side. They never see other partners, our notes or staff.
3. **Rate limits and lockouts** on login (as for customers), plus per-partner API limits.
4. **KYC files private** on the server, never on a public URL.
5. **Lead fields locked:** the new `marketplace` and classification fields get field-level
   access, because anyone can create a lead through our public API today.
6. **Audit:** every lead view by a partner is logged (who, when); the ledger is append-only.
7. **Customer consent:** our quote forms and privacy policy say requests may be shared with
   up to 2 verified partners; a customer can ask not to be shared ("only MrMoverPacker"),
   which sets the lead to never-sell.
8. **Partner agreement** accepted at signup (version and time stored): no reselling leads, no
   spam, respond within a time, consequences.

---

## 7a. Keeping the website and CRM safe

The website (quote forms, pages, price checker) and our sales team's CRM must keep working
exactly as today, whatever happens in the partner side. How that is guaranteed:

1. **Off until we switch it on.** The whole marketplace sits behind the `enabled` switch.
   Deploying the code changes nothing a customer or salesperson sees until an admin turns it
   on, and turning it off stops all selling instantly.
2. **A lead is always saved first.** Classification and the rules run _after_ the lead is
   saved, on the next tick, inside try/catch (the same way lead alerts work today). If any
   partner code fails or is slow, the customer still gets "thank you", the lead is still in
   the CRM, the team is still alerted. A failure only means "not sold yet", and the timer
   retries.
3. **Separate code, separate doors.** Partner code lives in its own files and under its own
   API path (`/api/partner/v1`). The existing quote, webhook, account and admin routes are not
   rewritten; the only change to them is calling the new classifier after save.
4. **The static site is untouched** except one consent line on the quote forms.
5. **Add-only database change.** New tables, plus new optional columns on `leads`; nothing is
   renamed or removed. The migration is generated on the droplet, checked line by line for
   anything that drops or alters existing data, and the database is backed up before it runs.
6. **Load kept away from customers.** The 5-minute job runs as its own short process (like
   the release timer), not inside the request that saves a lead. New queries get indexes.
   Partner API rate limits stop one busy app from slowing the server.
7. **Our team keeps first claim.** Leads are only sold by the rules (cities/kinds we don't do,
   or after our first-chance window), and a salesperson can Hold any lead they are working.
8. **Tested before and after.** Every release runs the existing checks (lead flow, roles,
   login audit, lead alerts, site build and gates) plus the new partner tests; then a smoke
   test on the live site after deploy.
9. **Rollback in one step.** Switch off, or redeploy the previous commit; the new tables stay
   unused and harmless.

---

## 8. Admin screens (in our CMS)

| Screen                     | What staff do there                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Partners**               | review signups and documents, verify/reject/suspend, assign RM, reset password, see their packages, leads and score                      |
| **Packages**               | the price list                                                                                                                           |
| **Payments**               | queue of `payment-submitted` orders: Approve / Reject                                                                                    |
| **Lead screen (existing)** | new "Partners" panel: classification, marketplace state, who got it, Hold / Sell now / Give to partner / Take back / Why? (see 4.1)      |
| **Bad-lead reports**       | queue of `pending` reports: Credit / Reject with reason                                                                                  |
| **Partner tickets**        | inbox, assign, reply                                                                                                                     |
| **Marketplace**            | queue with countdowns, offered today, unsold, held; master switch; rules with "test against last 7 days"; payment instructions (see 4.1) |
| **Marketplace dashboard**  | leads sold today/week, revenue, active partners, packages ending, unanswered tickets, bad-lead rate                                      |

---

## 9. The API for the app (contract for Preeti)

Base: `/api/partner/v1`. JSON in and out. Auth with `Authorization: Bearer <token>` except
the auth routes. Every response is either `{ "data": ... }` or
`{ "error": { "code": "...", "message": "..." } }` with a matching HTTP status. Lists take
`?page=1&limit=20` and return `{ data: [...], page, limit, total }`. Money in paise, times
ISO-8601 UTC.

### Auth & profile

| Method   | Path             | Does                                                           |
| -------- | ---------------- | -------------------------------------------------------------- |
| POST     | `/auth/signup`   | business name, owner, phone, password, city, agreement version |
| POST     | `/auth/login`    | phone + password → token + partner                             |
| POST     | `/auth/logout`   | ends this session                                              |
| POST     | `/auth/password` | change password (old + new)                                    |
| GET      | `/me`            | profile, status, completion %, missing items                   |
| PATCH    | `/me`            | edit profile, service cities, move kinds, pause, daily cap     |
| GET/POST | `/me/documents`  | list / upload a KYC document                                   |

### Home

| GET | `/home` | active packages + leads left + ends-in, today's counts, alerts (documents missing, package ending, payment pending), RM |

### Packages & orders

| GET | `/packages` | packages for my cities and kinds |
| POST | `/orders` | buy a package → order `awaiting-payment` + payment instructions |
| POST | `/orders/:id/payment` | UTR + screenshot → `payment-submitted` |
| GET | `/orders` | my orders/subscriptions with status, leads used/left, dates |

### Leads

| GET | `/leads?stage=&q=&page=` | my allocations |
| GET | `/leads/:id` | full lead (marks viewed) |
| PATCH | `/leads/:id` | stage, dueAt, quoteAmount, lostReason |
| POST | `/leads/:id/notes` | add a note |
| POST | `/leads/:id/contact` | record a call/WhatsApp tap |
| POST | `/leads/:id/report` | bad-lead report |

### Notifications & devices

| GET | `/notifications` | the bell list |
| POST | `/notifications/read` | mark read (ids or all) |
| POST | `/devices` | register a push token |
| DELETE | `/devices/:id` | remove it |

### Support

| GET | `/support` | RM, phone, email, WhatsApp, hours |
| GET/POST | `/tickets` | my tickets / open one |
| GET | `/tickets/:id` | thread |
| POST | `/tickets/:id/messages` | reply |

### Meta

| GET | `/meta` | cities, move kinds, ticket categories, bad-lead reasons, lost reasons, minimum app version |

A full OpenAPI (Swagger) file with every field and example is part of phase 1, so Preeti can
build screens against a mock before the backend is finished.

**Error codes the app must handle:** `unauthorized`, `account-pending`, `account-suspended`,
`validation` (with field errors), `not-found`, `rate-limited`, `package-not-available`,
`report-window-closed`, `credit-limit-reached`, `server`.

---

## 10. Build order

**Phase 0: foundations (our CRM benefits too)**

1. Lead classification: `pickupCity`, `dropCity`, `moveKind`, filled on every new lead,
   backfilled for existing ones, editable on the lead screen.
2. Consent line on our quote forms + privacy policy text.

**Phase 1: the marketplace (this is the launch)** 3. Partner accounts: signup, login, profile, documents; admin verify / reset / suspend. 4. Packages, orders, payment submission and admin approval, ledger. 5. Marketplace settings + rules engine + allocation (transaction-safe) + the 5-minute timer. 6. Partner lead API: list, detail, pipeline, notes, contact taps, bad-lead reports + credits. 7. Notifications (bell + FCM/web push), support tickets, help & support. 8. Admin screens and the marketplace dashboard. 9. OpenAPI document + mock for the app; end-to-end test scripts (like `verify-lead-flow`). 10. One migration for all new tables, generated on the droplet as usual.

**Phase 2:** Razorpay, wallet, GST invoice PDFs, OTP login, partner ratings by customers,
email verification.

**Phase 3:** public partner profiles, reviews, "verified partner" badges on our site.

**Testing at every step:** a `verify-partner-*.ts` script per area that runs the real API
end to end (signup → approve → buy → approve payment → lead arrives → work it → report it →
credit), plus the tricky cases: two leads at the same instant, a package running out mid-way,
a third partner never getting a lead, a customer coming back, an expired token.

---

## 11. Questions to settle before phase 1 is finished

1. **The app:** native (Flutter / React Native) or a web app first? Decides push (FCM vs
   web push). The backend supports both.
2. **Prices:** the first price list per city (leads, validity, price). A good start is three
   packages per city for local household and three for intercity.
3. **Our first-chance window:** how many minutes our team gets before an unclaimed lead is
   sold (suggest 30 in working hours, 10 at night).
4. **Which cities and kinds of move we never sell** (our best ones).
5. **GST:** are we GST-registered for invoices? (Needed for phase 2 invoices, and for the
   price shown with GST.)
6. **Bad-lead allowance:** suggest up to 15% of a package's leads.
