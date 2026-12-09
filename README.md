# Urban Group Inventory & Purchasing

Inventory, purchasing, invoices and food cost for Urban Group restaurants. Working title only. See `CLAUDE.md` for what this is and how it should be built, and `docs/DECISIONS.md` for design choices.

## Where things are

| Folder | What's in it |
|---|---|
| `app/` | The web app (Next.js) |
| `lib/catalog/` | Supplier-code matching and pack-size checks used by the import |
| `supabase/migrations/` | The database: tables, change log, security rules |
| `tests/db/` | Tests that run the migrations and check the security rules |
| `docs/` | Decision log |

## Commands

```bash
npm ci             # install
npm run dev        # run the app at http://localhost:3000
npm test           # run all tests (no database setup needed)
npm run typecheck
npm run lint
npm run build
```

## Setup

Copy `.env.example` to `.env.local` and fill it in. Nothing needs these values yet.

## Status: phase 1 (setup)

Done: app scaffold, database schema, security rules, change log, supplier-code and pack-size checks.

Waiting on:

- BUN OS repo access and how its accounts work (for sign-in)
- List of Urban Group sites and legal entities
- A MarketMan export (to build the catalog import against its real columns)
- A Supabase project for this app (to apply the migrations)
