# Decisions

Short log of design choices. Newest at the bottom. Product decisions that were already made live in `CLAUDE.md`.

## 2026-12-09 — Phase 1 schema

- **Table names `purchase_order` and `stock_count`.** `order` and `count` are awkward words in SQL, so the tables for orders and counts use these names. Everything else matches the names in `CLAUDE.md`.
- **Rows cannot point across sites.** Every table carries `location_id`, and links between tables include it (for example a supplier item must belong to the same site as its supplier and its item). The database refuses a cross-site link, so one site's data cannot leak into another's by mistake. `entity` is the one table without a `location_id`, because it sits above locations.
- **Catalog is per site.** Items, suppliers and supplier items belong to one location. Two sites that buy the same product each have their own row. This follows "every table carries a `location_id`" and keeps each site's pars, prices and food cost separate. A shared group catalog can be added later if sites want it.
- **Up to 4 count units per item** are rows in `item_unit`; position 1 is the base unit, and pars, counts and conversions are stored in that base unit.
- **Extra tables beyond the starting list:** `entity`, `shelf`, `item_unit`, `item_storage` (which areas an item lives in, in walk order), `recipe_toast_link` (a recipe sold as a Toast menu item or modifier), `sales_day_item`.
- **No stock-on-hand table yet.** On hand = last count + received − used. Whether that is calculated on the fly or kept in a running ledger is a phase 2 decision.

## 2026-12-09 — Security rules

- **User ids come from BUN OS.** `user_role.user_id` holds the BUN OS account id, with no local users table. The rules use `auth.uid()`, which works if Supabase is set up to trust BUN OS sign-in tokens. **Provisional:** to be confirmed once we see how BUN OS accounts work. No sign-in code has been written.
- **Roles are per site:** counter, receiver, buyer, manager, admin. Anyone with a role at a site can read that site's data, except sales (buyer and up) and the change log (manager and up). Who can write what is listed at the top of the RLS migration.
- **Creating entities and locations, and the first admin at each site, is done by the server**, not from the app. There is no group-wide "super admin" role yet.
- **Change log on every table** is written by a database trigger, so nothing can skip it. It and price history are append-only.
- **Locked counts are enforced in the database**, not just in the app: no one, including the server, can edit a locked count, and only a manager or admin can lock one.

## 2026-12-09 — Testing

- **Migrations are tested against an in-memory Postgres (PGlite)** with `npm test`. No Docker or Supabase project is needed to check the schema and security rules.

## 2026-12-09 — Supplier codes

- **Prefix removal is per supplier and never guessed.** An exact match (after dropping punctuation, case and leading zeros) always wins. A supplier's known prefixes (`supplier.code_prefixes`) are only tried when there is no exact match, and if that gives more than one answer the line goes to review.

## 2026-12-09 — Database on Railway for now

- **Postgres on Railway first, Supabase later.** Decided to start on a Railway Postgres database (project Urbantory) and pivot to Supabase when ready. The migration files in `supabase/migrations` are the single source for both.
- **`db/postgres-compat.sql` fills the gap.** The migrations expect a few things Supabase provides (the `authenticated` role, `auth.uid()`). On Railway this small file creates stand-ins. It must not be run on Supabase.
- **The Railway database stays private.** No public address was switched on. `npm run db:migrate` runs the SQL inside the database container through `railway ssh`, and records which files have run in `migrate_meta.applied`.
- **What the move to Supabase involves:** apply the same migrations with Supabase tooling, copy the data across, and retire `db/postgres-compat.sql` and `scripts/db-migrate.mjs`. Sign-in, file storage and per-user security in the app should be built on Supabase, not on Railway, so they are not built twice.

## 2026-12-09 — Sign-in with BUN OS accounts

How BUN OS works (read from its code): accounts live in BUN OS’s own Supabase project; people sign in with email and password or Google; anyone without a BUN OS profile and role is signed straight out of BUN OS.

- **Same accounts, our own sign-in page.** This app checks email and password against BUN OS’s Supabase. A person’s id here is their BUN OS id.
- **Only BUN OS’s public key is ever used here.** The code refuses to run sign-in if it is given a secret or service_role key.
- **Everything happens on the server.** The browser never talks to BUN OS and never sees the session token (cookies are hidden from page scripts, HTTPS only, not sent from other sites).
- **Checked on every request**, in three places: the gate in `proxy.ts`, the page or API route itself, and the database security rules (all queries for a person run through `withUser` in `lib/db.ts`).
- **Access here is decided by this app’s roles.** No role means no data, whatever the person can do in BUN OS.
- **Sign-in page protections:** 10 tries per 15 minutes per network address, one fixed error message, requests from other websites refused, redirects only to pages inside this app. Sign-in events are written to the server log; passwords never are.
- **People who only need this app** get a login in BUN OS’s Supabase with no BUN OS profile or role (so BUN OS shuts them out), using email and password. An “empty BUN OS role” was considered and rejected as too risky.

Not built yet:

- Google sign-in and a “forgot password” page for this app. Both need this app’s address added to the allowed list in BUN OS’s Supabase settings.
- A screen for admins to give people roles (and to grant a role by email before the person first signs in).
- Sign-in events in a database table instead of the server log.
- A check with BUN OS that a person is still active there. Today someone disabled in BUN OS loses access here when their token runs out (up to about an hour); someone whose BUN OS roles are removed keeps their roles here until an admin removes them.
- The rate limit is per server; if the app ever runs on several servers it needs a shared store.

## 2026-12-09 — First site

- **Bun Burger Kitchen (Lakewood NJ) is the first site**, created by migration with Jack as its first admin. Further roles are handed out by an admin.
- **The entity is named "Bun Burger Kitchen" as a stand-in** until the exact legal name is known. An admin of a site can rename the site and its entity; a settings screen for this is still to be built.
- **The app is live at `urbantory-production.up.railway.app`** (Railway-provided address).

