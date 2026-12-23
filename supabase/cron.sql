-- Finanças: de hora a hora (minuto 5) envia os avisos que a app deixou marcados em settings.agenda.
-- Corre depois de publicares a função "financas". Voltar a correr substitui o anterior.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('financas-avisos', '5 * * * *', $$
  select net.http_post(
    url := 'https://zvslipelruclvtfjwjqa.supabase.co/functions/v1/financas?run=1',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{}'::jsonb, timeout_milliseconds := 60000)
  where exists (select 1 from public.user_settings where jsonb_typeof(data->'agenda') = 'array' and data->'agenda' <> '[]'::jsonb)
     or exists (select 1 from public.fin_bank where session_id is not null)
$$);
