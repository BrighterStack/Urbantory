# Urban Group Inventory & Purchasing

Inventory, purchasing, invoices and food cost for Urban Group restaurants. Working title only. See `CLAUDE.md` for what this is and how it should be built, and `docs/DECISIONS.md` for design choices.

## Where things are

| Folder | What's in it |
|---|---|
| `app/` | The web app (Next.js) |
| `lib/auth/`, `proxy.ts` | Sign-in with BUN OS accounts and the sign-in gate on every page |
| `lib/db.ts` | Database access that always runs with the security rules on |
| `lib/catalog/` | Supplier-code matching and pack-size checks used by the import |
| `supabase/migrations/` | The database: tables, change log, security rules |
| `db/`, `scripts/` | What the Railway database needs on top of the migrations, and the command that applies them |
| `tests/db/` | Tests that run the migrations and check the security rules |
| `docs/` | Decision log |

## Commands

```bash
npm ci             # install
npm run dev        # run the app at http://localhost:3000
npm test           # run all tests (no database setup needed)
npm run db:migrate # apply new migrations to the Railway database
npm run typecheck
npm run lint
npm run build
```

## Setup

Copy `.env.example` to `.env.local` and fill it in. Sign-in needs `BUNOS_SUPABASE_URL` and `BUNOS_SUPABASE_PUBLISHABLE_KEY`; without them the sign-in page says it is not set up.

## Sign-in

People sign in with their BUN OS email and password. The check is made against BUN OS’s Supabase from the server; this app holds only BUN OS’s public key and never a password. What someone can do here is decided by this app’s own roles, per site. A BUN OS account with no role here sees nothing. Details and open items are in `docs/DECISIONS.md`.

## Database

For now the database is Postgres on Railway (project **Urbantory**, service **Postgres**). It is private: it cannot be reached from the internet. `npm run db:migrate` sends any new migration files to it through the Railway command line tool, so you need `railway` installed, logged in, and this folder linked to the Urbantory project.

The plan is to move to Supabase once sign-in is being built. The migration files are the same either way.

## Status: phase 1 (setup)

Done: app scaffold, database schema, security rules, change log, supplier-code and pack-size checks, database live on Railway (empty), sign-in with BUN OS email and password (needs the two BUN OS values set on Railway).

Waiting on:

- BUN OS Supabase address and publishable key set on Railway; first admin’s email
- List of Urban Group sites and legal entities
- A MarketMan export (to build the catalog import against its real columns)
