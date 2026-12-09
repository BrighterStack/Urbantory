-- A new kind of alert: cold food that arrived too warm. (Added on its own so the next migration can use it.)
alter type public.alert_type add value if not exists 'warm_delivery';