## 2026-12-09 — Giving people roles

- **Admins give roles by email** on the site's Manage page. If the person has not signed in yet, the grant waits (it gives no access) and goes live the first time they sign in with that email.
- **A waiting grant is only picked up for an email BUN OS has confirmed** (the person clicked a confirmation link, or used Google). This matters because BUN OS's Supabase lets anyone register; without the check, a stranger could register an invited person's address and take their role. It relies on "confirm email" staying switched on in BUN OS's Supabase.
- **A site always keeps at least one admin who can sign in.** The database refuses to remove the last one.
- **Changes on the Manage page run as the signed-in person**, so the database itself refuses them unless that person is an admin of that site.

## 2026-12-09 — First working screens (catalog, count, order, receive)

- Stock on hand = the latest finished count per storage area, plus everything received since (refused lines never count). No "used" yet; that arrives with recipes.
- Orders, receipts and counts are written by form actions that run as the signed-in person, so the database's own rules decide what each role may do.
- Submitting a receipt closes its order, turns refused lines into credits and raises a shortage alert, all inside the database (migration 0006). A submitted receipt cannot be edited.
- Sending a PO currently opens the buyer's own email or text app with the order written out, then they mark it sent. Sending from the app with a tracked link comes later.
- Not built yet: photos at the door, offline counting, invoices, recipes and food cost.

## 2026-12-09 — Invoices, offline counts, recipes and food cost (first version)

- **Invoice reading** uses Claude (`claude-opus-5-5`) and only reports what is printed. Every money rule (totals within 2 cents, duplicate, code/name matching, unit conversion, price jump, billed vs received) is plain tested code in `lib/invoices/rules.ts`, re-run on every change. A misread is caught by the checks, not trusted.
- Steps 2-7 hold the invoice ("Needs fixing"); steps 8-9 flag and continue. A person's product match is saved per supplier and reused.
- **Posting** follows the per-site setting. The database itself refuses a post by a non-manager when approval is needed, and locks posted invoices and their lines.
- Price-jump threshold defaults to 10% until the site sets its own (still an open question for Jack).
- "Same supplier + date + total" duplicates can be overridden by a person; same invoice number cannot.
- Invoice files are stored in the database for now and move to Supabase Storage on the switch. Arrival by email inbox is not built; upload only.
- **Offline counting:** what is typed is kept on the phone, and a submitted count waits there until the server confirms it (same id, so it is stored once). The sheet must be opened while there is signal; it keeps working after signal is lost.
- **Plate cost** uses the most recently paid price per item and follows sub-recipes. Unchecked or unpriced items make a recipe "incomplete" rather than silently cheap.
- **Food cost %** is purchases-based for now: posted food and beverage invoice lines over net sales (packaging and supplies excluded). Sales are typed in by a manager until the Toast import exists. True usage-based cost needs Toast item sales linked to recipes.

## 2026-12-09 — Click-through, supplier link, count check, month-end

- **Local try-out (`npm run dev:local`)** runs the app against a throwaway in-memory database, signed in as a test admin, so screens can be clicked through without touching the live site. The skip-sign-in switch needs BOTH a non-production build AND a database on the same machine, so it cannot be on in the live app (tested in `lib/auth/rules.test.ts`).
- The full loop was clicked through this way (area, supplier, item, count, order, receive short, invoice, credit, recipe, food cost %). It found one real bug: pages and API routes each opened their own database pool. There is now one shared pool.
- **Supplier order link:** the order message carries a link (`/o/<long random token>`) that opens that one order with no prices and no sign-in. The first open after the order is sent is recorded. A mail scanner that pre-opens links can also trigger it, so read it as "link opened", not proof a person read it. Sending still goes through the buyer's own email or messages app.
- **Count check:** expected = last count + received since. Usage does not exist until recipes are tied to sales, so only a count ABOVE expected (over 10% and at least one unit) raises an alert. Checked only for items kept in one area and not sold by weight. It flags and continues; a forced recount on the phone is not built.
- **Month-end:** a manager signs off on the Count screen once every area has been counted that day; those counts become the locked month-end count.
- Food cost % now leaves out amounts credited back. "Invoice needs fixing" alerts close by themselves once the invoice is fixed.

## 2026-12-09 — Photos at the door, count sheets with no signal

- **Door photos:** the receiving form takes a photo of the driver's paperwork and one per problem line. The phone shrinks each photo (longest side 1600px) before sending. Photos are kept in the database for now (they move to Supabase Storage on the switch), can be seen by people at that site only, and cannot be changed or deleted. A photo is asked for but not forced, so a broken camera never blocks a delivery (the spec says "each with a photo"; revisit with Izzy).
- **Count sheets with no signal:** opening the Count screen stores every count sheet on the phone. A sheet then opens, takes a count and holds it with no connection at all; it sends when signal returns. Only the count screens and the app's own script files are stored, and they are wiped on the sign-in page. Tested on the production build with the server switched off.

## 2026-12-09 — Alerts that depend on the clock or on stock

- Late orders, deliveries with no invoice after 2 days, areas not counted yesterday, and items below minimum are worked out when someone opens the site's home or Alerts screen (`app.raise_due_alerts`). No scheduler is needed yet. Each is raised once and closes itself when fixed. When alerts are sent to BUN OS, the same function should be run on a timer so texts go out even if nobody opens the app.
- "Below par" alerts use the item's minimum (or par if no minimum is set), and only for items that have been counted, so an uncounted catalog does not flood the list.
- Missed count means "not counted yesterday" until the real count times are known (open question for Jack).

