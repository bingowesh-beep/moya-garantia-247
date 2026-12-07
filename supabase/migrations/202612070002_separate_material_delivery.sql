alter table public.job_agreements
  add column if not exists delivery_fee integer not null default 0
  check (delivery_fee >= 0);

alter table public.job_agreements
  add column if not exists delivery_accepted boolean not null default false;

update public.job_agreements
set agreed_total = coalesce(labor_cost,0) + coalesce(materials_cost,0) + coalesce(trip_fee,0) + coalesce(delivery_fee,0)
where delivery_fee = 0;