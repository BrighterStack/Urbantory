-- Which restaurant brand a location belongs to, so its screens wear that brand's colors:
-- 'bun' (black and yellow) or 'bao' (cream and red). An admin sets it on the Manage screen.
alter table public.location
  add column brand text not null default 'bun' check (brand in ('bun', 'bao'));