## 2026-12-09 — Smaller rules filled in

- **Price alert %:** set per site on the Manage screen (10% if left empty); an item can have its own, which wins.
- **Site settings screen:** an admin sets order approval and invoice posting (auto-post clean / approve all / approve above an amount) on Manage.
- **Cheapest supplier:** the item screen compares suppliers per count unit (per lb for weight-priced), never per case.
- **Unmatched invoice lines:** the closest existing products are suggested, including the same product bought from another supplier. Suggestions only; nothing is matched or created without a person.
- **Recount:** when a count is higher than is possible (last count + deliveries, over 10% and at least 1 over), the phone asks once to count that item again before saving. No signal means no question, so a count is never held up; the database still raises the count-gap alert. The 10% is a placeholder until Jack gives the real threshold.
- **Change history:** managers and admins see who changed what and when (Manage → Change history), latest 200, filter by kind.
- **Not built, waiting on answers:** weekly full count (needs the count day), photo + note after a failed recount (revisit with Izzy).

## 2026-12-09 — Catalog import from a spreadsheet

- Items → "Import from a spreadsheet" takes a CSV (file or pasted), one row per product a supplier sells. It accepts common column names, so a MarketMan export should need little or no reshaping; adjust the column list in `lib/catalog/import.ts` once the real export is seen.
- Cleans, not copies: a row with a pack size that does not read cleanly (e.g. "8.33 x 12 EA") is left out and explained unless "Units per pack" is given. Existing items and suppliers are never overwritten. New items start "not reviewed". Importing twice creates no doubles; a changed price goes into the price history.
- History of old orders and invoices is not imported.

## 2026-12-09 — Weekly full count

- An admin picks the weekly full-count day on Manage (or none). On that day the Count screen says every area must be counted and shows what is left; counts saved that day are stored as weekly counts. The day itself is still Jack's to choose; nothing is assumed.

## 2026-12-09 — New look and moving between locations

