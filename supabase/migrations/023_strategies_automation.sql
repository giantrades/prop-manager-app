-- 023 — Estratégias, RuleVersions e Robôs (Automation).
-- Local-only stores become synced control-plane data between app and Python services.
-- Campos complexos (symbols, tags, ai_reported_metrics, spec) são JSONB; camelCase interno preservado.
-- Idempotente: pode rodar via supabase db push ou SQL Editor.

create table if not exists public.strategies (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text,
  thesis text,
  rules text,
  timeframe text,
  symbols jsonb not null default '[]'::jsonb,
  status text not null default 'research',
  tags jsonb not null default '[]'::jsonb,
  ai_review text,
  ai_review_updated_at timestamptz,
  ai_reported_metrics jsonb,
  created_at timestamptz,
  updated_at timestamptz not null,
  device_id text not null,
  version integer not null default 1
);
-- Compatibilidade com tabela legada `strategies` (id, user_id, name, description, rules jsonb,
-- created_at, updated_at): adiciona colunas novas sem apagar dados e converte `rules` para TEXT.
alter table public.strategies add column if not exists thesis text;
alter table public.strategies add column if not exists timeframe text;
alter table public.strategies add column if not exists symbols jsonb not null default '[]'::jsonb;
alter table public.strategies add column if not exists status text not null default 'research';
alter table public.strategies add column if not exists tags jsonb not null default '[]'::jsonb;
alter table public.strategies add column if not exists ai_review text;
alter table public.strategies add column if not exists ai_review_updated_at timestamptz;
alter table public.strategies add column if not exists ai_reported_metrics jsonb;
alter table public.strategies add column if not exists device_id text not null default 'legacy';
alter table public.strategies add column if not exists version integer not null default 1;
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'strategies'
      and column_name = 'rules' and data_type = 'jsonb'
  ) then
    execute 'alter table public.strategies alter column rules type text using rules::text';
  end if;
end $$;
update public.strategies set updated_at = coalesce(updated_at, now()) where updated_at is null;
create index if not exists idx_strategies_user on public.strategies(user_id);
create index if not exists idx_strategies_user_status on public.strategies(user_id, status);
alter table public.strategies enable row level security;
drop policy if exists "Users manage own strategies" on public.strategies;
create policy "Users manage own strategies" on public.strategies
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.robots (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  strategy_id text,
  account_id text,
  capital numeric not null default 0,
  status text not null default 'draft',
  symbol text,
  timeframe text,
  max_risk_per_trade_pct numeric,
  max_daily_loss_pct numeric,
  notes text,
  created_at timestamptz,
  updated_at timestamptz not null,
  device_id text not null,
  version integer not null default 1
);
create index if not exists idx_robots_user on public.robots(user_id);
create index if not exists idx_robots_user_strategy on public.robots(user_id, strategy_id);
alter table public.robots enable row level security;
drop policy if exists "Users manage own robots" on public.robots;
create policy "Users manage own robots" on public.robots
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.strategy_rules (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  strategy_id text not null,
  rule_version text not null,
  label text,
  status text not null default 'draft',
  source text not null default 'manual',
  ai_notes text,
  spec jsonb not null,
  created_at timestamptz,
  approved_at timestamptz,
  updated_at timestamptz not null,
  device_id text not null,
  version integer not null default 1
);
create index if not exists idx_strategy_rules_user on public.strategy_rules(user_id);
create index if not exists idx_strategy_rules_user_strategy on public.strategy_rules(user_id, strategy_id);
alter table public.strategy_rules enable row level security;
drop policy if exists "Users manage own strategy_rules" on public.strategy_rules;
create policy "Users manage own strategy_rules" on public.strategy_rules
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Realtime (ignora se a publicação não existir ou já tiver a tabela).
do $$
declare
  t text;
  tabelas text[] := array['strategies', 'robots', 'strategy_rules'];
begin
  foreach t in array tabelas loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception
      when duplicate_object then null;
      when undefined_object then null;
    end;
    begin
      execute format('alter table public.%I replica identity full', t);
    exception when others then null;
    end;
  end loop;
end $$;
