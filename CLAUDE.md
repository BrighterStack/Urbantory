# CLAUDE.md — Urban Group Inventory & Purchasing (MarketMan replacement)

The product is named **Urbantory** (chosen 2026-12-09). Do not brand anything "UrbanMan" or anything echoing MarketMan.

## What this is

A custom replacement for MarketMan (restaurant inventory, purchasing, invoices, food cost) for Urban Group restaurants. First site: Bun Burger Kitchen, Lakewood NJ. Built by Jack Silver (BrighterStack) with Izzy Falik, who runs purchasing at Bun.

The owner (Jack) is not a hands-on coder. Explain decisions in plain language, keep the setup simple, and never leave the repo in a state that needs manual debugging.

## Decisions already made (do not reopen)

- **Standalone app, own repo and database.** Signs in with BUN OS accounts. Sends alerts and reporting to BUN OS through an API; BUN OS delivers the texts/WhatsApp.
- **All Urban Group sites.** Multi-location and multi-entity from day one. Every table carries a `location_id`. Each site has its own storage areas, counts and food cost.
- **Per-site settings:** order approval (none / manager approves) and invoice posting (auto-post clean invoices / approve all / approve above a $ amount).
- **Live food cost is the top priority feature** (phase 4): plate cost per dish updated on every invoice, shown as **margin per dish** (menu price less plate cost). Sales are not tracked: no daily sales import and no food cost % of sales (decided 2026-12-10).
- **Out of scope:** paying suppliers, paid/unpaid tracking, supplier statements, payment terms, kosher-certification tracking, catering-driven ordering, transfers between sites (skipped for now; one table to add later), labor/prime cost, accounting sync (later).

## Stack

Same as BUN OS: **Next.js + Supabase (Postgres, RLS, Storage) + Railway.** TypeScript. Mobile-first: counting and receiving happen on phones in a kitchen.

- Row-level security on every table, scoped by location and role.
- Counting must work **offline** (walk-ins have no signal) and sync later. Treat this as a first-class design problem (PWA + local queue), not an afterthought.
- Invoice reading: Claude vision on PDFs/photos, returning structured lines.

**Before writing auth code:** ask Jack for access to the BUN OS repo and confirm how BUN OS accounts work. Shared login is required; do not invent a separate user system.

## Core loop

1. **Count** — staff count stock daily by storage area on a phone.
2. **Order** — below-par list → buyer orders with fill-to-par → PO sent to supplier by email/SMS.
3. **Receive at the door** — staff check the delivery on a phone; stock goes up; order closes.
4. **Invoice** — supplier's PDF arrives by email → read → matched to items → three-way match (ordered vs. received vs. billed) → credits for anything wrong.
5. **Know** — prices → recipe plate costs → daily food cost % (with Toast sales) → alerts.

## Modules and rules

### Items, suppliers, storage
- Item: name, **cost group** (food / beverage / packaging / supplies), category, up to 4 count units, par, min, storage areas. Food cost % must exclude packaging and supplies.
- Supplier: contact, order days, cutoff time, minimum order, how they take orders (email/SMS).
- **Supplier item** (the hub): supplier's code + description, pack size and conversion to our count unit, price history, maps to exactly one item. One item can have many supplier items. Orders, receipts and invoices reference supplier items, never items directly.
- Storage: location → storage area → shelf. An item can live in several areas. Shelf order is set per area so count sheets follow the walk.

### Ordering
- Order screen per supplier: on hand vs. par, fill-to-par, quantity steppers.
- Warn before a missed cutoff or below-minimum order.
- PO goes out by email/SMS with a tracked link (so we know the supplier opened it).
- A "today" view: what's arriving, from whom, what's late.

### Receiving at the door (phone, ~2 minutes per delivery)
1. Open today's expected deliveries (a delivery with no order can still be received).
2. Check each line: ordered qty prefilled, tap to change. Catch-weight items (chicken) require the actual weight. Cold/frozen items take a temperature.
3. Mark problems: short, damaged, wrong item, substitution, refused — each with a photo. A refused item becomes a credit immediately and never enters stock.
4. Photo the driver's paperwork; record receiver's name.
5. Submit: stock goes up at last known price, order closes, shortages alert the buyer.

Rules: receiving is **required** to close an order. A receipt with no invoice after 2 days triggers a reminder. Temperature logs are sent to BUN OS (cold-chain records).

### Invoice processing (9 steps)
Steps 2–7 hold the line in a review queue until a person fixes it; the fix is saved and reused. Steps 8–9 flag and continue.

1. **Arrives** — dedicated email inbox per site (primary); photo/upload as backup.
2. **Identify supplier** — read name/address/phone from the invoice itself. Never trust filename or sender.
3. **Duplicate check** — same supplier + invoice number, or supplier + date + total.
4. **Read every line** — items, qty, unit, price, plus fees, freight, deposits, tax as their own lines (they are often in the footer, outside the item table).
5. **Totals check** — lines + fees + tax = invoice total, within 2 cents.
6. **Match line → supplier item** — normalized supplier code, then saved mapping, then name + pack size. No confident match → review queue.
7. **Convert units** — case / dozen / lb into the item's count unit.
8. **Price check** — vs. last price paid for that supplier item; flag jumps over a threshold (default %, overridable per item).
9. **Three-way match** — billed vs. received vs. ordered. Billed-not-received or refused → credit.
10. **Post** — stock value, price history, plate costs.