- **Look:** one set of colors in `app/globals.css` (warm background, white cards, green accent, dark mode follows the phone). Shared pieces live in `components/ui.tsx`, `components/nav.tsx` and `components/icons.tsx`; screens should use those, not one-off styles.
- **Navigation:** phones get a bottom tab bar (Home + the person's first three daily jobs, and "More" for the rest); wide screens get a side menu grouped Daily / Money / Catalog / Site. The bell shows open alerts.
- **Locations:** the top bar always shows which location you are in. Tapping it switches location and keeps you on the same screen (Orders stays Orders). People with one location go straight into it; people with several land on "All locations", grouped by legal entity, with today's numbers and a "needs attention" flag per location. Everyone still only sees locations they have a role at; the database decides.

## 2026-12-09 — Name, brand colors, Google sign-in

- **Name:** the app is called Urbantory.
- **Colors:** the two restaurant brands, taken from the BaoTimer project: Bun is black #0A0A0A and yellow #FFD100; Bao is cream #FEFAF3 and red #E43D2F. The page is cream with black ink. Each location has a brand (Manage → Brand colors) and its top bar, buttons and highlights wear that brand, so it is obvious which location you are in. Existing locations default to Bun.
- **Google sign-in:** "Continue with Google" on the sign-in page. It goes through BUN OS (same accounts, same publishable key only; this app never sees a Google password). BUN OS must have this app's `/api/auth/callback` address on its redirect allow-list. BUN OS currently lets anyone with a Google account create an account there; such a person still sees nothing here until an admin gives them a role.

## 2026-12-09 — Corp view and location view

- **Two views.** The location view is everything inside one location (its own brand colors). The corp view (`/corp`) is the whole group on one screen: totals, every location side by side (counted, below par, deliveries, invoices waiting, alerts, food cost % and amount bought over 14 days), and what needs attention anywhere (open alerts, invoices waiting, orders waiting for approval), each tagged with its location and linking straight into it.
- **Getting between them.** The location name in the top bar opens a menu with the other locations and "Corp view". The corp view has "Go to a location". People with one location land in it; people with several land on the corp view.
- **Access is unchanged.** The corp view reads as the signed-in person, so it only ever shows locations they have a role at, and food cost only where they buy or manage. There is no separate "corp" role yet; someone who should see everything is given a role at each location.

## 2026-12-09 — Demo mode

- **What it is.** Two made-up locations (Demo Bun Kitchen, Demo Bao House) with made-up suppliers, items, prices, counts, orders, a short delivery, invoices waiting, recipes and two weeks of sales. Opened from the location menu or `/demo`. A yellow "Demo mode" strip shows on every demo screen.
- **All invented.** No real supplier names, codes, prices or invoices are in the demo (repo rule). It mirrors the shape of Bun's operation, not its data.
- **Kept apart.** Demo locations carry `location.is_demo`. They never appear in the real corp view, the front door or the real location switcher, and real locations never appear in the demo.
- **Built through the normal code.** The demo is filled by the same functions the screens use, as the signed-in person, so every check and security rule applies and the demo behaves like the real app. Only creating the two locations and granting the roles uses server access, and only for locations flagged demo.
- **Who can open it.** Anyone who already has a role at a real location. Only an admin can start the demo over (old demo locations are switched off, not deleted).

## 2026-12-09 — Count units are a list the admin sets

- **No free typing.** "Counted in" and the extra count units on an item are picked from the location's list (`location.count_units`), which only an admin changes, in Settings. This stops "cs", "case" and "Cases" being three different units.
- **Starting list:** each, lb, oz, case, pack, dozen, bottle, gallon, bag, box.
- **Enforced when saving,** not just on the screen. A spreadsheet import with a unit that is not on the list is refused whole, with the unknown units named.
- **Taking a unit off the list** does not change items that already use it; it only stops new use.

## 2026-12-09 — Order amounts follow daily use and delivery days

- **Delivery timing.** Each supplier now has "days until delivery" (default 1) next to its order days and cutoff. From these the order screen works out the next day an order can go in, when it arrives, and when the delivery after that arrives.
- **How much to order.** Where there are at least 14 days of posted invoices, the amount is: daily use x days until the delivery after next, plus the item's minimum as a cushion, less on hand and on order, rounded up to whole packs. Without that history it is still fill-to-par.
- **Daily use = what was bought.** Average bought per day over the last 28 days of posted invoices. It is not yet what was sold (that needs recipes and Toast sales for every item) and it does not know about busy days.
- **Shown on each line:** use per day, days of stock left, a warning when stock runs out before the order arrives, price change against the previous price, the last order, and another supplier that sells the same item for less per count unit.
- The sums live in `lib/ordering.ts` with their own tests.

## 2026-12-09 — Every upload takes photos and PDFs, and reads them

- **Catalog import** now takes a photo or PDF of a price list, order guide or stock sheet, as well as a CSV. The reader turns it into the same spreadsheet rows a person would paste; they are shown for checking and go through the same import checks. Rows read from a picture are never imported unseen.
- **Invoices** already took PDFs and photos. **Receiving** photos stay photos (evidence), not read.
- One shared rule for uploads that get read (`lib/upload.ts`): PDF, JPG, PNG or WebP, 9 MB at most, checked by the file's first bytes.
- Reading needs `ANTHROPIC_API_KEY` set in Railway. Without it the screens say reading is not switched on and nothing breaks.

## 2026-12-09 — Stock, receiving and credit fixes from the review

- **Stock on hand** is each item's latest counted amount in each area it is kept in, plus deliveries since its newest count. An item left blank on a count sheet keeps its last counted amount; it no longer drops out. An item kept in two areas no longer has a delivery added twice.
- **Offline counts** are dated when they were counted on the phone, not when they reach the server (ignored if in the future or more than 3 days old).
- **A delivery is received once.** One submitted receipt per order (enforced by the database), and each receiving sheet carries a one-time id so a double tap saves one delivery.
- **Receiving against an order needs an amount on every line** (0 if none came). A blank is no longer taken as "all arrived". Receiving less than ordered raises the shortage alert even when nobody picks "Short".
- **Refused credits:** a product priced per lb is credited at packs x lb per pack x price; a refused line on a delivery with no order keeps the amount refused.
- **Invoices:** the same product billed on two lines is matched once against the delivery (the second line becomes a credit to review). A delivery picked by hand must be that supplier's and not already on another invoice. An older invoice posted late stays in the price history but does not replace the current price.

## 2026-12-09 — Order suggestions tightened after the review

- **Par is the floor.** Where an item has a daily use, the amount is whichever is larger: the daily-use sum or filling back to par. A slow mover bought once a month is no longer ordered down to nothing.
- **Never counted, nothing suggested.** Without a count there is no stock figure, so the order screen says so instead of showing "0 days left" and a full order.
- **One supplier per item.** An item sold by several suppliers is suggested only on its usual supplier's sheet: the one it was last ordered or invoiced from, or the cheapest if it has never been bought. The other sheets say who it is usually bought from; a buyer can still type an amount there. There is no "preferred supplier" setting yet.
- **"Below par" counts what is on order** and leaves out items never counted, on the location home, the corp view and the item list.

## 2026-12-09 — Demo mode locked down

- Everyone in a demo location is an admin, so the database now refuses adding, changing or removing people there. Only the server's own demo set-up grants demo roles.
- In a demo location each person sees only their own roles, not the emails of staff from other locations.
- Demo locations never use the paid photo/PDF reader.
- A signed-in admin cannot flip a location between real and demo or move it to another company; the database refuses it.
- A location that has been switched off can no longer be opened.

## 2026-12-09 — Walk order for count sheets

- Each storage area has a "walk order" screen (Storage areas, then the item count link). Number the items in the order you pass them and the count sheet follows it. Shelves inside an area are not used yet; one ordered list per area is enough for now.

## 2026-12-09 — Credits can be added by hand

- The Credits screen has an "Add a credit" form for anything the automatic rules do not cover: damaged goods, a wrong item, a substitution, a short delivery, or a price that was not agreed. It needs a supplier, a reason, an amount and a note. Buyers, managers and admins only.
- A line marked damaged or wrong at the door does not create a credit by itself, because the amount owed is not known at that point.

## 2026-12-09 — Daily use from counts, a read cap, and list search

- **Daily use comes from counts first.** For each item: first count in the last four weeks + deliveries since − latest count, divided by the days between. It needs at least a week between those counts. Where there are not enough counts, it falls back to the average bought per day. The order screen says which one was used. It is an average across the period; day-of-week patterns are not used yet.
- **Paid reads are capped** at 150 photos/PDFs per location in any 24 hours (set `AI_READS_PER_DAY` in Railway to change it). Past the cap the file is still kept and the invoice is typed in.
- **Search** on the items list, the order sheet and the receiving sheet once a list has 8 or more rows. It only hides rows; anything typed in a hidden row is still saved.

## 2026-12-09 — New items from invoice lines, and forms that keep what was typed

- **New item from an invoice line.** An unmatched line on the invoice review screen has an "Add it from this line" form. It first offers the closest items already in the catalog (including the same thing from another supplier); only if the person says it is new does it create an item. The supplier's code, description and pack come from the line. A new item is unreviewed and does not feed plate costs until checked. The match is remembered for the next invoice. Nothing is created without a person pressing the button.
- **Forms keep what was typed** when the page comes back with an error (receiving, new order, item, supplier, add credit). It is held in the browser tab only. Photos cannot be kept and must be chosen again.

## 2026-12-09 — Weekly food cost from stock

- The Food cost screen now also shows the last 7 days worked out from counts: stock at the start + deliveries − stock now, over sales. This is what actually went out (sold, wasted or given away) and is not thrown off by a big delivery landing just before the week ends. The purchases figure stays as the day-to-day guide.
- Stock is valued at today's price for both ends (no FIFO or average costing yet; a valuation method is still to be decided with the accountant).
- Only food and drink items counted at or before the start of the week, and with a price, are included. The screen says how many are left out, and names items counted higher than is possible.

## 2026-12-09 — Checked: BUN OS requires a confirmed email

- Read from BUN OS's public sign-in settings (with the publishable key): sign-ups are open, but email auto-confirm is off, so a new sign-up must click the emailed link (or use Google) before the email counts as confirmed. Urbantory only hands out invited roles to a confirmed email, so an outsider cannot register someone's address and take their role. If BUN OS ever turns auto-confirm on, this stops being true.
- Checked on the live site without signing in: pages redirect to the sign-in page, and "Continue with Google" reaches Google's own sign-in page. The return trip after choosing an account still needs a real person to try it.

## 2026-12-09 — Smaller review items

- **Warm deliveries.** Cold food accepted above 41°F raises a "Cold food arrived warm" alert. 41°F is the usual cold-holding line; frozen food has no separate limit yet. Confirm the figure against the local health code.
- **Invoice money is for buyers and up.** Counters and receivers can no longer read invoices, invoice lines or credits; the database refuses it.
- **Waste log.** Anyone at a location can log what was thrown away (item, amount in its base unit, reason). It does not change stock; the next count does. Buyers and up see the dollar value.
- **Sign-in limit per account** as well as per network address, and the typed email is no longer written to the server log on a failed sign-in. The limit is still held in memory per server.
- **Orders can be changed until they are sent.** Amounts can be edited or a line removed while an order is waiting for approval or approved. Where the location needs a manager's approval, a buyer's change sends it back for approval.
- **"All arrived as ordered" was already one tap:** the receiving sheet opens with the ordered amounts filled in.

## 2026-12-09 — Waste log removed

- The waste log screen, its menu link and its code were removed the same day at Jack's request. The empty `waste_log` table was dropped too, once Jack said yes.

## 2026-12-09 — A new order starts from what is needed, not from a supplier

- "New order" opens one sheet across every supplier: items that need ordering are filled in at the top (most urgent first), and anything else can be found with search. Submitting makes one order per supplier, each with that supplier's next delivery date. All are created, or none.
- A summary at the top shows, per supplier, how many items, when to order, when it arrives, the rough total, and a warning when it is below their minimum.
- Ordering from a single supplier is still there, tucked under "Or order from one supplier".

## 2026-12-09 — The order sheet is item-first; the supplier is chosen after the need

- At Jack's request the new-order sheet has one row per item, not one per supplier product. Each row shows the need first (on hand, par, use per day, "need about X"), then "Order from": every supplier that sells the item, with price per count unit, pack, and arrival day. The usual supplier is chosen to start and the cheapest is marked.
- Switching supplier recalculates the packs for that supplier's pack size, unless the buyer has typed their own amount.
- Orders, receipts and invoices still reference supplier items (the hub rule is unchanged); only the buying decision moved to the item.

## 2026-12-09 — Compact data lists

- Lists of data (items, orders, invoices, credits, alerts, counts, receiving) are one bordered panel with thin lines between rows, not a stack of separate cards, so about twice as many rows fit on a phone. The style lives in one place (`.rows` in `app/globals.css`).
- Buttons, inputs, filter chips, headings and page padding were slimmed to match. Text inputs stay at 16px so phones do not zoom in on them.

## 2026-12-09 — Full-cycle test; top spend nets off credits

- `tests/db/full-cycle.test.ts` walks one product through the whole app in order: new item, count, order sheet, order, supplier link, short delivery, invoice, credit, recipe cost, food cost report, next count.
- It found one mismatch: the food cost headline subtracted credits but "top spend" showed the full billed amount. Top spend now subtracts credits too, so the two agree.

## 2026-12-09 — Supplier page shows the schedule and history, not just settings

- The top of a supplier's page shows the next order day and cutoff, when that order would arrive and the delivery after it, the last order, and (for buyers and up) what they billed in the last 30 days and credits they still owe. Counters see how many items need ordering instead of money.
- Below that: their recent orders, then each product with when it was last ordered, how many packs, and what is on hand.
- Delivery days are still worked out from order days + days until delivery; there is no separate list of delivery days to keep in step.

## 2026-12-10 — The menu sits on the left edge; layout follows the screen

- On tablets and computers the menu is pinned to the far left of the window (it used to sit inside a centered column, so on a wide screen it floated in from the edge). It now shows from tablet width up; phones keep the bottom tab bar.
- The page content starts next to the menu and gets wider on bigger screens instead of staying a narrow centered column.

## 2026-12-10 — Sending orders, supplier confirm, invoice inbox, overnight checks

- **Orders are emailed by the app** through Resend when `RESEND_API_KEY` and `ORDERS_FROM_EMAIL` are set. The order is marked sent only after the mail service accepts it; replies go to the buyer's own email. Without those settings (and for text messages) the old way stays: the buyer's own email or messages app. Text messages from the app are not built; that needs an SMS account.
- **The supplier's link has a Confirm button.** Only a sent order can be confirmed, once. The buyer sees "confirmed" on the order.
- **Invoices arrive by email** through Resend's receiving. Each site has its own inbox address (Manage). The call from Resend is refused unless its signature is valid. The sender of an email is recorded but never used to pick the supplier. Only PDFs and photos that pass the same checks as an upload are kept; a photo is kept only if the reader says it is an invoice (so logos are dropped). A repeated delivery of the same email makes no second invoice.
- **Overnight checks.** The server itself runs the clock-based alerts for every site every 15 minutes (no separate scheduler to set up), instead of only when someone opens Home or Alerts.
- **Alerts to BUN OS.** The same round posts each new alert to `BUNOS_API_URL` with `BUNOS_API_KEY` and marks it once BUN OS accepts it. This is our proposed shape (`source, id, location_id, location_name, type, title, details, created_at`); BUN OS has not agreed it yet, and nothing is sent until the two settings exist.
- **Missing-invoice reminder** is a per-site number of days (default 2, 1 to 30).
- **Food cost "what moved it"** now says how many dollars price changes added, and shows spend by category against the same number of days before.
- **The item-first order sheet** shows a running total per supplier and warns when one is below that supplier's minimum.
- Not done, on purpose: linking recipes to Toast modifiers (undecided) and a month-end sign-off step (not needed).

## 2026-12-10 — Connections screen (API keys in the app) and visible scheduled jobs

- Jack asked for a place in the app to add API keys. This changes the earlier rule "secrets only in Railway variables" for the Resend and BUN OS keys only. How it is kept safe:
  - Only a **group admin** (an admin of every real location) can open the Connections screen or change anything on it.
  - A key is **encrypted** (AES-256-GCM) before it is stored. The unlocking key (`APP_SECRETS_KEY`) is a Railway variable, so the database alone gives nothing away.
  - A saved key is **never shown again**; the screen shows its last 4 characters. Signed-in people cannot read the table at all, only the server can.
  - Each value is checked on the way in; anything that looks like a Supabase key is refused as a BUN OS key.
  - Who set or removed which key, and when, is recorded (never the value).
  - A value saved in the app wins over a Railway variable of the same name. The database password, the BUN OS sign-in key and the Anthropic key stay in Railway only.
- **Scheduled jobs** are listed on the same screen with their schedule, last run and result, and a Run now button. The server starts them itself every 15 minutes; no outside scheduler.
- Test buttons: send a test email to yourself, and send a test alert to BUN OS.

## 2026-12-10 — Alerts screen and tables

- Alerts are grouped (Deliveries, Stock, Invoices and prices) with a count bar on top, an icon colored by urgency, one main action and a Done button per row. Dealt-with alerts fold away at the bottom.
- Where a record has several fields per line, it is shown as a real table with a header row (class `sheet`), not as a stack of forms. First uses: "Where you buy it" on an item (editable in place, with price per count unit and the cheapest marked) and the products on a supplier page.

## 2026-12-10 — Menu items, modifiers and prices from Toast

- The app pulls each site's published menu from Toast (Menus API V2) every hour: items, modifier options and their prices. It only reads; it never changes anything in Toast.
- Connection: Toast API address, client ID and client secret on the Connections screen (encrypted like the others). The address is not guessed: Toast gives it to each customer. Each site's Toast restaurant ID is a setting under Manage.
- Following Toast's advice, the app first asks whether the menu changed and only downloads it when it has; one sign-in token is shared by all sites.
- A recipe can be tied to the Toast item or modifier it is sold as ("Sold in Toast as"). Its menu price then follows Toast. This settles the earlier open point about modifiers: they are listed and can be tied, nothing forces it.
- Where Toast has no single price (by size, by time, set at the till) the price is left empty and shown as such, never guessed. Size-by-size prices are not broken out yet.
- Something taken off the Toast menu is kept and marked "off the menu", so recipe links survive. An empty answer from Toast changes nothing.
- People cannot edit the stored Toast menu; only the server writes it.
- Not built yet: daily sales from Toast (the sales figure is still typed in). That needs Toast's orders permission and its own check of how Toast reports net sales.

## 2026-12-10 — Lists are tables; no month-end lock

- Items, storage areas, credits, recipe ingredients, people and roles, and invoice lines are now tables with columns (the same "sheet" look as the item page), with an add row in the table instead of a separate form card. On a phone the table scrolls sideways.
- Month-end sign-off and locking of counts was removed from the app at Jack's request. Counts are daily and weekly only. The database still understands a locked count (nothing was dropped), but no screen creates one.

## 2026-12-10 — Invoice search and archive

- The invoice list opens on "To do" (anything still waiting on someone). Posted invoices are the archive, under "Posted"; duplicates and rejected have their own view.
- Search looks at supplier, invoice number, product names and codes on the lines, and exact amounts. It can be narrowed by supplier and by invoice date. 50 per page.

## 2026-12-10 — What the MarketMan rehearsal changed

A week of Bun's real catalog and orders was replayed locally (`trial/`, data kept outside the repository). It found these, now fixed:

- **Speed with a real catalog (about 1,400 items).** Security rules work out the person's locations once per query instead of once per row. The alert check works out deliveries once per run. The Items list is searched and paged in the database (100 a page). The New order sheet is built in two queries for all suppliers, shows what needs ordering, and anything else is added by searching.
- **Catalog import.** Other systems' unit names are understood ("EA", "gal", "cs", "dz"...). A unit the location does not have is added when an admin imports, and refused with an explanation for anyone else. A supplier code that two different items share no longer refuses the whole file: the second product comes in without the code and is listed for a person to settle. New optional columns: Storage area (creates the area if a manager or admin imports) and On hand (becomes the item's first count only; never overwrites a real count).
- **Matching invoice lines.** A supplier code is not trusted when the printed name is exactly a different product of the same supplier (old catalogs reuse codes). The line goes to a person and the answer is saved. Before this, such lines matched the wrong product and raised false "billed, not received" credits.
- The rehearsal prints each real order as a PDF invoice and reads it with the app's own reader, so reading is tested for real. The reader's key is lent to the local run by Railway and never stored; every other Railway setting is dropped before the app code loads, so the rehearsal cannot reach the live database.
- **Suppliers' own invoice files (15 real PDFs, read locally).** Two more gaps showed and were fixed: a supplier is now recognised when its printed name differs from the catalog only by spaces, punctuation or company words (LLC, Inc, Distribution...), and when a person chooses the supplier for an invoice the printed name is remembered for next time; "BG" (bag) is a pack, and "PC" on something counted by weight means the pack.

