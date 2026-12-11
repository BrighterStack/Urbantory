-- Waste on a recipe ingredient: the share lost to trimming, peeling or spoilage on top of what
-- goes on the plate. "0.8 lb plus 2% waste" costs as 0.8 x 1.02 lb.
alter table public.recipe_line add column waste_pct numeric(5, 2) not null default 0
  check (waste_pct >= 0 and waste_pct < 100);
