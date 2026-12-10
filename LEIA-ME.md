# Espaço Due: site e app do estúdio

Site institucional (otimizado para o Google) e app web instalável (PWA) para alunos, professores e administração do Espaço Due.

- **Alunos:** veem a próxima aula e o prazo para cancelar (até 3h antes), cancelam ganhando crédito de reposição (até 2 por mês), repõem aulas do mês numa vitrine com filtros e consultam o histórico. Recebem um lembrete antes de cada aula e as novidades do mural.
- **Professores:** veem as aulas do dia, fazem a chamada (Presente ou Falta em um toque), vinculam e desligam alunos fixos das suas turmas, consultam a agenda da semana e do mês e publicam no mural.
- **Fisioterapeutas:** abrem a ficha de fisioterapia de cada paciente e lançam evoluções (data do atendimento e descrição do procedimento), assinadas com nome e CREFITO. Podem corrigir o texto nas primeiras 24 horas; depois disso, a correção vira uma nova evolução.
- **Administração** (painel pensado para o computador): ocupação da semana, aulas lotadas, chamadas pendentes e créditos a vencer; agenda geral com filtro por professor; criar, editar e desativar turmas; ligar papéis (Admin, Professor, Fisioterapeuta com CREFITO, Aluno) e ativar ou inativar contas; ficha do aluno; feriados; relatórios mensais com CSV.

As regras da agenda (prazos, créditos, lotação) estão em [docs/agendamento.md](docs/agendamento.md). O app só lê a agenda; toda ação passa pela API do Worker (`apiUrl` no `app/config.js`).

Tudo roda no plano gratuito:

| Parte | Serviço |
|---|---|
| Site institucional + app (`/app`) | Cloudflare Workers (arquivos estáticos) |
| Login, banco de dados, push | Firebase (plano Spark): Authentication, Firestore, Cloud Messaging |
| Lembretes e envio de push (pasta `worker/`) | Cloudflare Worker com Cron, a cada 5 min |

## Estrutura

```
site/             site institucional
  conteudo.json   <- textos, endereço, WhatsApp, profissionais, aparelhos (edite aqui)
  assets/img/profissionais/  <- fotos das profissionais
  assets/img/espaco/         <- fotos do estúdio e dos aparelhos (página O Espaço)
  gerar.mjs       gera as páginas (roda sozinho no deploy)
  lp/             landing page de fisioterapia pélvica (/fisioterapia-pelvica/)
app/              app do aluno (fica em /app)
  config.js       <- configuração do Firebase
worker/           Worker de notificações (lembretes + mural)
wrangler.jsonc    publica site + app juntos no Worker "espaco-due"
firestore.rules   regras de segurança (publicadas pelo GitHub Actions)
publicar/         gerada automaticamente; não edite
```

Endereços:
- `https://espaco-due.willrogergomes.workers.dev/`: site institucional
- `https://espaco-due.willrogergomes.workers.dev/app/`: app do aluno
- `https://espaco-due.willrogergomes.workers.dev/fisioterapia-pelvica/`: landing page de fisioterapia pélvica

---

## Publicar automaticamente (GitHub)

O código fica em https://github.com/willrogergomes/espaco-due e os dois Workers estão ligados a ele no Cloudflare (Workers Builds). Toda mudança que entra na branch `main` (por exemplo, quando você aprova o merge de um Pull Request) publica sozinha:

| Worker | Pasta raiz | Comando de deploy |
|---|---|---|
| `espaco-due` (site + app) | `/` | `npx wrangler deploy` |
| `espaco-due-notificacoes` | `worker` | `npx wrangler deploy --config wrangler.toml` |