## 2026-12-10 — Food cost is shown as margins; sales are not tracked

Jack: "We don't care about sales" and "food costs will all be margins". Food cost is now margin per dish: menu price (from Toast's menu) less plate cost, in dollars and as a share of the price, with an average per location. The Food cost screen became Margins; the daily sales form and the food cost % of sales are gone from every screen, and the Toast daily sales import will not be built. The `sales_day` table and its functions are left in place unused (no data is dropped). The average is a plain average across dishes, since without sales there is nothing to weight it by.

## 2026-12-10 — Margins are for pricing and for catching margin creep

Jack: the point of food cost here is "help pricing items and ensuring there is no margin creep". So: a site has a target margin (% of the menu price) and a dish can have its own, as a percent or as dollars per dish. The Margins screen and the recipe show the price that would meet the target, list dishes below target first, and show how far the plate cost has moved in 30 days while the menu price stood still. A dish that falls below its target raises a "Margin below target" alert, once, which closes itself when the dish is back on target. No target is set by default: the numbers are Jack's to choose.

## 2026-12-11 — Tables, editable orders, and a count sheet that says what is counted

Jack asked for screens that read like tables instead of stacked cards. New order, an order's lines, the orders, suppliers, recipes and received-deliveries lists and the count sheet are now tables. An order can be changed until it is sent: amounts, items on and off (from the same supplier), delivery date and note. A sent order still cannot be changed (cancel and re-order), as before. The count sheet shows each item's category, how each supplier packs it, what a bigger unit holds ("case = 24 each"), the last count and par. The all-locations page shows each alert's details.

## 2026-12-11 — Margins are per dish only; waste % on each recipe ingredient

Jack: "We're just doing per item. We're not doing what the spend is overall... We're just tracking the recipes and how much it costs", and each ingredient needs a waste percentage ("cucumbers, 0.8 of a pound plus 2% waste"). The Margins screen now shows only dishes (price, cost, margin, target, price to meet it, cost movement); the spend sections (used from counts, what moved costs, by category, biggest spend, bought by day) are gone, and the all-locations page shows dishes below target instead of money bought. Each recipe ingredient has a waste %, added on top of the amount: 0.8 lb at 2% costs as 0.816 lb. The recipe shows each ingredient's cost, and amount and waste can be changed on the line. The spend functions are left in the code, unused.

## 2026-12-14 — New sign-ins show up for admins; company settings live with the company

Jack: "If someone logs in, creates an account, they should show up in people so that I could add them easily", and "corp settings should be in corp, location only settings in location".

- **Waiting people.** When a signed-in person with a BUN OS-confirmed email lands on the "no access yet" page, the server records them in `waiting_person` (id, email, first and last seen). The table has no location, because the person has none yet; nobody can read it directly. Admins of a real location see the newest 50 through `app.list_waiting_people`, add one with a role (`app.add_waiting_person`, live at once) or hide one (`app.dismiss_waiting_person`). Anyone who already holds or is waiting on a role by email is left off. An unconfirmed email is never recorded, so the list cannot show an address someone merely typed. BUN OS lets anyone register, which is why Hide exists.
- **Any location admin sees every waiting person**, since a newcomer has not said which location they belong to.
- **Company settings page** (`/corp/settings`, in the All locations menu): new people (pick location and role), the company name, and a link to Connections for group admins. The location's Manage screen keeps only that location's settings and people; the company name is shown there read-only. Still to decide with Jack: whether any other per-location setting (price-alert %, target margin, count units) should become a company-wide default.
- Google sign-in returning to BUN OS instead of this app is a BUN OS Supabase setting (this app's `/api/auth/callback` must be on its redirect allow-list), not a code fault here.

## 2026-12-14 (later) — uploads, unordered deliveries, prep items

- **Every upload takes a phone photo.** Invoice and price-list pickers accept PDF or any picture, so a phone offers its camera. Photos are made smaller (and HEIC turned into JPG) on the phone before sending. The server decides what a file is from its first bytes only, never from the type the phone claims.
- **Upload and sign-out redirects are paths, not full addresses.** Behind the host's proxy the server does not reliably know its public address.
- **Something not ordered can be received on an order's delivery.** The order's receiving sheet has a fold-out with the supplier's other products. Those lines are saved with no ordered amount, so they raise stock but never count as a shortage.
- **Prep items.** A recipe is either a menu item or a prep item (tomato slices cut from tomatoes). When what goes in and what comes out are both weights (or both volumes) the recipe shows the share lost to trim. The cost per unit already includes it because cost = batch cost / yield.
- Open (asked Jack): what "ordering or not" for certain vendors/items should mean; where the MarketMan scrape should go; how often vendor price-check emails go out.

## 2026-12-14 (evening) — choosing what to order, price checks, photos everywhere

Jack: "there needs to be a way to only select certain vendors to order and certain items to order. Just because they're below par doesn't mean we want to order them necessarily right away"; price-check email "by default monthly, and then we'll be able to change the default as well as change per specific vendor"; Add invoice "brought me to a local host"; receiving and invoices must take "an image from a phone or computer".

- **Order sheet ticks.** Each supplier is a tick box above the sheet and each item has a tick in its row. Anything unticked stays on the sheet, dimmed, and is left off the orders and the totals. Nothing is saved: it is a choice for this order only.
- **Price checks.** `price_check` + `price_check_line` snapshot the prices of everything bought from a supplier. The supplier opens `/p/<token>` (no sign-in, same idea as an order link, answerable once, for 60 days) and presses "No changes" or types new prices. **Their answer never changes the catalog by itself**: a buyer sees was/now on the supplier's page and presses "Use these prices" (writes price history as a manual price) or "Set aside". Rhythm: `location.price_check_days` (default 30, admin changes it under Manage) and `supplier.price_check_days` (null = the location's, 0 = never). A daily job emails the due ones, 25 at most per run, only when email sending is connected; until then the supplier's page shows "Due now" and the message to send from your own email app.
- **Add invoice went to localhost** because the redirect was built from the server's idea of its own address. Fixed by redirecting to a path (deployed in 5eb2978).
- **Photos.** Door photos now offer the camera, the photo library or a file (no longer camera-only), and the server decides the type from the bytes. An invoice with no original can have a PDF or photo added afterwards (kept, not read).

## 2026-12-14 — Import wizard

Jack: "make an import wizard that allows the user to confirm the data, and enter any data that we're missing."

- **Where:** Items → Import → "Step by step, from another system". Takes the four MarketMan files (items, prices, vendors, storage; told apart by what is in them, not their names) or one CSV. The quick spreadsheet import stays for short lists.
- **Held, not imported.** The upload sits in `catalog_import` / `catalog_import_row` (per location; buyer, manager, admin only) while a person checks it. The catalog is only written on the last step, through the same `importCatalog` the spreadsheet uses, all or nothing. A person can leave and come back. The held rows are deleted once the import is finished or thrown away.
- **Five steps:** Suppliers (contact, how orders are sent, order days, cutoff, minimum) → Kinds (food / beverage / packaging / supplies per category, plus storage areas) → Items (name, kind, count unit, par, min, where kept) → Pack sizes (supplier products) → Review. Every step marks what is missing; the review lists it all with links back.
- **What starts ticked:** only items the kitchen stocks (a par, a storage area, or a count). One-off purchases and fees start left out and can be ticked in bulk by search.
- **Guesses are marked as guesses.** MarketMan has no cost group, so the kind is guessed from the category and must be confirmed: the import refuses to run while any ticked item's kind is still a guess. A pack size worked out from prices (pack price over price per unit) is flagged until a person saves it. Where several suppliers sell one item, the item's price per unit is only a hint: taken when it lands on a whole pack, or as "by weight" for lb items near 1. No pack size → the product is left out and counted.
- **Only hard stop:** unconfirmed kinds. Missing par, area, supplier contact or pack size can be finished later in Items and Suppliers.
- **One cutoff per supplier:** MarketMan has one per day; the earliest is taken.
- **Never overwritten:** suppliers and items already in Urbantory are left as they are (shown as "already here"). New items still arrive "not reviewed".
- **Stock numbers** from the file become opening counts only if ticked on the review step (off by default: they go stale within a day).

## 2026-12-16 — BrighterStack support chat

- The chat from portal.brighterstack.com is on every signed-in screen, never on the sign-in page or supplier links (`/o`, `/p`).
- `/api/support-token` signs a one-hour pass (id, name, email) with `BRIGHTERSTACK_WIDGET_SECRET`, a Railway variable. Only for an email BUN OS has confirmed, because the portal lets people in by email domain. No secret, no chat.
- The chat is told which screen the person is on, without the part after "?".
- On phones it opens from the account menu ("Support"), so the button does not cover Count and Receive.

## 2026-12-16 — Many invoices at once

For now the accountant uploads invoices by hand; suppliers' invoices are not coming in by email yet (Jack).

- **Add invoices takes up to 60 files.** One file works as before: it is read while you wait and opens. Several are sent one by one, kept in `invoice_upload`, and read by the server two at a time, so the page can be closed once they are sent.
- **Nothing is lost:** a restart mid-read is picked up by the background round; a failed read is tried once more, then the file is kept as an invoice to type in. When the day's reading limit is reached the rest wait and go on by themselves.
- **One file, one invoice:** the invoice and the "done" mark are saved together. The invoice is made as the person who uploaded it, so their role is checked again at that moment.
- Files that are not invoices are listed as "Not added" with the reason.

## 2026-12-16 — Waiting for invoice

- Invoices has a "Waiting for invoice" tab: every received delivery with no invoice matched to it, longest wait first, with the order total and the supplier's phone and email. Red once past the location's "Chase a missing invoice after" days (Manage), the same number the alert uses.
- "Maybe this one" points at an invoice from the same supplier, dated within 10 days, that is not tied to a delivery (it is only matched by itself when there is exactly one delivery it can belong to).
- It only knows about deliveries received in Urbantory.

## 2026-12-16 — Automatic price checks start switched off

- `location.price_check_days` now defaults to 0 (never), and every real location was set to 0. Email sending had just been connected, so loading the catalog would have emailed every supplier within a day. An admin turns it on under Manage when the catalog is checked. Replaces the monthly default of 2026-12-14.

## 2026-12-17 — People live in Company settings; access is picked up on any screen

- People and roles for every location are managed in one list under Corp view → Company settings. Manage, inside a location, only has that location's own settings. Roles are still per location, and an admin only sees and changes people at locations they are an admin of.
- A role given by email used to start only when the person opened the home page or Corp view, so someone who signed in through a direct link saw "page not found". Now every location screen picks it up first. Someone with no access anywhere is sent to the home page, which says so and puts them on the admins' list.
