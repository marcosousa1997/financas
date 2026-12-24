# Finanças

App pessoal de finanças (PWA). O código está neste repositório e é servido pelo GitHub Pages. Os dados estão no Supabase, no mesmo projeto da app Couple, e cada conta só vê os seus.

## Peças
| Onde | O quê |
|---|---|
| `index.html` | A app toda |
| `sw.js` | Cópia para abrir sem internet e notificações. Muda a versão `V` em cada publicação |
| `lib/` | Leitor de PDF (pdf.js) e de Excel (SheetJS 0.20.3, a versão sem falhas conhecidas) |
| `quotes.json`, `scripts/`, `.github/` | Cotações dos investimentos, atualizadas nos dias úteis |
| `supabase/schema.sql` | Tabelas e permissões. Pode correr mais do que uma vez |
| `supabase/functions/financas/` | Função do servidor: compras do Apple Pay e notificações |
| `supabase/cron.sql` | Chama a função de hora a hora para enviar os avisos |

## Instalar de raiz
1. **Tabelas:** Supabase → SQL Editor → cola `supabase/schema.sql` → Run.
2. **Função:** Edge Functions → nova função chamada `financas` → cola `supabase/functions/financas/index.ts` → desliga *Verify JWT* → Deploy.
3. **Avisos:** SQL Editor → cola `supabase/cron.sql` (troca o endereço do projeto) → Run.
4. **Conta:** Authentication → Users → Add user, com *Auto Confirm User*. Desliga *Allow new users to sign up*.
5. **App:** em `index.html`, troca o endereço e a chave pública em `PROJ.n`. Publica no GitHub Pages (Settings → Pages → branch `main`).

A chave que está no código é pública por natureza. Quem protege os dados são as permissões do passo 1.

## Dia a dia
- **Instalar no iPhone:** abre o link no Safari → Partilhar → Adicionar ao ecrã principal.
- **Password esquecida:** Supabase → Authentication → Users → o teu utilizador.
- **Apple Pay e widgets:** Ajustes → Apple Pay e widgets tem o endereço do atalho e as linhas para o Scriptable. Com várias contas, há um endereço para cada uma (`&conta=`) e uma automação para cada cartão, porque a Carteira pode dar o mesmo nome a todos.
- **Sem internet:** a app continua a funcionar e envia as alterações quando a ligação voltar.
- **Cópias:** uma por semana no servidor (Ajustes → Cópia de segurança), mais as que guardares em ficheiro. O plano gratuito do Supabase não faz cópias próprias.

## Ligação direta ao ActivoBank (Enable Banking)

1. Regista uma aplicação em enablebanking.com (Production, modo restrito) com o endereço de regresso `https://<projeto>.supabase.co/functions/v1/financas/banco` e liga lá as tuas contas.
2. Na app: Ajustes → Ligação ao ActivoBank → escolhe o ficheiro `.pem` → autoriza no banco → revê cada conta uma vez.

A chave fica cifrada em `app_secrets` (`eb:<utilizador>`); a sessão do banco em `fin_bank`, que só a função do servidor lê. Os movimentos lançados chegam a `fin_bank_tx` de 6 em 6 horas (ou ao abrir a app) e a app compara-os com o que já existe, como num extrato: `tx` guarda o movimento a que cada lançamento corresponde, para dois iguais no mesmo dia continuarem a ser dois. O ficheiro `.pem` nunca deve ir para este repositório.

O saldo de uma conta ligada é o **disponível** do banco (`anchor.av`, lido em `anchor.at`), que já desconta as compras cativas, mais o que for registado na app depois dessa leitura. O contabilístico (`anchor.v`) serve para a evolução do património. O ActivoBank só envia movimentos lançados: do que está cativo só se conhece o total.
