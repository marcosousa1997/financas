# Finanças pessoais: instalação

São cerca de 15 minutos. Fazes tudo uma única vez.
Se te esqueceres da password: Authentication → Users → o teu utilizador → muda-a lá.

## 1. Criar as tabelas no Supabase
1. No Supabase, abre o teu projeto → **SQL Editor** → **New query**.
2. Cola todo o conteúdo de `supabase/schema.sql` e carrega em **Run**.
3. Confirma em **Table Editor**: devem aparecer `transactions` e `user_settings`, ambas com "RLS enabled".

## 2. Criar o teu utilizador
A app entra com email e password. No plano gratuito, o Supabase não deixa editar os emails sem um servidor de email próprio, por isso o utilizador é criado à mão.
1. **Authentication → Users → Add user → Create new user**.
2. Escreve o teu email e uma password forte, marca **Auto Confirm User** e carrega em **Create user**.
3. **Authentication → Sign In / Providers → Email**: desliga **Allow new users to sign up** e guarda. A partir daqui, mais ninguém consegue criar conta.

## 3. Publicar a app no GitHub Pages
1. No GitHub, cria um repositório novo chamado `financas`. Tem de ser **público** para o GitHub Pages ser gratuito. O código não contém segredos: a chave que lá está é pública por natureza, e as regras do passo 1 é que protegem os dados.
2. **Add file → Upload files** e arrasta: `index.html`, `sw.js`, `manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` (a pasta `supabase` é opcional).
3. **Settings → Pages → Build and deployment**: Source = *Deploy from a branch*, Branch = `main`, pasta `/ (root)` → Save.
4. Passado um minuto, a app fica em `https://O-TEU-UTILIZADOR.github.io/financas/`.

## 4. Primeiro acesso
Abre o link e entra com o email e a password do passo 2. A sessão fica guardada: só voltas a escrever a password se terminares a sessão.

## 5. Instalar
- **iPhone:** abre o link no Safari → Partilhar → **Adicionar ao ecrã principal**.
- **PC:** abre o mesmo link. No Chrome ou no Edge podes usar "Instalar" na barra de endereço.

## 6. Trazer os dados da versão anterior (opcional)
Na app antiga (dentro do Claude): Ajustes → **Copiar dados**. Na app nova: Ajustes → **Restaurar** → colar → Substituir tudo.

## Notas
- Sem internet, a app continua a funcionar e as alterações são enviadas quando a ligação voltar. Em Ajustes vês o estado ("Tudo sincronizado").
- No plano gratuito, o Supabase pausa projetos com pouca atividade durante uma semana. Os dados não se perdem: basta carregar em "Resume project" no painel.
- Para atualizar a app no futuro, carrega no GitHub o novo `index.html` e aumenta a versão no topo do `sw.js` (`financas-v2`, …).
