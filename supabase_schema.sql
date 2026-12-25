-- Aman dijalankan ulang, termasuk di atas skema lama.
create extension if not exists "pgcrypto";
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade, full_name text,
  role text not null default 'viewer' check (role in ('viewer','editor','admin')), created_at timestamptz not null default now());
create table if not exists public.rab_posts (
  id uuid primary key default gen_random_uuid(), name text not null unique, source text not null default 'Kas Organisasi',
  estimate_rb numeric(12,2) not null default 0 check (estimate_rb >= 0), updated_at timestamptz not null default now());
create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(), tx_date date not null,
  pos_name text not null references public.rab_posts(name) on update cascade on delete restrict,
  description text not null,
  cash_in_rb numeric(12,2) not null default 0 check (cash_in_rb >= 0),
  cash_out_rb numeric(12,2) not null default 0 check (cash_out_rb >= 0),
  proof_status text not null default 'Menunggu Nota', nota_ref text,
  created_by uuid default auth.uid() references auth.users(id), created_at timestamptz not null default now());
alter table public.transactions add column if not exists payer text, add column if not exists repaid_date date, add column if not exists proof_path text;
update public.transactions set payer = '(belum diisi)', proof_status = 'Menunggu Nota' where proof_status = 'Talangan (Belum Kembali)';
create unique index if not exists rab_name_ci on public.rab_posts (lower(name));

create table if not exists public.app_settings (id int primary key check (id = 1), locked boolean not null default false);
insert into public.app_settings (id) values (1) on conflict do nothing;
create table if not exists public.audit_log (
  id bigserial primary key, at timestamptz not null default now(), user_id uuid, tbl text, action text, old_row jsonb, new_row jsonb);

create or replace function public.my_role() returns text language sql stable security definer set search_path = public
as $$ select coalesce((select role from public.profiles where id = auth.uid()), 'viewer'); $$;

create or replace function public.new_profile() returns trigger language plpgsql security definer set search_path = public
as $$ begin insert into public.profiles (id) values (new.id) on conflict do nothing; return new; end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.new_profile();
insert into public.profiles (id) select id from auth.users on conflict do nothing;

create or replace function public.guard_and_log() returns trigger language plpgsql security definer set search_path = public
as $$ begin
  if (select locked from public.app_settings where id = 1) then raise exception 'Periode sudah dikunci'; end if;
  insert into public.audit_log (user_id, tbl, action, old_row, new_row)
  values (auth.uid(), tg_table_name, tg_op, case when tg_op <> 'INSERT' then to_jsonb(old) end, case when tg_op <> 'DELETE' then to_jsonb(new) end);
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

do $$ declare t text; p record; begin
  foreach t in array array['rab_posts','transactions'] loop
    execute format('drop trigger if exists guard_log on public.%I', t);
    execute format('create trigger guard_log before insert or update or delete on public.%I for each row execute function public.guard_and_log()', t);
  end loop;
  for p in select policyname, tablename from pg_policies where schemaname = 'public' and tablename in ('profiles','rab_posts','transactions','app_settings','audit_log') loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
  foreach t in array array['profiles','rab_posts','transactions','app_settings','audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  -- Data hanya untuk anggota yang diberi role; akun viewer juga boleh membaca.
  foreach t in array array['rab_posts','transactions'] loop
    execute format('create policy read on public.%I for select to authenticated using (true)', t);
    execute format('create policy ins on public.%I for insert to authenticated with check (public.my_role() in (''editor'',''admin''))', t);
    execute format('create policy upd on public.%I for update to authenticated using (public.my_role() in (''editor'',''admin''))', t);
    execute format('create policy del on public.%I for delete to authenticated using (public.my_role() = ''admin'')', t);
  end loop;
end $$;
create policy own on public.profiles for select to authenticated using (auth.uid() = id);
create policy read on public.app_settings for select to authenticated using (true);
create policy upd on public.app_settings for update to authenticated using (public.my_role() = 'admin');
create policy read on public.audit_log for select to authenticated using (public.my_role() = 'admin');

insert into storage.buckets (id, name, public) values ('nota','nota',false) on conflict do nothing;
drop policy if exists nota_read on storage.objects;
drop policy if exists nota_add on storage.objects;
create policy nota_read on storage.objects for select to authenticated using (bucket_id = 'nota');
create policy nota_add on storage.objects for insert to authenticated with check (bucket_id = 'nota' and public.my_role() in ('editor','admin'));
