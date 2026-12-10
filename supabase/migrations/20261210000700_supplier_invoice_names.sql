-- Suppliers print their name on invoices differently from how it is kept in the catalog
-- ("Example Foods LLC" on paper, "EXAMPLE DISTRIBUTION" in the catalog). When a person chooses
-- the supplier for an invoice, the printed name is remembered here so the next one is recognised.
alter table public.supplier add column invoice_names text[] not null default '{}'
  check (cardinality(invoice_names) <= 20);
