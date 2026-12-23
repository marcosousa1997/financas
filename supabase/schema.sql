-- Finanças pessoais: tabelas e regras de segurança (estado atual, tudo num só ficheiro).
-- Corre isto uma vez no Supabase: SQL Editor -> New query -> colar -> Run. Pode ser repetido sem estragar nada.

-- Movimentos: uma linha por despesa ou receita
create table if not exists public.transactions (
  id          text primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date        date not null,
  amount      numeric(12,2) not null,          -- negativo = despesa, positivo = receita
  category    text not null default '',
  description text not null default '',
  source      text not null default 'manual' check (source in ('manual','csv','bank')),  -- à mão, extrato, Apple Pay
  account     text not null default 'pessoal',  -- id da conta (pessoal, conjunta, ...)
  note        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists transactions_user_date on public.transactions (user_id, date desc);

-- Definições: contas, categorias, objetivos, regras automáticas (um registo por utilizador)
create table if not exists public.user_settings (
  user_id    uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Imagens de logótipo escolhidas à mão (JPEG pequeno em base64)
create table if not exists public.merchant_logos (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  k          text not null check (length(k) between 3 and 40),
  img        text not null check (length(img) < 200000 and img like 'data:image/%'),
  updated_at timestamptz not null default now(),
  primary key (user_id, k)
);

-- Cópias automáticas semanais (a app guarda as últimas 8)
create table if not exists public.backups (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  data       jsonb not null
);
create index if not exists backups_user on public.backups (user_id, created_at desc);

-- Apple Pay: link pessoal para a automação dos Atalhos (vê-se e troca-se em Ajustes)
create table if not exists public.apple_pay (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  token   uuid not null default gen_random_uuid()
);

-- Notificações: um registo por dispositivo, e o que já foi enviado
create table if not exists public.fin_push (
  endpoint   text primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sub        jsonb not null,
  device     text not null default '',
  created_at timestamptz not null default now()
);
create table if not exists public.fin_sent (
  user_id uuid not null references auth.users(id) on delete cascade,
  k       text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, k)
);

-- updated_at automático
create or replace function public.fin_touch() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = clock_timestamp(); return new; end $$;
drop trigger if exists transactions_touch on public.transactions;
create trigger transactions_touch before update on public.transactions for each row execute function public.fin_touch();
drop trigger if exists user_settings_touch on public.user_settings;
create trigger user_settings_touch before update on public.user_settings for each row execute function public.fin_touch();
drop trigger if exists merchant_logos_touch on public.merchant_logos;
create trigger merchant_logos_touch before update on public.merchant_logos for each row execute function public.fin_touch();

-- Segurança: cada utilizador só vê e altera os seus próprios dados
alter table public.transactions   enable row level security;
alter table public.user_settings  enable row level security;
alter table public.merchant_logos enable row level security;
alter table public.backups        enable row level security;
alter table public.apple_pay      enable row level security;
alter table public.fin_push       enable row level security;
alter table public.fin_sent       enable row level security;   -- sem políticas: só a função do servidor

do $$
declare t text;
begin
  foreach t in array array['transactions','user_settings','merchant_logos','backups','apple_pay','fin_push'] loop
    execute format('drop policy if exists "fin_select" on public.%I', t);
    execute format('drop policy if exists "fin_insert" on public.%I', t);
    execute format('drop policy if exists "fin_update" on public.%I', t);
    execute format('drop policy if exists "fin_delete" on public.%I', t);
    execute format('create policy "fin_select" on public.%I for select to authenticated using ((select auth.uid()) = user_id)', t);
    execute format('create policy "fin_insert" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "fin_update" on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "fin_delete" on public.%I for delete to authenticated using ((select auth.uid()) = user_id)', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
revoke all on public.fin_sent from anon, authenticated;
grant all on public.fin_sent to service_role;

-- Cartões vistos pelo Apple Pay, para escolheres em Ajustes a que conta pertencem
create table if not exists public.fin_cards (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name    text not null,
  seen_at timestamptz not null default now(),
  primary key (user_id, name)
);
alter table public.fin_cards enable row level security;
drop policy if exists "fin_select" on public.fin_cards;
drop policy if exists "fin_delete" on public.fin_cards;
create policy "fin_select" on public.fin_cards for select to authenticated using ((select auth.uid()) = user_id);
create policy "fin_delete" on public.fin_cards for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.fin_cards from anon, authenticated;
grant select, delete on public.fin_cards to authenticated;
grant all on public.fin_cards to service_role;

-- Ligação ao banco (Enable Banking). fin_bank: sessão e contas autorizadas, só para a função do servidor.
create table if not exists public.fin_bank (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  state       text,
  state_at    timestamptz,
  session_id  text,
  valid_until timestamptz,
  accounts    jsonb not null default '[]'::jsonb,
  last_sync   timestamptz,
  last_try    timestamptz,
  last_error  text
);
alter table public.fin_bank enable row level security;   -- sem políticas: a app só vê o que a função devolve
revoke all on public.fin_bank from anon, authenticated;
grant all on public.fin_bank to service_role;

-- fin_bank_tx: movimentos lançados pelo banco, à espera de serem juntos aos teus (done = já tratado)
create table if not exists public.fin_bank_tx (
  user_id uuid not null references auth.users(id) on delete cascade,
  num     text not null,
  ref     text not null,
  d       date not null,
  a       numeric(12,2) not null,
  n       text not null default '',
  info    jsonb,
  done    boolean not null default false,
  tx      text,                                -- movimento da app a que corresponde
  seen_at timestamptz not null default now(),
  primary key (user_id, num, ref)
);
create index if not exists fin_bank_tx_todo on public.fin_bank_tx (user_id) where not done;
alter table public.fin_bank_tx enable row level security;
drop policy if exists "fin_select" on public.fin_bank_tx;
drop policy if exists "fin_update" on public.fin_bank_tx;
create policy "fin_select" on public.fin_bank_tx for select to authenticated using ((select auth.uid()) = user_id);
create policy "fin_update" on public.fin_bank_tx for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.fin_bank_tx from anon, authenticated;
grant select on public.fin_bank_tx to authenticated;
grant update (done, tx) on public.fin_bank_tx to authenticated;
grant all on public.fin_bank_tx to service_role;
