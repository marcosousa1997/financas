-- Contas múltiplas: cada movimento passa a indicar a conta.
-- Os movimentos que já existem ficam na conta pessoal.
alter table public.transactions add column if not exists account text not null default 'pessoal';