Os segredos (`FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `RUN_KEY`, `INSTAGRAM_TOKEN`) ficam só no Cloudflare e nunca vão para o GitHub. O andamento de cada publicação aparece em Workers & Pages > (worker) > Deployments.

Se um deploy automático falhar, o site continua no ar com a versão anterior; o motivo aparece no log do build.

### Regras do Firestore

As regras (`firestore.rules`) são publicadas no Firebase pelo GitHub Actions (`.github/workflows/firestore-rules.yml`) sempre que mudam na `main`. Funciona no plano gratuito (Spark). Para rodar na mão: GitHub > Actions > Regras do Firestore > Run workflow.

Configuração (uma vez só):
1. Google Cloud Console, projeto **app-due** > IAM e administrador > Contas de serviço > Criar conta de serviço, com o nome `github-regras-firestore`.
2. Papéis: **Administrador de regras do Firebase** (Firebase Rules Admin), **Leitor do Firebase** (Firebase Viewer) e **Consumidor do Service Usage** (Service Usage Consumer).
3. Na conta criada: Chaves > Adicionar chave > Criar nova chave > JSON. O arquivo é baixado.
4. GitHub, repositório espaco-due > Settings > Secrets and variables > Actions > New repository secret. Nome: `FIREBASE_SERVICE_ACCOUNT`. Valor: todo o conteúdo do arquivo JSON.
5. Apague o arquivo JSON do computador.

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

## Landing page de fisioterapia pélvica

Página para anúncios (Meta Ads e Google Ads) em `/fisioterapia-pelvica/`. Textos e configuração no bloco `fisioPelvica` do `site/conteudo.json`; o código fica em `site/lp/` e o `gerar.mjs` monta a página junto com o resto do site.

**Preencher antes de anunciar**
- `whatsapp` (do site ou só desta página). Sem número, o botão leva para `/contato/` e o deploy avisa.
- `profissional`: `nome`, `registro` (ex.: `CREFITO-8/123456-F`), `foto` (em `site/assets/img/profissionais/`), `bio` e `formacao`. Nome e CREFITO aparecem também no rodapé como responsável técnica, como pedem as regras do COFFITO para publicidade.
- Revisar com a fisioterapeuta as áreas de atuação, os passos e o FAQ.

**Quando tiver o domínio e o GTM**
1. Troque `siteUrl` (seção Domínio próprio) e, se quiser que a página apareça no Google, `noindex` para `false` (ela também entra no `sitemap.xml`).
2. Crie um contêiner no Google Tag Manager e coloque o ID em `gtmId` (ex.: `GTM-ABC1234`). O código do GTM e o aviso de cookies entram sozinhos. Sem `gtmId`, a página não carrega nenhum rastreador.
3. No GTM, use estes eventos personalizados do dataLayer:
   - `whatsapp_click`: o lead. Use como conversão no Google Ads e como evento `Contact` (ou `Lead`) no Pixel da Meta. Traz `cta_posicao` e as UTMs.
   - `lp_view` (com UTMs, fbclid e gclid), `lp_scroll` (`percentual` 50 e 90) e `consentimento_aceito`.
4. O GTM sobe com o Modo de Consentimento do Google em "negado". As tags do Google respeitam isso sozinhas. Para o **Pixel da Meta**, dispare a tag base no evento `consentimento_aceito` (ele é enviado de novo em cada visita de quem já aceitou), e o `Contact` em `whatsapp_click`.

**Origem no WhatsApp:** com `origemNaMensagem: true`, a mensagem termina com algo como `(origem: facebook / cpc / nome-da-campanha)`. Use UTMs nos anúncios (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`) para saber qual anúncio trouxe cada contato.

**Anúncios de saúde:** evite prometer cura ou resultado, antes e depois, e textos que afirmem que a pessoa tem uma condição ("você tem incontinência?"). Prefira linguagem informativa, como a da página.

## SEO e AdSense

- Cada página tem título, descrição, link canônico, Open Graph (prévia no WhatsApp/Instagram) e dados estruturados (`ExerciseGym`, profissionais, FAQ, migalhas).
- `sitemap.xml` e `robots.txt` são gerados sozinhos. O `/app/` fica fora do Google.
- **Google Search Console:** adicione o site, copie o código da verificação por *meta tag* para `googleSiteVerification` no `conteudo.json`, publique e envie o `sitemap.xml`.
- **AdSense:** depois de aprovado, cole o código `ca-pub-...` em `adsenseClient`. O script e o `ads.txt` entram sozinhos. O AdSense costuma exigir domínio próprio, conteúdo original e a página de privacidade (já existe em `/privacidade/`). Faça o pedido depois de trocar para o `espacodue.com.br` e preencher os textos.

