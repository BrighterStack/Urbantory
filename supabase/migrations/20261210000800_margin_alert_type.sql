-- A dish whose margin has fallen below its target.
alter type public.alert_type add value if not exists 'margin_below_target';
