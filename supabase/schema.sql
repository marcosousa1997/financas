-- Finanças pessoais: tabelas e regras de segurança.
-- Corre isto uma vez no Supabase: SQL Editor -> New query -> colar -> Run.

-- Movimentos: uma linha por despesa ou receita
create table if not exists public.transactions (
  id          text primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date        date not null,
  amount      numeric(12,2) not null,          -- negativo = despesa, positivo = receita
  category    text not null default '',
  description text not null default '',
  source      text not null default 'manual' check (source in ('manual','csv','bank')),
  account     text not null default 'pessoal',          -- id da conta (pessoal, conjunta, ...)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists transactions_user_date on public.transactions (user_id, date desc);

-- Definições: categorias, orçamentos, objetivos e regras automáticas (um registo por utilizador)
create table if not exists public.user_settings (
  user_id    uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- updated_at automático
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists transactions_touch on public.transactions;
create trigger transactions_touch before update on public.transactions for each row execute function public.touch_updated_at();
drop trigger if exists user_settings_touch on public.user_settings;
create trigger user_settings_touch before update on public.user_settings for each row execute function public.touch_updated_at();

-- Segurança: cada utilizador só vê e altera os seus próprios dados
alter table public.transactions  enable row level security;
alter table public.user_settings enable row level security;

drop policy if exists "tx_select" on public.transactions;
drop policy if exists "tx_insert" on public.transactions;
drop policy if exists "tx_update" on public.transactions;
drop policy if exists "tx_delete" on public.transactions;
create policy "tx_select" on public.transactions for select to authenticated using ((select auth.uid()) = user_id);
create policy "tx_insert" on public.transactions for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "tx_update" on public.transactions for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "tx_delete" on public.transactions for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "set_select" on public.user_settings;
drop policy if exists "set_insert" on public.user_settings;
drop policy if exists "set_update" on public.user_settings;
create policy "set_select" on public.user_settings for select to authenticated using ((select auth.uid()) = user_id);
create policy "set_insert" on public.user_settings for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "set_update" on public.user_settings for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Acesso pela API só para utilizadores com sessão iniciada (nunca anónimos)
revoke all on public.transactions, public.user_settings from anon;
grant select, insert, update, delete on public.transactions  to authenticated;
grant select, insert, update        on public.user_settings to authenticated;

-- Para projetos criados antes das contas múltiplas
alter table public.transactions add column if not exists account text not null default 'pessoal';

-- Notas nos movimentos
alter table public.transactions add column if not exists note text;