---

## Notificações: como funcionam

- Cada pessoa ativa as notificações no app (Início ou Perfil). O aparelho fica registrado na coleção `tokens`.
- **Lembrete de aula:** a cada 5 minutos o Worker procura as aulas da agenda (`class_sessions`) que começam nos próximos `REMINDER_MINUTES` (padrão 60) e envia **um** lembrete para os alunos com reserva confirmada e para o professor. O registro fica em `lembretes` para não repetir.
- **Mural:** ao publicar com "Enviar notificação para todos", a notícia entra como `pendente` e sai em até 5 minutos.
- O fuso é o de Brasília (UTC-3). Se mudar, ajuste `TZ_OFFSET_MINUTES`.

### ⚠️ iPhone
No iPhone (iOS 16.4 ou mais novo), as notificações **só funcionam com o app instalado na tela de início**: Safari > botão **Compartilhar** > **Adicionar à Tela de Início**, e depois abrir pelo ícone e tocar em "Ativar notificações". O app mostra essa instrução automaticamente para quem estiver no iPhone. No Android e no computador funciona direto pelo navegador.

### Limites do plano gratuito
- O Worker gratuito faz até 50 chamadas externas por execução. Cada notificação é uma chamada, então uma notícia para muitos aparelhos é enviada em partes, a cada 5 minutos (cerca de 40 por vez). Para um estúdio, isso dá conta tranquilamente.
- Firestore gratuito: 50 mil leituras por dia. O Worker consulta só as aulas da próxima hora a cada 5 minutos, bem abaixo do limite.

---

## Instagram no site

A página inicial mostra as 8 publicações mais recentes do Instagram do estúdio (6 no celular), com link para cada uma. As fotos e vídeos **continuam no Instagram**: o site só guarda a lista de links, nada é copiado para o site ou para o Firebase.

Como funciona: uma vez por hora o Worker de notificações confere se passou 3 horas desde a última busca e, se sim, pega as 12 últimas publicações pela API oficial do Instagram e guarda a lista em `sistema/instagram` no Firestore. O site lê essa lista em `https://espaco-due-notificacoes.willrogergomes.workers.dev/instagram` depois que a página termina de carregar, então não deixa o site mais lento. O token do Instagram vale 60 dias e o Worker o renova sozinho a cada 7 dias. Tudo no plano gratuito.

Enquanto não houver token, a seção fica escondida (ou mostra só o botão "Siga no Instagram", se o `instagram` estiver preenchido no `conteudo.json`).

### Passo a passo (uma vez só)

1. **Conta profissional.** No app do Instagram, entre na conta do estúdio > Menu > **Configurações e privacidade** > **Tipo de conta e ferramentas** > **Mudar para conta profissional** e escolha *Criador de conteúdo* ou *Empresa*. É grátis e não precisa de página no Facebook.
2. **App na Meta.** Em https://developers.facebook.com, entre com sua conta do Facebook e clique em **Meus apps > Criar app**. Dê um nome (ex.: "Site Espaço Due"), escolha o caso de uso **Gerenciar mensagens e conteúdo no Instagram** (pode aparecer como "Instagram API") e conclua. O app pode ficar em *modo de desenvolvimento*: não precisa de análise da Meta, porque só vai ler a conta do próprio estúdio.
3. **Token.** No painel do app, vá em **Instagram > Configuração da API com login do Instagram** (API setup with Instagram login). Na etapa **Gerar tokens de acesso**, clique em **Adicionar conta**, entre com a conta do estúdio e autorize. Depois clique em **Gerar token** ao lado da conta e copie o token (começa com `IG`).
   - Se pedir, aceite o convite de testador no Instagram em **Configurações > Apps e sites > Convites de testador**, e gere o token de novo.
