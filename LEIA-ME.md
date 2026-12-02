# Espaço Due: site e app do estúdio

Site institucional (otimizado para o Google) e app web instalável (PWA) para alunos, professores e administração do Espaço Due.

- **Alunos:** criam conta, escolhem uma turma com vaga, se inscrevem (ou saem) e veem a próxima aula. Recebem um lembrete antes de cada aula e as novidades do mural.
- **Professores:** veem as próprias turmas e a lista de alunos, e publicam no mural.
- **Administração:** cria e edita turmas (dias, horário, duração, vagas, professor), fecha uma turma para novos alunos, encerra, reabre ou exclui turmas, remove alunos, publica no mural e define o papel de cada pessoa.

Tudo roda no plano gratuito:

| Parte | Serviço |
|---|---|
| Site institucional + app (`/app`) | Cloudflare Workers (arquivos estáticos) |
| Login, banco de dados, push | Firebase (plano Spark): Authentication, Firestore, Cloud Messaging |
| Lembretes e envio de push (pasta `worker/`) | Cloudflare Worker com Cron, a cada 5 min |

## Estrutura

```
site/             site institucional
  conteudo.json   <- textos, endereço, WhatsApp, profissionais (edite aqui)
  assets/img/profissionais/  <- fotos das profissionais
  gerar.mjs       gera as páginas (roda sozinho no deploy)
app/              app do aluno (fica em /app)
  config.js       <- configuração do Firebase
worker/           Worker de notificações (lembretes + mural)
wrangler.jsonc    publica site + app juntos no Worker "espaco-due"
firestore.rules   regras de segurança (colar no Console do Firebase)
publicar/         gerada automaticamente; não edite
```

Endereços:
- `https://espaco-due.willrogergomes.workers.dev/`: site institucional
- `https://espaco-due.willrogergomes.workers.dev/app/`: app do aluno

---

## Publicar automaticamente (GitHub)

O código fica em https://github.com/willrogergomes/espaco-due e os dois Workers estão ligados a ele no Cloudflare (Workers Builds). Toda mudança que entra na branch `main` (por exemplo, quando você aprova o merge de um Pull Request) publica sozinha:

| Worker | Pasta raiz | Comando de deploy |
|---|---|---|
| `espaco-due` (site + app) | `/` | `npx wrangler deploy` |
| `espaco-due-notificacoes` | `worker` | `npx wrangler deploy --config wrangler.toml` |

