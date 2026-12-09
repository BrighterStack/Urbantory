-- The units items can be counted in are a list the location's admin sets, so they are picked,
-- not typed (no more "cs" / "case" / "Cases" for the same thing).
alter table public.location
  add column count_units text[] not null default '{each,lb,oz,case,pack,dozen,bottle,gallon,bag,box}'
  check (cardinality(count_units) between 1 and 40);
