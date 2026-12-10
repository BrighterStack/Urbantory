-- The overnight/home-page alert check worked out "delivered since the last count" again for
-- every item whenever the database had no fresh statistics (a newly loaded catalog): 26 seconds
-- with a real catalog. It is now worked out once per run, whatever the statistics say.
-- Nothing about which alerts are raised changes.
do $$
declare
  def text;
begin
  select pg_get_functiondef(p.oid) into def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'app' and p.proname = 'raise_due_alerts';
  if def is null or position('received as (' in def) = 0 then
    raise exception 'raise_due_alerts is not in the shape this migration expects';
  end if;
  execute replace(def, 'received as (', 'received as materialized (');
end;
$$;
