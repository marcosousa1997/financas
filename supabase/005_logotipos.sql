-- Imagens de logótipo escolhidas por ti, para comerciantes cujo site não tem logótipo.
-- Uma linha por comerciante (chave = início da descrição do movimento); a imagem é um JPEG pequeno (128 px) em base64.
create table if not exists public.merchant_logos (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  k          text not null check (length(k) between 3 and 40),
  img        text not null check (length(img) < 200000 and img like 'data:image/%'),
  updated_at timestamptz not null default now(),
  primary key (user_id, k)
);

drop trigger if exists merchant_logos_touch on public.merchant_logos;
create trigger merchant_logos_touch before update on public.merchant_logos for each row execute function public.touch_updated_at();

alter table public.merchant_logos enable row level security;
drop policy if exists "logo_select" on public.merchant_logos;
drop policy if exists "logo_insert" on public.merchant_logos;
drop policy if exists "logo_update" on public.merchant_logos;
drop policy if exists "logo_delete" on public.merchant_logos;
create policy "logo_select" on public.merchant_logos for select to authenticated using ((select auth.uid()) = user_id);
create policy "logo_insert" on public.merchant_logos for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "logo_update" on public.merchant_logos for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "logo_delete" on public.merchant_logos for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.merchant_logos from anon;
grant select, insert, update, delete on public.merchant_logos to authenticated;