Os segredos (`FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `RUN_KEY`) ficam só no Cloudflare e nunca vão para o GitHub. O andamento de cada publicação aparece em Workers & Pages > (worker) > Deployments.

Se um deploy automático falhar, o site continua no ar com a versão anterior; o motivo aparece no log do build.

O modo manual abaixo continua funcionando, se precisar.

## Publicar manualmente (Windows PowerShell)

Na primeira vez, instale o [Node.js LTS](https://nodejs.org) se ainda não tiver. Depois, dentro da pasta `espaco-due`:

```powershell
npx.cmd wrangler login      # só na primeira vez
npx.cmd wrangler deploy     # gera o site e publica tudo
```

O `deploy` roda `node site/gerar.mjs` antes de publicar. Se ele avisar que falta configurar o `app/config.js`, preencha o arquivo antes (veja o passo 1).

Para ver o site no seu computador antes de publicar: `npx.cmd wrangler dev` e abra http://localhost:8787.

---

## Passo a passo do Firebase e do app

### 1. Criar o projeto Firebase (novo, separado do outro app)

1. Acesse https://console.firebase.google.com e clique em **Adicionar projeto** (`espaco-due`, sem Analytics).
2. **Authentication** > Começar > **Método de login**: ative **E-mail/senha** e **Google**.
3. **Firestore Database** > Criar banco de dados > modo **produção** > região `southamerica-east1`.
4. Em **Firestore > Regras**, cole todo o conteúdo de `firestore.rules` e clique em **Publicar**.
5. **Configurações do projeto** > Geral > **Seus apps** > `</>` (Web). Copie o `firebaseConfig` e cole em `app/config.js`.
6. **Configurações do projeto > Cloud Messaging** > *Certificados push da Web* > **Gerar par de chaves**. Cole em `vapidKey` no `app/config.js`.
7. **Authentication > Configurações > Domínios autorizados**: deixe `espaco-due.willrogergomes.workers.dev` (e depois `espacodue.com.br` e `www.espacodue.com.br`).

### 2. Criar sua conta de administração

1. Abra `/app/`, toque em **Criar conta** e cadastre-se.
2. No Console do Firebase > **Firestore** > `users` > seu documento > mude `role` de `aluno` para `admin`.
3. Recarregue o app. Vai aparecer a aba **Pessoas**, onde você promove professores.

### 3. Publicar o Worker de notificações

1. Firebase: **Configurações do projeto > Contas de serviço > Gerar nova chave privada** (arquivo `.json`, **guarde em segredo**).
2. Em `worker/wrangler.toml`, coloque o `FIREBASE_PROJECT_ID`. O `APP_URL` já aponta para `.../app`.
3. No PowerShell, dentro da pasta `worker`:
   ```powershell
   npx.cmd wrangler secret put FIREBASE_CLIENT_EMAIL   # cole o "client_email" do JSON
   npx.cmd wrangler secret put FIREBASE_PRIVATE_KEY    # cole o "private_key" inteiro, com -----BEGIN... e os \n
   npx.cmd wrangler secret put RUN_KEY                 # opcional: senha para teste manual
   npx.cmd wrangler deploy
   ```
4. Teste em `https://espaco-due-notificacoes.willrogergomes.workers.dev/run?key=SUA_RUN_KEY`.

---

## Domínio próprio (espacodue.com.br)

1. Registre o domínio no Registro.br.
2. No Cloudflare: **Adicionar um domínio** > `espacodue.com.br` > plano Free. A Cloudflare mostra dois *nameservers*.
3. No Registro.br, no domínio > **DNS** > **Alterar servidores DNS**, coloque os dois nameservers da Cloudflare. A troca leva de algumas horas a 1 dia.
4. Quando o domínio aparecer como **Ativo** na Cloudflare:
   - Em `wrangler.jsonc`, ative a linha `routes` (tire as `//`).
   - Em `site/conteudo.json`, troque `siteUrl` para `https://espacodue.com.br`.
   - Em `worker/wrangler.toml`, troque `APP_URL` para `https://espacodue.com.br/app`.
   - Rode `npx.cmd wrangler deploy` na pasta principal e na pasta `worker`.
   - No Firebase, adicione `espacodue.com.br` e `www.espacodue.com.br` em **Domínios autorizados**.
5. Quem já instalou o app pelo endereço `workers.dev` precisa instalar de novo pelo domínio novo e reativar as notificações.

## SEO e AdSense

- Cada página tem título, descrição, link canônico, Open Graph (prévia no WhatsApp/Instagram) e dados estruturados (`ExerciseGym`, profissionais, FAQ, migalhas).
- `sitemap.xml` e `robots.txt` são gerados sozinhos. O `/app/` fica fora do Google.
- **Google Search Console:** adicione o site, copie o código da verificação por *meta tag* para `googleSiteVerification` no `conteudo.json`, publique e envie o `sitemap.xml`.
- **AdSense:** depois de aprovado, cole o código `ca-pub-...` em `adsenseClient`. O script e o `ads.txt` entram sozinhos. O AdSense costuma exigir domínio próprio, conteúdo original e a página de privacidade (já existe em `/privacidade/`). Faça o pedido depois de trocar para o `espacodue.com.br` e preencher os textos.

---

## Notificações: como funcionam

- Cada pessoa ativa as notificações no app (Início ou Perfil). O aparelho fica registrado na coleção `tokens`.
- **Lembrete de aula:** a cada 5 minutos o Worker verifica as turmas ativas. Quando falta até `REMINDER_MINUTES` (padrão 60) para uma aula, ele envia **um** lembrete para os alunos inscritos e para o professor. O registro fica em `lembretes` para não repetir.
- **Mural:** ao publicar com "Enviar notificação para todos", a notícia entra como `pendente` e sai em até 5 minutos.
- O fuso é o de Brasília (UTC-3). Se mudar, ajuste `TZ_OFFSET_MINUTES`.

### ⚠️ iPhone
No iPhone (iOS 16.4 ou mais novo), as notificações **só funcionam com o app instalado na tela de início**: Safari > botão **Compartilhar** > **Adicionar à Tela de Início**, e depois abrir pelo ícone e tocar em "Ativar notificações". O app mostra essa instrução automaticamente para quem estiver no iPhone. No Android e no computador funciona direto pelo navegador.

### Limites do plano gratuito
- O Worker gratuito faz até 50 chamadas externas por execução. Cada notificação é uma chamada, então uma notícia para muitos aparelhos é enviada em partes, a cada 5 minutos (cerca de 40 por vez). Para um estúdio, isso dá conta tranquilamente.
- Firestore gratuito: 50 mil leituras por dia. O Worker lê as turmas a cada 5 minutos (cerca de 288 vezes por dia × número de turmas), bem abaixo do limite.

---

## Dados no Firestore

| Coleção | O que guarda |
|---|---|
| `users/{uid}` | nome, e-mail, telefone, `role` (`aluno`, `professor`, `admin`) |
| `turmas/{id}` | nome, `dias` (0=dom … 6=sáb), `horario`, `duracaoMin`, `capacidade`, `inscritos`, `status` (`aberta`, `fechada`, `encerrada`), professor |
| `inscricoes/{turmaId}_{uid}` | quem está em qual turma |
| `noticias/{id}` | título, texto, autor, `pushStatus` |
| `tokens/{token}` | aparelhos com notificação ativada |
| `lembretes/{turmaId}_{data}` | lembretes já enviados (só o Worker usa) |

As regras de segurança garantem que um aluno só se inscreve se houver vaga e a turma estiver aberta, não muda o próprio papel, não vê dados de outros alunos e não publica no mural. CPF, data de nascimento e endereço ficam em `users/{uid}/privado/dados`: só a própria pessoa e a administração leem (professores não), e só a própria pessoa edita. A foto de perfil é reduzida no celular para 160×160 px (cerca de 10 KB) e fica no campo `foto` de `users/{uid}`, sem usar o Firebase Storage (que exige o plano pago). Por isso só quem já lê esse documento vê a foto: a própria pessoa, professores e administração. A administração pode remover uma foto em Pessoas › Dados. Sempre que `firestore.rules` mudar, cole de novo no Console do Firebase: o deploy automático da Cloudflare não publica as regras.

## Testar no computador (opcional)

Com o Firebase CLI: `firebase emulators:start --only auth,firestore` na raiz, `useEmulators: true` no `app/config.js` e `npx.cmd wrangler dev`. Abra `http://127.0.0.1:8787/app/`.
