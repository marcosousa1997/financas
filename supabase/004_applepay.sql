-- Apple Pay: um link pessoal para a automação "Transação" dos Atalhos juntar compras à app.
-- Corre isto uma vez no Supabase: SQL Editor -> New query -> colar -> Run.
create table if not exists public.apple_pay (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token   uuid not null default gen_random_uuid()
);
alter table public.apple_pay enable row level security;   -- sem políticas: só a função (service role) lê
revoke all on public.apple_pay from anon, authenticated;
insert into public.apple_pay (user_id) select id from auth.users on conflict do nothing;
-- Ver o teu link: select token from public.apple_pay;