Code normalization matters: strip punctuation, case, leading zeros, and known supplier prefixes (real examples: `BAZCN201` on invoice = `ZCN201` in catalog; `JUI-SDL1232` = `JUISDL1232`; `029431` = `29431`).

**New items:** suggest closest existing items first (including the same product from another supplier). Never auto-create silently. An unreviewed new item cannot feed plate costs.

**Pricing:** price history per supplier item; cheapest-supplier comparison per count unit (not per case); catch-weight items priced per lb.

### Counts
- Count sheet per storage area in shelf order; mixed units (2 cases + 7 each).
- Types: daily (per person's areas) and weekly full. No month-end lock or sign-off (dropped 2026-12-10).
- Each count is checked against expected stock (last count + received − used; "used" only exists once recipes are in). A big gap asks for a recount of that item; still off → photo + note → manager's summary.
- Missed count → reminder to area owner, then manager.

### Recipes and food cost (phase 4)
- Recipes with yields, sub-recipes (sauces made in-house), linked to Toast menu items **and modifiers** (Bun's menu is modifier-heavy).
- Nightly Toast sales import per site.
- Live plate cost per dish; daily food cost %; "what moved it" (items/categories whose price or spend jumped).

### Alerts
Price jump, below par, order not received on its delivery day, failed/held invoice, missed count, count gap. Sent to BUN OS via API.

### Roles
Counter, receiver, buyer, manager/approver, admin — per site. Change log on everything (who changed what, when).

## Data model (starting point)

`location` (+ entity, per-site settings) · `storage_area` · `item` · `supplier` · `supplier_item` (+ `price_history`) · `order` + `order_line` · `receipt` + `receipt_line` · `invoice` + `invoice_line` · `credit` · `count` + `count_line` · `recipe` + `recipe_line` · `sales_day` · `alert` · `user_role` · `change_log`

## Build phases

Each phase is done when the restaurant is actually using it, not when it's coded.

1. **Setup** — repo, Supabase schema + RLS, BUN OS sign-in, locations/entities/storage areas/settings, roles, cost groups, import items/suppliers/prices/history from a MarketMan export. *Done when Izzy confirms the catalog is right.*
2. **Ordering + receiving** — order screen with supplier rules, PO send, door receiving, credits. *Done when a full week of real orders is placed and received.*
3. **Invoices + counts** — email inbox, OCR, review queue, archive/search, per-site approval, phone counts (offline). *Done when counters use it daily and invoices go in without retyping.*
4. **Recipes + live food cost + alerts** — *Done when every top seller has a live plate cost and food cost % matches MarketMan for two weeks.*
5. **Switch over** — stop using MarketMan.

Later: variance (actual vs. recipes), menu profit, waste/prep logging, accounting sync, budgets, smart ordering, transfers.

**Start with phase 1 only.** Do not scaffold later phases beyond the schema.

## Known facts about Bun (from their MarketMan account, Dec 2026)

- ~13+ suppliers, ~5 deliveries a day, ~246 invoices a month. All 15 test invoices were digital PDFs emailed by suppliers.
- OCR test: 85/85 lines read correctly across 15 invoices / 12 suppliers (not a blind test — rerun blind in the real pipeline). 62 of 85 lines had supplier codes; the rest (produce, chicken) need name matching.
- Existing data has errors to clean on import, not copy: invoices filed under the wrong supplier; wrong pack sizes (an item invoiced by the dozen stored as "8.33 × 12 EA").
- 156 orders were never received/closed in MarketMan — receiving was optional there. Adoption at the door is the main risk; keep that flow fast.
- Counts are already done daily, by person and area.
- POS is Toast.

## Open questions (ask Jack; do not guess)

- List of Urban Group sites and legal entities, and which to set up first.
- BUN OS auth details and API contract for alerts/reporting.
- Toast API access.
- Which mailbox(es) suppliers send invoices to today.
- Actual storage areas per site; count times; weekly full-count day.
- Do drivers wait during receiving? Scale and thermometer at the back door?
- Who at Bun builds the first 20 recipes.
- Thresholds: price-jump %, count-gap size.

## Working rules

- Ask before any destructive or hard-to-reverse action (schema drops, force pushes, deleting data).
- Never commit secrets. Use env vars; provide `.env.example`.
- No real supplier invoices, prices or customer data in the repo; use synthetic fixtures.
- Migrations for every schema change; no manual DB edits.
- Tests for the invoice pipeline rules (code normalization, totals check, unit conversion, three-way match) — these are where money errors happen.
- Keep a short `docs/DECISIONS.md` log when a design choice is made.
