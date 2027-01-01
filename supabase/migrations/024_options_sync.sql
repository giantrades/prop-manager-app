-- 024 — Opções: pernas (posições/estratégias) e templates customizados sincronizam.
-- `option_chain` continua local-only (cache volátil de cotações, ver 01-DATA_CONTRACT).
-- Idempotente: pode rodar via supabase db push ou SQL Editor.

create table if not exists public.option_legs (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id text,
  underlying text not null,
  symbol text not null,
  "right" text not null,
  strike numeric not null default 0,
  expiry text not null,
  expiry_time timestamptz,
  qty numeric not null default 0,
  multiplier numeric not null default 1,
  entry_price numeric not null default 0,
  entry_datetime timestamptz,
  exit_price numeric,
  exit_datetime timestamptz,
  fees numeric not null default 0,
  iv_entry numeric,
  iv_exit numeric,
  greeks_entry jsonb,
  group_id text,
  strategy_id text,
  source text not null default 'manual',
  quantower_id text,
  tags jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null,
  device_id text not null default 'legacy',
  version integer not null default 1
);
create index if not exists idx_option_legs_user on public.option_legs(user_id);
create index if not exists idx_option_legs_user_underlying on public.option_legs(user_id, underlying);
create index if not exists idx_option_legs_user_group on public.option_legs(user_id, group_id);
alter table public.option_legs enable row level security;
drop policy if exists "Users manage own option_legs" on public.option_legs;
create policy "Users manage own option_legs" on public.option_legs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.option_templates (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  category text not null default 'up',
  legs jsonb not null default '[]'::jsonb,
  description text,
  updated_at timestamptz not null,
  device_id text not null default 'legacy',
  version integer not null default 1
);
create index if not exists idx_option_templates_user on public.option_templates(user_id);
alter table public.option_templates enable row level security;
drop policy if exists "Users manage own option_templates" on public.option_templates;
create policy "Users manage own option_templates" on public.option_templates
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Realtime (ignora se a publicação não existir ou já tiver a tabela).
do $$
declare
  t text;
  tabelas text[] := array['option_legs', 'option_templates'];
begin
  foreach t in array tabelas loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception
      when duplicate_object then null;
      when undefined_object then null;
    end;
  end loop;
end $$;
