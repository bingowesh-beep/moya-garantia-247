-- Выполнить целиком в Supabase SQL Editor.
create extension if not exists pgcrypto;
create table if not exists public.admins(user_id uuid primary key references auth.users(id) on delete cascade, created_at timestamptz not null default now());
create table if not exists public.warranties(
 id uuid primary key default gen_random_uuid(), warranty_number text unique not null,
 customer_name text not null, phone text not null, address text, work_type text not null,
 work_date date not null, months int not null check(months between 1 and 12), expires_at date not null,
 master_name text, status text not null default 'Действует', created_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create table if not exists public.service_requests(
 id uuid primary key default gen_random_uuid(), customer_name text not null, phone text not null,
 address text, work_type text, description text not null, status text not null default 'Новая',
 created_at timestamptz not null default now()
);
alter table public.admins enable row level security;
alter table public.warranties enable row level security;
alter table public.service_requests enable row level security;
-- Администратор может видеть список администраторов только своей учётной записью.
create policy "admin can read own admin row" on public.admins for select to authenticated using (user_id = auth.uid());
create policy "admins manage warranties" on public.warranties for all to authenticated using (exists(select 1 from public.admins a where a.user_id=auth.uid())) with check (exists(select 1 from public.admins a where a.user_id=auth.uid()));
create policy "public can submit service requests" on public.service_requests for insert to anon, authenticated with check (true);
create policy "admins manage service requests" on public.service_requests for all to authenticated using (exists(select 1 from public.admins a where a.user_id=auth.uid())) with check (exists(select 1 from public.admins a where a.user_id=auth.uid()));
create or replace function public.public_check_warranty(p_number text)
returns table(warranty_number text, work_type text, work_date date, expires_at date, status text)
language sql security definer set search_path=public as $$
 select w.warranty_number,w.work_type,w.work_date,w.expires_at,
 case when w.expires_at < current_date then 'Истекла' else w.status end
 from public.warranties w where upper(w.warranty_number)=upper(trim(p_number)) limit 1;
$$;
revoke all on function public.public_check_warranty(text) from public;
grant execute on function public.public_check_warranty(text) to anon, authenticated;
grant usage on schema public to anon, authenticated;
grant insert on public.service_requests to anon, authenticated;
grant select,insert,update,delete on public.warranties to authenticated;
grant select on public.admins to authenticated;