4. **Guardar o token no Cloudflare.** Em **Workers & Pages > espaco-due-notificacoes > Configurações > Variáveis e segredos > Adicionar**, escolha o tipo **Segredo**, nome `INSTAGRAM_TOKEN`, cole o token e clique em **Implantar**.
5. **Testar.** Abra `https://espaco-due-notificacoes.willrogergomes.workers.dev/run?key=SUA_RUN_KEY&instagram`. A resposta deve ter `"instagramPosts": 12` (ou o número de publicações) e `"erros": []`. Depois abra `.../instagram` para ver a lista. A seção aparece no site em até 15 minutos (o navegador guarda a lista por esse tempo) e só aparece com pelo menos 3 publicações.
6. (Opcional) Preencha `"instagram": "@seuperfil"` no `site/conteudo.json` para o link também aparecer no rodapé, na página de contato e nos dados para o Google.

### Se parar de aparecer
- O motivo fica no campo `erro` do documento `sistema/instagram` (Firebase > Firestore) e no resultado do `/run`.
- Token inválido ou vencido (por exemplo, se a senha do Instagram mudar ou o app for removido): gere um token novo (passo 3) e grave de novo o segredo `INSTAGRAM_TOKEN` (passo 4). O novo passa na frente do antigo sozinho.
- Para tirar a seção do site, deixe `"instagramFeed": ""` no `site/conteudo.json`.

---

## Dados no Firestore

| Coleção | O que guarda |
|---|---|
| `users/{uid}` | nome, e-mail, telefone, papéis `isAdmin`/`isTeacher`/`isStudent`/`isPhysio` (o `role` antigo ainda vale), `crefito` do(a) fisioterapeuta, `active` |
| `fisio_fichas/{uid}` e `fisio_fichas/{uid}/evolucoes/{id}` | ficha de fisioterapia do(a) paciente e as evoluções (data, descrição, autor, CREFITO). Dado de saúde: só fisioterapeutas e administração leem; só fisioterapeutas escrevem; nada é apagado pelo app |
| `turmas`, `inscricoes` | fluxo antigo, aposentado: ninguém se inscreve mais; só o Admin lê e apaga |
| `noticias/{id}` | título, texto, autor, `pushStatus` |
| `tokens/{token}` | aparelhos com notificação ativada |
| `lembretes/aula_{sessionId}` | lembretes já enviados (só o Worker usa) |
| `sistema/instagram` | token e últimas publicações do Instagram (só o Worker usa; nenhuma regra libera acesso pelo app) |
| `classes`, `enrollments`, `holidays`, `class_sessions`, `bookings`, `makeup_credits` | agenda nova (turmas fixas, aulas datadas, reservas e créditos de reposição). O app só lê; quem escreve é a API do Worker. Veja [docs/agendamento.md](docs/agendamento.md) |

As regras de segurança garantem que um aluno não muda o próprio papel, não escreve na agenda (só a API do Worker escreve), não vê dados de outros alunos e não publica no mural. CPF, data de nascimento e endereço ficam em `users/{uid}/privado/dados`: só a própria pessoa e a administração leem (professores não), e só a própria pessoa edita. A foto de perfil é reduzida no celular para 160×160 px (cerca de 10 KB) e fica no campo `foto` de `users/{uid}`, sem usar o Firebase Storage (que exige o plano pago). Por isso só quem já lê esse documento vê a foto: a própria pessoa, professores e administração. A administração pode remover uma foto na ficha da pessoa (Pessoas › nome › Dados pessoais). Sempre que `firestore.rules` muda na `main`, o GitHub Actions publica as regras no Firebase sozinho (veja "Regras do Firestore" abaixo de "Publicar automaticamente").

## Testar no computador (opcional)

Testes automáticos das regras do Firestore e da agenda (rodam no GitHub em cada PR): `cd testes`, `npm.cmd ci` e `npm.cmd test` (precisa de Java instalado).


Com o Firebase CLI: `firebase emulators:start --only auth,firestore` na raiz, `useEmulators: true` no `app/config.js` e `npx.cmd wrangler dev`. Abra `http://127.0.0.1:8787/app/`.
