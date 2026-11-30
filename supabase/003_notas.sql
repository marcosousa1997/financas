-- Nota livre em cada movimento (ex.: a que se deve uma transferência)
alter table public.transactions add column if not exists note text;
