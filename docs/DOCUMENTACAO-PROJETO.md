# Espaço Due · Documentação técnica do projeto

Guia completo do site, do app (PWA) e do servidor de notificações/agenda do estúdio **Espaço Due Pilates**, escrito para quem vai contribuir com código por branches e Pull Requests (inclusive usando o **Google Antigravity**).

- Repositório: <https://github.com/willrogergomes/espaco-due> (público, branch principal `main`)
- Escrito a partir do commit `e89abdc` da `main`, em 30/12/2026. Se o código divergir deste texto, **vale o código**.
- Este documento cita só os **nomes** dos segredos, nunca os valores.

> **Leia primeiro, se tiver só 2 minutos**
> 1. **Tudo que entra na `main` vai para produção sozinho.** Nunca faça push direto nela: crie uma branch e abra um PR.
> 2. **Rodar o app no computador usa o banco REAL por padrão.** Publicar no mural em teste manda notificação para os alunos de verdade. Ligue o emulador antes (seção 12).
> 3. **O app não grava na agenda.** Cancelar, repor, chamada, matrícula, turma e feriado passam pela API do Worker.
> 4. Não há framework nem build no app: é HTML, CSS e JavaScript puro. Não acrescente React, Tailwind, TypeScript etc. sem combinar.
> 5. Nunca envie segredos nem dados de alunos para o Git. O repositório é público.

## Índice

1. [Visão geral](#1-visão-geral)
2. [Arquitetura](#2-arquitetura)
3. [Mapa de arquivos](#3-mapa-de-arquivos)
4. [Papéis e o que cada um faz](#4-papéis-e-o-que-cada-um-faz)
5. [Telas e rotas do app](#5-telas-e-rotas-do-app)
6. [App: função por função](#6-app-função-por-função)
7. [Worker: função por função](#7-worker-função-por-função)
8. [Site: função por função](#8-site-função-por-função)
9. [Banco de dados (Firestore)](#9-banco-de-dados-firestore)
10. [Regras de segurança](#10-regras-de-segurança)
11. [Regras de negócio da agenda](#11-regras-de-negócio-da-agenda)
12. [Rodar no computador](#12-rodar-no-computador)
13. [Testes](#13-testes)
14. [Deploy, configuração e segredos](#14-deploy-configuração-e-segredos)
15. [Convenções de código](#15-convenções-de-código)
16. [Branches e Pull Requests](#16-branches-e-pull-requests)
17. [Usando o Google Antigravity](#17-usando-o-google-antigravity)
18. [Receitas: onde mexer para cada mudança](#18-receitas-onde-mexer-para-cada-mudança)
19. [Problemas comuns](#19-problemas-comuns)
20. [Limitações e pendências conhecidas](#20-limitações-e-pendências-conhecidas)

---

## 1. Visão geral

São três partes no mesmo repositório:

| Parte | Pasta | O que é | Endereço |
|---|---|---|---|
| **Site institucional** | `site/` | Páginas estáticas geradas por um script Node, com SEO e uma landing page de fisioterapia pélvica | `https://espaco-due.willrogergomes.workers.dev/` |
| **App (PWA)** | `app/` | App instalável para alunos, professores, fisioterapeutas e administração | `.../app/` |
| **Worker** | `worker/` | Servidor: API da agenda, lembretes de aula, push do mural e feed do Instagram | `https://espaco-due-notificacoes.willrogergomes.workers.dev` |

**Para que serve o app**

- **Aluno:** vê a próxima aula, cancela até 3 horas antes, ganha crédito de reposição, repõe aulas e recebe lembretes e recados.
- **Professor:** vê as aulas do dia, faz a chamada, vincula e encerra alunos fixos, publica no mural.
- **Fisioterapeuta:** abre fichas de pacientes e registra evoluções.
- **Administração:** painel de ocupação, turmas, pessoas e papéis, feriados, relatórios.

**Tecnologias**

| Camada | Tecnologia |
|---|---|
| App | HTML + CSS + JavaScript (módulos ES), sem build, sem framework |
| Site | Gerador próprio em Node (`site/gerar.mjs`), sem dependências |
| Hospedagem | Cloudflare Workers (arquivos estáticos) |
| Servidor | Cloudflare Worker com cron, sem dependências em produção |
| Login | Firebase Authentication (e-mail/senha e Google) |
| Banco | Cloud Firestore, projeto `app-due` |
| Push | Firebase Cloud Messaging (FCM) |
| SDK do Firebase no app | versão 13.4.0, carregada de `www.gstatic.com` |
| Testes | `node --test` + emulador do Firebase |

Tudo foi desenhado para caber nos **planos gratuitos**. Por isso não há Cloud Functions nem Firebase Storage (exigem o plano pago), e o Worker controla quantas chamadas externas faz (limite de 50 por execução).

## 2. Arquitetura

```mermaid
flowchart LR
  subgraph CF1["Cloudflare Worker: espaco-due"]
    site["Site  /"]
    app["App (PWA)  /app/"]
  end
  subgraph CF2["Cloudflare Worker: espaco-due-notificacoes"]
    api["API  POST /api/*"]
    cron5["Cron a cada 5 min<br/>lembretes · mural · Instagram"]
    cronD["Cron diário 00:15<br/>feriados · créditos · 60 dias"]
    ig["GET /instagram"]
  end
  subgraph FB["Firebase: app-due"]
    auth["Authentication"]
    fs[("Firestore")]
    fcm["Cloud Messaging"]
  end
  insta["API do Instagram"]

  app -- "login" --> auth
  app -- "lê tudo; grava perfil, mural,<br/>tokens, papéis e fichas<br/>(firestore.rules)" --> fs
  app -- "ações da agenda<br/>+ ID token" --> api
  api -- "conta de serviço" --> fs
  cron5 --> fs
  cronD --> fs
  cron5 --> fcm
  api --> fcm
  fcm -- "push" --> app
  cron5 --> insta
  site -- "fotos" --> ig
```

### Dois caminhos de escrita

Esta é a regra de arquitetura mais importante.

| Dado | Quem grava | O que protege |
|---|---|---|
| Perfil, dados pessoais, foto, mural, tokens de push, papéis (Admin), fichas de fisioterapia | **O app, direto no Firestore** | `firestore.rules` |
| Turmas, matrículas, aulas, reservas, créditos, feriados | **Só o Worker**, chamado por `POST /api/...` | Código de `worker/src/agenda.js`, em transações. As regras do Firestore recusam qualquer escrita do app (`allow write: if false`) |

Motivo: prazo de 3 horas, limite de créditos e lotação não podem ser burlados por alguém mexendo no app.

### Exemplo: cancelar uma aula

1. O aluno toca em **Cancelar** (`reservaCardHTML` desenha o botão, `ligarCancelar` liga o clique).
2. `cancelarReserva()` em `app/agenda.js` mostra o que vai acontecer com o crédito e pede confirmação.
3. `api('cancelar-aula', { bookingId })` envia o pedido com o ID token do Firebase.
4. No Worker, `tratarApi()` confere o token (`verificarIdToken`) e chama `cancelarAula()`.
5. `cancelarAula()` abre uma transação: lê reserva, aula, perfil e créditos, confere as regras e grava tudo junto.
6. O app mostra o aviso e redesenha a tela.

### Exemplo: lembrete de aula

1. O cron de 5 minutos chama `scheduled()`, que chama `executar()` e depois `lembretesDeAula()`.
2. Busca as aulas que começam na próxima hora e cria `lembretes/aula_{sessionId}`. Se já existia, pula: é o que evita repetir.
3. Busca as reservas confirmadas, os aparelhos (`tokens`) dos alunos e do professor, e envia pelo FCM.
4. No celular, o SDK do Firebase no `sw.js` mostra a notificação.

## 3. Mapa de arquivos

```
espaco-due/
├── app/                        APP (PWA), servido em /app/
│   ├── index.html              casca da página: fontes, manifest, config.js e app.js
│   ├── app.js                  login, menu, roteador, início, mural, perfil, push, foto
│   ├── agenda.js               telas da agenda: aluno, professor e admin
│   ├── fisio.js                fichas de fisioterapia e evoluções
│   ├── styles.css              todo o visual do app
│   ├── config.js               configuração pública do Firebase e endereço da API
│   ├── sw.js                   service worker: cache offline e push em segundo plano
│   ├── manifest.webmanifest    nome, ícones e cores do app instalado
│   └── img/                    logos e ícones
├── site/                       SITE INSTITUCIONAL
│   ├── conteudo.json           TODOS os textos e dados do site (edite aqui)
│   ├── gerar.mjs               gera publicar/ (site + cópia do app)
│   ├── assets/site.css         visual do site
│   ├── assets/img/             logos, og-image; espaco/ e profissionais/ para fotos
│   └── lp/
│       ├── fisio-pelvica.mjs   gera a landing /fisioterapia-pelvica/
│       └── fisio-pelvica.css   visual da landing (embutido no HTML)
├── worker/                     SERVIDOR
│   ├── wrangler.toml           nome, crons e variáveis públicas
│   ├── package.json
│   └── src/
│       ├── index.js            entrada: crons, /run, /instagram, /api
│       ├── api.js              rotas da API, CORS e tratamento de erros
│       ├── agenda.js           regras de negócio da agenda
│       ├── auth.js             confere o ID token do Firebase
│       ├── firebase.js         cliente REST do Firestore e do FCM
│       └── lembretes.js        lembretes de aula
├── testes/                     testes no emulador do Firebase
│   ├── agenda.test.mjs         regras de negócio (12 testes)
│   ├── regras.test.mjs         firestore.rules (9 testes)
│   ├── auth.test.mjs           ID token (2 testes)
│   ├── lembretes.test.mjs      lembretes (1 teste)
│   └── package.json, package-lock.json
├── docs/
│   ├── DOCUMENTACAO-PROJETO.md este documento
│   ├── agendamento.md          arquitetura e decisões da agenda (leitura recomendada)
│   └── landing-fisio-pelvica/  imagens da landing
├── .github/workflows/
│   ├── firestore-rules.yml     publica as regras quando mudam na main
│   └── testes.yml              roda os testes em PRs
├── firestore.rules             segurança do banco
├── firestore.indexes.json      índices compostos (publicação manual)
├── firebase.json               emuladores e caminhos das regras/índices
├── wrangler.jsonc              deploy do site + app
├── package.json                atalhos npm: gerar e deploy
├── AGENTS.md                   regras para agentes de IA (Antigravity e outros)
├── LEIA-ME.md                  guia de configuração passo a passo
└── .gitignore
```

**Pastas geradas (não edite nem envie):** `publicar/`, `node_modules/`, `.wrangler/`. Estão no `.gitignore`, junto com `.env`, `.dev.vars` e as chaves `*-firebase-adminsdk-*.json`.

## 4. Papéis e o que cada um faz

Os papéis ficam em `users/{uid}` como **flags que se acumulam** (uma pessoa pode ser Admin e professora ao mesmo tempo).

| Papel | Flag nova | Campo antigo equivalente |
|---|---|---|
| Aluno(a) | `isStudent: true` | `role: "aluno"` |
| Professor(a) | `isTeacher: true` | `role: "professor"` |
| Administração | `isAdmin: true` | `role: "admin"` |
| Fisioterapeuta | `isPhysio: true` + `crefito` | não existe |
| Conta inativa | `active: false` | não existe (sem o campo, está ativa) |

**Sempre use a função `papeis()`** (existe em `app/agenda.js` e em `worker/src/agenda.js`), nunca `perfil.role` direto. Ela trata os dois formatos.

| Ação | Aluno | Professor | Fisio | Admin |
|---|:-:|:-:|:-:|:-:|
| Ver e cancelar as próprias aulas (até 3h antes) | ✅ | | | |
| Repor aula com crédito | ✅ | | | |
| Ver a agenda | vitrine de vagas | as suas aulas | | todas |
| Fazer chamada | | nas suas aulas | | em todas |
| Cancelar em nome do aluno, mesmo fora do prazo | | nas suas aulas | | em todas |
| Vincular e encerrar aluno fixo | | nas suas turmas | | em todas |
| Criar, editar e desativar turmas | | | | ✅ |
| Feriados e relatórios | | | | ✅ |
| Publicar no mural | | ✅ | | ✅ |
| Apagar notícia do mural | | as próprias | | todas |
| Ler o mural | ✅ | ✅ | ✅ | ✅ |
| Mudar papéis, ativar e inativar contas | | | | ✅ |
| Ver CPF, nascimento e endereço | só os seus | só os seus | só os seus | de todos |
| Abrir ficha de fisioterapia | | | ✅ | ✅ |
| Escrever evolução | | | ✅ | só lê |

- Toda conta nova nasce **aluno**. Só a administração muda papéis, em **Pessoas**.
- O primeiro Admin foi definido à mão no console do Firebase.
- Quem acumula papéis soma as permissões.

## 5. Telas e rotas do app

O app usa rotas por *hash*, como `/app/#/inicio`. Uma rota desconhecida volta para `#/inicio`.

| Rota | Função | Arquivo | Quem vê |
|---|---|---|---|
| `#/inicio` | `viewInicio` | app.js | todos (conteúdo muda com o papel) |
| `#/mural` | `viewMural` | app.js | todos |
| `#/perfil` | `viewPerfil` | app.js | todos |
| `#/aulas`, `#/aulas/historico` | `viewAulas` | agenda.js | aluno |
| `#/repor` | `viewRepor` | agenda.js | aluno |
| `#/aula/{sessionId}` | `viewAula` | agenda.js | professor da aula, Admin |
| `#/agenda`, `#/agenda/semana/{data}`, `#/agenda/mes/{AAAA-MM}` | `viewAgenda` | agenda.js | professor, Admin |
| `#/turmas` | `viewTurmas` | agenda.js | professor, Admin |
| `#/turma/{classId}` | `viewTurma` | agenda.js | professor, Admin |
| `#/turma/nova`, `#/turma/{classId}/editar` | `viewTurmaForm` | agenda.js | Admin |
| `#/usuarios`, `#/usuarios/{filtro}` | `viewPessoas` | agenda.js | Admin |
| `#/pessoa/{uid}` | `viewPessoa` | agenda.js | Admin |
| `#/feriados`, `#/feriados/{ano}` | `viewFeriados` | agenda.js | Admin |
| `#/relatorios`, `#/relatorios/{AAAA-MM}` | `viewRelatorios` | agenda.js | Admin |
| `#/mais` | `viewMais` | agenda.js | Admin |
| `#/fisio` | `viewFichas` | fisio.js | fisioterapeuta, Admin |
| `#/fisio/{uid}`, `#/fisio/{uid}/antigas` | `viewFicha` | fisio.js | fisioterapeuta, Admin |

Filtros de `#/usuarios`: `todos`, `alunos`, `professores`, `fisio`, `admin`, `inativos`.

**Menu inferior por papel** (no computador, a partir de 900 px, ele vai para o alto):

| Papel | Itens |
|---|---|
| Aluno | Início · Aulas · Repor · Mural · Perfil |
| Professor | Hoje · Agenda · Turmas · Mural · Perfil |
| Admin | Painel · Agenda · Turmas · Pessoas · Mais |
| Só fisioterapeuta | Início · Fichas · Mural · Perfil |
| Fisio + aluno ou professor | o menu do outro papel, com **Fichas** no lugar de Mural |

## 6. App: função por função

### 6.1 `app/index.html`

Só a casca: carrega fonte, `styles.css`, `config.js` (script comum, que cria `self.APP_CONFIG`) e `app.js` (módulo). O `#app` recebe todas as telas e o `#toast` mostra os avisos rápidos. Os caminhos são absolutos (`/app/...`), então o app **precisa** ser servido em `/app/`.

### 6.2 `app/config.js`

Define `self.APP_CONFIG`, lido pelo app e pelo service worker:

| Campo | Uso |
|---|---|
| `firebase` | configuração Web do projeto `app-due` |
| `vapidKey` | chave **pública** de push da Web |
| `apiUrl` | endereço da API do Worker |
| `lembreteMinutos` | só informativo; quem manda é `REMINDER_MINUTES` no Worker |
| `whatsapp` | se preenchido, mostra "Falar com o estúdio" no Perfil |
| `useEmulators` | `true` usa o emulador, e só em `localhost`/`127.0.0.1`. **Sempre `false` no Git** |

A configuração Web do Firebase é pública por natureza: vai para o navegador de todo mundo. O que protege os dados é o `firestore.rules`.

### 6.3 `app/app.js`

É o ponto de entrada. Carrega o SDK, controla a sessão e contém as telas gerais.

**Estado global**

- `S = { user, perfil, unsubs }`: usuário do Auth, documento de `users/{uid}` e as inscrições em tempo real a cancelar.
- `CFG`: o `APP_CONFIG`.
- `swReg`: registro do service worker. `installEvt`: evento de instalação do Chrome.
- `isIOS`, `isStandalone`: detectam iPhone/iPad e se o app está instalado.
- `nomePendente`: nome digitado no cadastro, usado ao criar o perfil.

**Utilidades**

| Função | O que faz |
|---|---|
| `esc(s)` | escapa HTML. **Obrigatória em todo texto que venha do banco ou da pessoa** |
| `initials(n)` | iniciais do nome, para o avatar sem foto |
| `$(sel, root)`, `$$(sel, root)` | atalhos de `querySelector` e `querySelectorAll` (este devolve array) |
| `toast(msg, isError)` | aviso rápido, some em 3,2 s |
| `errMsg(e)` | traduz erros do Firebase para português |
| `icon` | objeto com os ícones SVG |
| `dataTexto(ts)` | data e hora curtas de um Timestamp |
| `hojeISO()` | hoje em `AAAA-MM-DD`, no fuso do aparelho |

**Foto de perfil**

A foto fica como texto (data URL) no próprio documento do usuário, para não usar o Storage pago.

| Função | O que faz |
|---|---|
| `fotoOk(f)` | confere se é um data URL WebP ou JPEG |
| `avatarHTML(nome, foto, estilo)` | HTML do avatar: foto ou iniciais |
| `abrirImagem(file)` | abre o arquivo com `createImageBitmap`, ou `<img>` em navegador antigo |
| `comprimirFoto(file)` | corta no centro, reduz para 160×160 e baixa a qualidade até caber em 40.000 caracteres |
| `fotosDe(uids)` | busca fotos de várias pessoas, com cache em memória (`fotosCache`) |

**Dados pessoais (LGPD)**

| Função | O que faz |
|---|---|
| `soDigitos(s)` | remove tudo que não é número |
| `cpfValido(v)` | confere os dois dígitos verificadores |
| `mascara.cpf / .cep / .tel` | formatam enquanto a pessoa digita |
| `aplicarMascara(input, tipo)` | liga a máscara a um campo |
| `idade(iso)`, `nascimentoTexto(iso)` | idade e texto do nascimento |
| `buscarCep(cep)` | consulta o ViaCEP com limite de 6 s; devolve `null` se falhar |
| `privadoRef(uid)` | referência de `users/{uid}/privado/dados` |
| `dadosPessoaisHTML(u, p)` | mostra os dados pessoais na ficha vista pelo Admin |

**Sessão, menu e roteador**

| Função | O que faz |
|---|---|
| `onAuthStateChanged(...)` | ao entrar: lê ou cria `users/{uid}`, bloqueia conta inativa, abre a rota, renova o token de push |
| `isAdmin()`, `isProf()`, `isStaff()`, `isFisio()` | atalhos sobre `papeis(S.perfil)` |
| `limparListeners()` | cancela os `onSnapshot` da tela anterior |
| `renderLogin(modo)` | tela de entrar ou criar conta, Google e "Esqueci minha senha" |
| `renderInativo()` | tela de conta inativa |
| `menu()`, `menuBase()` | itens do menu conforme o papel |
| `shell(rota, conteudo)` | desenha topo + menu e devolve o `<main>`. **Toda tela começa por ela** |
| `routes` | lista de `[regex, função]`, juntando as rotas de `fisio` e `agenda` |
| `route()` | acha a tela do hash atual, limpa inscrições e a desenha |

**Início e notificações**

| Função | O que faz |
|---|---|
| `viewInicio()` | saudação, aviso de notificações, conteúdo do papel (`agenda.inicio()`) e 3 últimas notícias |
| `pushSuportado()` | o navegador aceita push? |
| `avisoNotificacoesHTML()` | cartão "Ative as notificações", com versões para iPhone, bloqueado e normal |
| `ligarAvisoNotificacoes(root)` | liga os botões desse cartão |
| `instalarApp()` | abre a janela de instalação do Android/Chrome |
| `ativarNotificacoes()` | pede permissão, gera o token FCM e grava em `tokens/{token}` |
| `renovarTokenPush({ mostrarErro })` | a cada abertura, confere e regrava o token, porque ele muda com o tempo |
| `testarPushServidor()` | chama `push-teste` para receber um push de verdade |
| `desativarNotificacoes()` | apaga o token do banco e do aparelho (também ao sair da conta) |
| `escutarPushEmPrimeiroPlano()` | mostra a notificação quando o app está aberto na tela |

O token do aparelho fica em `localStorage['due.pushToken']`. No iPhone, push só funciona com o app **instalado na tela de início** (iOS 16.4 ou mais novo).

**Mural**

| Função | O que faz |
|---|---|
| `noticiaHTML(n, comAcoes)` | cartão de uma notícia, com Apagar para quem pode |
| `pushStatusHTML(n)` | mostra à equipe se a notificação saiu, está na fila ou atrasou |
| `viewMural()` | lista em tempo real, formulário de publicar (equipe) e "Enviar agora" (Admin) |

Ao publicar com notificação, grava `pushStatus: 'pendente'` e chama `mural/enviar` para enviar na hora. Se falhar, o cron envia em até 5 minutos.

**Perfil**

`viewPerfil()` desenha e controla foto, nome, telefone, CPF, nascimento, endereço (com ViaCEP), notificações, botão Testar, instalação e saída. Ao salvar, grava `users/{uid}` e `users/{uid}/privado/dados` no mesmo lote.

### 6.4 `app/agenda.js`

Exporta `papeis(u)`, `papelTexto(u)` e `criarAgenda(ctx)`. O `app.js` passa em `ctx` o banco, o estado e as utilidades, e recebe de volta `{ inicio, api, modal, acao, todosUsuarios, routes }`.

**Constantes:** `TZ` (America/Sao_Paulo), `PRAZO_MS` (3 h), `LIMITE_CREDITOS` (2), `STATUS` (texto e cor de cada status), `ATIVAS` (status que contam como reserva válida). As de prazo e limite só servem para os textos da tela; **a regra que vale está no Worker**. Se mudar uma, mude as duas.

**Datas** (sempre em Brasília)

| Função | O que faz |
|---|---|
| `diaSP(d)`, `mesSP(d)`, `horaSP(d)` | `AAAA-MM-DD`, `AAAA-MM` e `HH:MM` em Brasília |
| `instante(iso, hora)` | cria um `Date` com fuso −03:00 |
| `diaSemana(iso)` | 0 = domingo … 6 = sábado |
| `dataBR(iso)`, `dataBRAno(iso)` | `DD/MM` e `DD/MM/AAAA` |
| `toDate(v)` | converte Timestamp ou texto em `Date` |
| `mesTexto(mes)`, `mesCurto(mes)` | "dezembro de 2026" e "dezembro" |
| `somaDias(iso, n)`, `somaMeses(mes, n)`, `ultimoDia(mes)` | contas com datas |
| `inicioSemana(iso)` | segunda-feira daquela semana |
| `diaTexto(iso)` | "Hoje", "Amanhã", "Ontem" ou "segunda, 05/01" |
| `cap(s)` | primeira letra maiúscula |

**Listas:** `cancelada(b)` (a reserva foi cancelada?), `lista(snap)` (docs viram objetos com `id`), `porNome`, `ordemTurma` (ordenação) e `matriculaAtiva(m, hoje)`.

**Base compartilhada (dentro de `criarAgenda`)**

| Função | O que faz |
|---|---|
| `uid()`, `eu()`, `col(c)` | id do usuário, papéis dele e atalho de coleção |
| `api(rota, corpo)` | chama a API do Worker com o ID token; devolve `resultado` ou lança o erro em português |
| `modal({ titulo, corpo, ok, voltar, perigo })` | janela de confirmação. Devolve os campos `[name]`, ou `null` se voltar |
| `acao(btn, fn)` | desabilita o botão, executa, mostra erro no toast e reabilita |
| `creditosDe(studentId)` | créditos de um aluno |
| `sessoesPorId(ids)` | aulas pelos ids |
| `filtroEquipe(teacherId)` | filtro por professor; quem não é Admin só consulta as próprias aulas |
| `sessoesEntre(ini, fim, teacherId)`, `reservasEntre(...)` | aulas e reservas em um intervalo `[ini, fim)` |
| `todosUsuarios(recarregar)` | todas as pessoas, com cache em memória |
| `nomesDe(ids)` | nomes pelos ids |

**Peças de tela**

| Função | O que faz |
|---|---|
| `badgeTipo(t)`, `badgeStatus(s)` | selos Regular/Reposição e do status |
| `lotacaoHTML(s)` | "3/4 vagas" ou "lotada" |
| `chamadaBadge(s)` | "Chamada feita" ou "Chamada pendente" |
| `sessaoCardHTML(s, opções)` | cartão de aula, para a equipe |
| `prazoTexto(b)` | "Pode cancelar até 07:00" |
| `reservaCardHTML(b, s, opções)` | cartão de reserva, para o aluno |
| `saldoHTML(creds)` | cartão com o saldo de reposições |
| `cancelarReserva(b, { equipe })` | explica o efeito no crédito, confirma e chama a API |
| `ligarCancelar(root, reservas, opções)` | liga os botões Cancelar da tela |

**Telas do aluno**

| Função | O que faz |
|---|---|
| `inicioAluno()` | próxima aula e saldo de créditos |
| `viewAulas(m)` | próximas aulas ou histórico (120 dias) |
| `viewRepor()` | aulas do mês com vaga, com filtros por dia, período e professor |

**Telas da equipe**

| Função | O que faz |
|---|---|
| `inicioProfessor()` | aulas de hoje e chamadas pendentes dos últimos 30 dias |
| `viewAula(m)` | alunos da aula, chamada e cancelamento |
| `viewAgenda(m)` | semana ou mês, com ocupação, feriados e filtro por professor (Admin) |
| `viewTurmas()` | turmas ativas e desativadas |
| `viewTurma(m)` | alunos fixos, busca para vincular, encerrar, próximas aulas, desativar |

**Telas do Admin**

| Função | O que faz |
|---|---|
| `inicioAdmin()` | ocupação, lotadas, chamadas pendentes, créditos a vencer |
| `viewTurmaForm(m)` | criar ou editar turma |
| `viewPessoas(m)` | lista com filtros, busca e botões de papel |
| `ligarPapeis(root, users)` | grava as flags e apaga o `role` antigo; também ativa e inativa |
| `pedirCrefito(u)` | pede o CREFITO ao ligar o papel de fisioterapeuta |
| `viewPessoa(m)` | ficha da pessoa: dados, matrículas, créditos, aulas |
| `viewFeriados(m)` | lista por ano, cadastrar, remover, gerar nacionais |
| `viewRelatorios(m)` | frequência, faltas e reposições do mês, com CSV |
| `viewMais()` | atalhos do Admin e "Atualizar agenda agora" |

`inicio()` escolhe entre `inicioAdmin`, `inicioProfessor` e `inicioAluno`. Cada um devolve `{ hero, html, ligar? }`.

### 6.5 `app/fisio.js`

Exporta `criarFisio(ctx)`. São **dados de saúde** (LGPD, art. 11): mexa com cuidado dobrado.

| Função | O que faz |
|---|---|
| `hojeSP()`, `dataBR()`, `toDate()`, `lista()`, `porNome()` | utilidades locais do arquivo |
| `podeVer()` | Admin ou fisioterapeuta |
| `fichaRef(id)`, `evolucoesCol(id)` | referências da ficha e das evoluções |
| `rotaMenu()` | qual item do menu acender |
| `criarFicha(u)` | cria `fisio_fichas/{uid}` |
| `viewFichas()` | lista, busca e "Nova ficha" |
| `viewFicha(m)` | ficha, nova evolução, correção nas primeiras 24 h, ordem recentes/antigas |

Nada é apagado pelo app. Depois de 24 horas, uma correção vira uma nova evolução.

### 6.6 `app/sw.js` (service worker)

| Trecho | O que faz |
|---|---|
| `VERSAO` | nome do cache (hoje `due-app-v11`). **Aumente o número quando mudar arquivos do app** |
| `SHELL` | arquivos guardados na instalação. **Arquivo novo do app precisa entrar aqui** |
| `onBackgroundMessage` | mostra mensagens só com `data`; as com `notification` o SDK já mostra |
| `install` | guarda o `SHELL` e assume na hora |
| `activate` | apaga caches de versões antigas |
| `fetch` | arquivos de `/app/`: rede primeiro, cache como reserva. SDK do Firebase: cache primeiro. O resto não é tocado |
| `notificationclick` | abre ou foca o app no link da notificação (as do FCM são tratadas pelo SDK) |

Se um único arquivo do `SHELL` não existir, a instalação do service worker falha inteira.

### 6.7 `app/styles.css` e `manifest.webmanifest`

- As cores estão em variáveis no `:root`: `--teal` (`#4BBFC0`, cor da marca), `--teal-600`, `--teal-700`, `--aqua`, `--graphite`, `--danger`, `--warn`, `--grad-dark`. Use-as em vez de cores soltas.
- O arquivo é dividido por comentários: Login, Forms, Buttons, Shell, Cards, Agenda, janela de confirmação, computador (`min-width: 900px`) e Fisioterapia.
- Classes mais usadas: `card`, `btn` (`sm`, `ghost`, `danger`, `block`), `badge`, `people`/`p`, `list`, `page-head`, `seg`, `chip`, `stats`, `muted`, `small`.
- O manifest define `start_url` `/app/#/inicio` e `scope` `/app/`. Mudar `id`, `scope` ou `start_url` pode afetar quem já instalou.

## 7. Worker: função por função

### 7.1 `worker/src/index.js`: entrada

**Endereços HTTP**

| Endereço | O que faz |
|---|---|
| `GET /` | responde "Espaço Due worker ok" |
| `GET /run?key=RUN_KEY` | roda o envio na hora e devolve um relatório (diagnóstico). Com `&instagram`, força o feed. **Envia notificações de verdade** |
| `GET /instagram` | lista pública de posts para o site |
| `POST /api/...` | API do app |

**Crons** (em `wrangler.toml`, horário UTC)

| Cron | Brasília | O que roda |
|---|---|---|
| `*/5 * * * *` | a cada 5 min | `executar()` |
| `15 3 * * *` | 00:15 | `rotinaDiaria()` |

Se mudar o horário do cron diário no `wrangler.toml`, mude também a constante `CRON_AGENDA` aqui: é por ela que o código sabe qual cron disparou.

| Função | O que faz |
|---|---|
| `scheduled(event, env, ctx)` | escolhe a rotina conforme o cron |
| `fetch(req, env)` | direciona os endereços HTTP |
| `executar(env, opções)` | lembretes, depois mural, depois Instagram (só nos primeiros 5 min de cada hora). No cron, grava o batimento em `sistema/cron` |
| `enviarMuralAgora(env)` | envia as notícias pendentes logo após publicar |
| `pushNoticias(fb, rel)` | envia aos aparelhos e guarda `pushOffset`. Se o orçamento acabar, continua depois |
| `atualizarInstagram(env, fb, rel, forcar)` | busca 12 posts a cada 3 h e renova o token a cada 7 dias |
| `feedInstagram(req, env)` | devolve só o feed, nunca o token, com cache de 10 min |
| `sha256(texto)` | identifica se o `INSTAGRAM_TOKEN` foi trocado |

### 7.2 `worker/src/api.js`: rotas

Todas são `POST /api/{rota}`, com corpo JSON e cabeçalho `Authorization: Bearer <ID token>`. Sucesso: `{ ok: true, resultado }`. Erro: `{ erro: "mensagem" }`.

| Rota | Corpo | Quem pode |
|---|---|---|
| `cancelar-aula` | `{ bookingId }` | dono da reserva, professor da aula, Admin |
| `agendar-reposicao` | `{ sessionId }` | aluno ativo |
| `chamada` | `{ sessionId, chamada: { bookingId: "presente" ou "falta_injustificada" } }` | professor da aula, Admin |
| `matricula/vincular` | `{ classId, studentId, startDate? }` | professor da turma, Admin |
| `matricula/encerrar` | `{ classId, studentId, endDate? }` | professor da turma, Admin |
| `turma` | `{ classId?, dados }` | Admin |
| `feriado` | `{ acao: "adicionar", date, description, type }`, `{ acao: "remover", date }` ou `{ acao: "nacionais", ano, pontosFacultativos }` | Admin |
| `agenda/gerar` | `{}` | Admin |
| `push-teste` | `{}` | qualquer pessoa logada (só os próprios aparelhos) |
| `mural/enviar` | `{}` | professor, Admin |
| `notificacoes/agora` | `{}` | Admin |

| Código HTTP | Significado |
|---|---|
| 400 | dado inválido |
| 401 | sessão inválida |
| 403 | sem permissão |
| 404 | não encontrado |
| 405 | não usou POST |
| 409 | regra de negócio impediu (lotada, fora do prazo, sem crédito…) |
| 500 | erro interno |

| Função | O que faz |
|---|---|
| `ROTAS` | liga o nome da rota à função |
| `texto(v)` | valida ids (letras, números, `_`, `-`), contra caminhos forjados |
| `data(v)` | valida `AAAA-MM-DD` |
| `cors(req, env)` | libera só as origens de `API_ORIGINS` |
| `notificacoesAgora(...)`, `enviarMural(...)` | conferem o papel e chamam o `index.js` |
| `tratarApi(req, env, extras)` | fluxo completo: CORS, rota, token, execução, erros |

### 7.3 `worker/src/auth.js`

- `chavesGoogle(fetcher)`: baixa as chaves públicas do Google e guarda em cache.
- `b64urlBytes(s)`, `b64urlJson(s)`: decodificam as partes do token.
- `verificarIdToken(token, projeto, opções)`: confere formato, RS256, projeto, validade e assinatura. Devolve o `uid`.

### 7.4 `worker/src/firebase.js`

Cliente próprio, por REST, sem o SDK Admin.

**`Orcamento`** conta as chamadas externas: `tem(n)` diz se ainda cabem `n` e `fetch()` gasta uma, lançando `SEM_ORCAMENTO` no limite. **Toda chamada externa nova do Worker deve passar por ele.**

**`Firebase`**

| Método | O que faz |
|---|---|
| `nome(colecao, id)` | caminho completo do documento |
| `token()` | troca a conta de serviço por um token do Google, com cache |
| `req(url, init)` | chamada autenticada |
| `runQuery(q, opções)` | consulta estruturada |
| `batchGet(refs, opções)` | lê vários documentos e pode abrir transação |
| `commit(writes, tx)` | grava tudo ou nada |
| `rollback(tx)` | desiste da transação |
| `batchWrite(writes)` | grava vários, cada um por si |
| `escrever`, `alterar`, `remover` | **montam** a escrita para o `commit`; sozinhos não gravam |
| `query(colecao, filtro)` | consulta simples por um campo |
| `listarTodos(colecao)` | coleção inteira |
| `tokensDe(uids)` | aparelhos das pessoas, de 30 em 30 |
| `ler`, `criarSeNaoExiste`, `atualizar`, `apagar` | operações diretas em um documento |
| `enviar(token, { title, body, link }, rel)` | envia push; apaga o token só se o FCM disser que ele é inválido |

**Auxiliares:** `erroFirestore` (erro com `.codigo`), `paraValor`, `paraCampos`, `deValor`, `docParaObj` (conversão do formato REST; o objeto ganha `_id` e `_updateTime`), `b64url`, `assinarJWT`.

### 7.5 `worker/src/agenda.js`: regras de negócio

É o coração do sistema. Constantes: `FUSO`, `DIAS_AGENDA` (60), `PRAZO_CANCELAMENTO_MS` (3 h), `LIMITE_CREDITOS_MES` (2).

> `LIMITE_CREDITOS_MES` é só informativa. O limite de 2 vem das posições `_1` e `_2` do id do crédito, escritas em `cancelarAula` e `agendarReposicao`. Mudar o limite exige mexer nessas duas funções.

| Função | O que faz |
|---|---|
| `ErroRegra` | erro com mensagem para a pessoa e código HTTP |
| `hojeLocal`, `mesDe`, `somaDias`, `diaDaSemana`, `instanteLocal`, `ultimoDiaDoMes`, `ms` | datas em Brasília |
| `idSessao`, `idReserva`, `idMatricula`, `idCredito`, `dataDaSessao` | montam e leem os ids |
| `papeis(u)` | papéis; aqui a chave é `professor` (no app é `prof`) e não há `fisio` |
| `exigir(cond, msg, status)` | lança `ErroRegra` se a condição falhar |
| `transacao(fb, corpo, tentativas)` | abre a transação e repete até 5 vezes em disputa |
| `cancelarAula(...)` | cancela, libera a vaga e gera crédito quando cabe |
| `agendarReposicao(...)` | usa um crédito e ocupa a vaga, travando a aula |
| `dadosReserva(...)` | campos copiados da aula para a reserva |
| `registrarChamada(...)` | grava presença ou falta e recalcula a ocupação |
| `sincronizarAgenda(...)` | deixa os próximos 60 dias iguais ao que turmas, matrículas e feriados mandam |
| `planejarAgenda(...)` | calcula o que criar, mudar e remover, em lotes de até 400 escritas |
| `filtro`, `consulta` | montam consultas |
| `expirarCreditos(...)` | crédito vencido vira `expirado` |
| `vincularAluno(...)`, `encerrarMatricula(...)` | matrícula fixa |
| `salvarTurma(...)` | valida e grava a turma |
| `pascoa(ano)`, `feriadosNacionais(ano, facultativos)` | calendário |
| `semearFeriados(...)` | grava os nacionais uma vez por ano; não recria os apagados |
| `salvarFeriado(...)` | adiciona, remove ou gera feriados |
| `rotinaDiaria(...)` | feriados, expiração e sincronização |

### 7.6 `worker/src/lembretes.js`

`lembretesDeAula(env, fb, rel, agora)`: um lembrete por aula, para alunos confirmados e o professor. Se a leitura falhar antes do envio, apaga o registro para tentar de novo.

## 8. Site: função por função

### 8.1 `site/conteudo.json`

**Para mudar textos do site, edite só este arquivo.**

| Bloco | Conteúdo |
|---|---|
| `siteUrl`, `nome`, `nomeCompleto`, `slogan`, `descricaoCurta` | identidade |
| `endereco`, `telefone`, `whatsapp`, `email`, `instagram`, `horarios` | contato |
| `instagramFeed` | endereço do feed no Worker; vazio esconde as fotos |
| `adsenseClient`, `googleSiteVerification` | AdSense e Search Console |
| `sobre`, `modalidades`, `espaco`, `profissionais`, `faq` | páginas |
| `fisioPelvica` | landing page de fisioterapia pélvica |

Chaves que começam com `_` são só explicações. Campos vazios e textos com `[PREENCHER ...]` ou `[CONFIRMAR ...]` aparecem em laranja no site.

### 8.2 `site/gerar.mjs`

Lê o `conteudo.json`, monta 12 páginas (com as 3 profissionais atuais) e recria a pasta `publicar/`.

| Função | O que faz |
|---|---|
| `esc(s)` | escapa HTML |
| `txt(s)` | escapa e destaca `[PREENCHER]` |
| `campo(v, rotulo)` | texto ou aviso de preenchimento |
| `limpo(s)` | texto sem marcações, para o Google |
| `temPH(s)` | falta preencher? |
| `negocioLD()`, `migalhas(itens)` | dados estruturados para o Google |
| `pagina({ caminho, titulo, descricao, corpo, ld, ... })` | layout completo: head, menu, rodapé, WhatsApp |
| `ctaFinal()`, `cartaoProf(p)`, `secaoInstagram()`, `fotoEspaco(...)` | blocos reaproveitados |
| `paginas` | objeto `caminho → HTML`; adicionar uma chave cria uma página |

**Páginas:** `/`, `/sobre/`, `/modalidades/`, `/espaco/`, `/profissionais/`, `/profissionais/{slug}/`, `/contato/`, `/privacidade/`, `/fisioterapia-pelvica/` e `404.html`.

**No fim, ele:** copia `site/assets` e `app/`; cria `sitemap.xml`, `robots.txt` (bloqueia `/app/`), `_headers` (cache e segurança) e `ads.txt` (se houver AdSense); e cria um `/sw.js` na raiz que desliga o service worker da época em que o app ficava lá. **Não remova esse `/sw.js`.** No Cloudflare, a geração falha de propósito se o `config.js` estiver sem configuração.

### 8.3 `site/lp/fisio-pelvica.mjs`

`gerarFisioPelvica({...})` devolve `{ caminho, html, noindex, temGtm, temZap }`, ou `null` se `ativo` for `false`. Internamente usa `svg()` e `ICONES` (ícones), `cta()` (botão do WhatsApp) e `fotoProf()` (foto).

No navegador, o script da página (com `resumoOrigem()` e `escolher()`):

- guarda UTMs, `fbclid` e `gclid` em `sessionStorage['due_origem']`;
- acrescenta a origem à mensagem do WhatsApp;
- envia `lp_view`, `whatsapp_click`, `lp_scroll` e `consentimento_aceito` ao `dataLayer`;
- mostra o aviso de cookies, e só carrega o Google Tag Manager se `gtmId` estiver preenchido.

**Texto de saúde:** não prometa cura ou resultado, não use antes e depois e não afirme que a pessoa tem uma condição.

## 9. Banco de dados (Firestore)

Projeto `app-due`. Os ids da agenda são **montados a partir dos dados**: isso impede duplicatas. Não troque por ids aleatórios.

### Pessoas e comunicação

| Documento | Campos |
|---|---|
| `users/{uid}` | `nome`, `email`, `telefone`, `foto`, `isAdmin`, `isTeacher`, `isStudent`, `isPhysio`, `crefito`, `active`, `role` (antigo), `criadoEm` |
| `users/{uid}/privado/dados` | `cpf` (11 dígitos), `nascimento`, `endereco { cep, rua, numero, complemento, bairro, cidade, uf }`, `atualizadoEm` |
| `noticias/{id}` | `titulo`, `texto`, `autorId`, `autorNome`, `criadoEm`, `pushStatus` (`pendente`, `nao`, `enviado`); do Worker: `pushOffset`, `pushEnviados`, `pushAparelhos`, `pushEm`, `pushErro` |
| `tokens/{tokenFCM}` | `uid`, `plataforma` (`ios`, `android`, `web`), `atualizadoEm` |

### Agenda (só o Worker grava)

| Documento | Campos |
|---|---|
| `classes/{classId}` | `name`, `teacherId`, `teacherName`, `dayOfWeek` (0 = domingo), `startTime`, `durationMinutes`, `maxCapacity`, `active`, `validFrom`, `validUntil`, `createdAt`, `updatedAt` |
| `enrollments/{classId}_{studentId}` | `classId`, `studentId`, `studentName`, `teacherId`, `startDate`, `endDate` (`null` = ativa), `createdAt`, `createdBy`, `endedBy` |
| `holidays/{AAAA-MM-DD}` | `date`, `description`, `type` (`nacional`, `local`), `createdAt` |
| `class_sessions/{classId}_{AAAA-MM-DD}` | `classId`, `className`, `teacherId`, `teacherName`, `date`, `month`, `startTime`, `startsAt`, `endsAt`, `maxCapacity`, `occupied`, `attendanceTakenAt`, `createdAt` |
| `bookings/{sessionId}_{studentId}` | `sessionId`, `classId`, `className`, `teacherId`, `studentId`, `studentName`, `date`, `month`, `startsAt`, `type` (`regular`, `reposicao`), `status`, `enrollmentId` ou `creditId`, `cancelledAt`, `cancelledBy`, `attendanceMarkedAt`, `attendanceMarkedBy`, `createdAt`, `createdBy` (reposição) |
| `makeup_credits/{studentId}_{AAAA-MM}_{1 ou 2}` | `studentId`, `month`, `status` (`disponivel`, `utilizado`, `expirado`), `expiresOn`, `originBookingId`, `usedBookingId`, `usedAt`, `expiredAt`, `createdAt` |

**Como se ligam:** turma (`classes`) + aluno → matrícula (`enrollments`). A turma gera aulas com data (`class_sessions`). Cada aluno em cada aula é uma reserva (`bookings`). Cancelar uma reserva regular no prazo pode gerar um crédito (`makeup_credits`).

**Status da reserva**

```mermaid
stateDiagram-v2
  [*] --> confirmado
  confirmado --> presente: chamada
  confirmado --> falta_injustificada: chamada
  presente --> falta_injustificada: corrigir chamada
  falta_injustificada --> presente: corrigir chamada
  confirmado --> cancelado_no_prazo: até 3h antes
  confirmado --> cancelado_fora_prazo: menos de 3h (só equipe)
```

### Fisioterapia (dados de saúde)

| Documento | Campos |
|---|---|
| `fisio_fichas/{uidPaciente}` | `pacienteId`, `pacienteNome`, `criadaEm`, `criadaPor`, `criadaPorNome`, `ultimaEvolucao` |
| `fisio_fichas/{uid}/evolucoes/{id}` | `data`, `descricao` (3 a 8.000 caracteres), `autorId`, `autorNome`, `autorCrefito`, `criadoEm`, `editadoEm` |

### Internas (só o Worker)

| Documento | Uso |
|---|---|
| `lembretes/aula_{sessionId}` | lembrete já enviado |
| `sistema/instagram` | token e feed do Instagram |
| `sistema/cron` | última execução do cron de 5 min |
| `sistema/agenda` | anos com feriados nacionais já criados |

**Aposentadas:** `turmas` e `inscricoes`. Não use em código novo.

**Índices compostos** (`firestore.indexes.json`): `bookings` por `studentId + startsAt` e por `teacherId + startsAt`; `class_sessions` por `teacherId + startsAt` e por `month + startsAt`. Uma consulta nova que combine filtro e ordenação pode exigir outro índice.

## 10. Regras de segurança

Arquivo: `firestore.rules`. O que não tem regra é **negado**.

| Coleção | Ler | Gravar |
|---|---|---|
| `users` | a própria pessoa; equipe e fisioterapeutas leem todos | criar: a própria, sempre como aluno. Editar: a própria só `nome`, `telefone`, `foto`; Admin edita tudo |
| `users/.../privado` | a própria pessoa e Admin | só a própria; Admin pode apagar |
| `noticias` | qualquer pessoa logada | criar: equipe. Apagar: autor da equipe ou Admin. Ninguém edita |
| `tokens` | o dono | o dono |
| `fisio_fichas` | fisioterapeuta ativo e Admin | os mesmos criam; quase nada muda; ninguém apaga |
| `evolucoes` | fisioterapeuta ativo e Admin | só fisioterapeuta; o autor corrige em até 24 h; ninguém apaga |
| `classes`, `enrollments`, `bookings` | Admin; professor, os seus; aluno, os seus | ninguém (só o Worker) |
| `class_sessions` | Admin e alunos, todas; professor, as suas | ninguém (só o Worker) |
| `makeup_credits` | o dono e Admin | ninguém (só o Worker) |
| `holidays` | qualquer pessoa logada | ninguém (só o Worker) |
| `lembretes`, `sistema` | ninguém | ninguém (só o Worker) |

**Funções das regras:** `signedIn`, `perfil`, `isAdmin`, `isTeacher`, `isStudent`, `isStaff`, `isPhysio`, `podeVerFichas`, `fotoValida`, `crefitoValido`, `textoAte`, `dadosPessoaisValidos`, `dataISO`, `evolucaoTextoValido`.

**Atenção**

- Regras **não filtram** consultas. Um professor precisa consultar já com `where('teacherId', '==', uid)`; sem isso a consulta inteira é negada.
- Várias regras usam `hasOnly([...])`. **Campo novo gravado pelo app precisa ser liberado nas regras**, com teste.
- A conta de serviço do Worker **ignora** as regras. Toda permissão da API tem de ser conferida no código.
- Limites repetidos em dois lugares, que devem mudar juntos: foto (40.000, em `app.js`) e evolução (8.000, em `fisio.js`).

## 11. Regras de negócio da agenda

**Cancelamento**

- O aluno cancela até **3 horas antes**. Depois disso o app não deixa.
- Aula **regular** no prazo gera 1 crédito, até **2 por mês**, contando pelo mês **da aula**.
- Aula de **reposição** cancelada libera a vaga, mas o crédito **não volta**.
- A equipe pode cancelar com menos de 3 horas: vira `cancelado_fora_prazo`, sem crédito.
- Depois que a aula começa, só pela chamada.

**Reposição**

- Só em aula futura, do **mês corrente**, com vaga, fora de feriado e com crédito do mês.
- Quem cancelou uma aula não pode repor nela mesma.
- O crédito vale até o último dia do mês dele.

**Chamada**

- Abre no dia da aula e pode ser corrigida depois. Falta não gera crédito.

**Turmas e matrículas**

- Cada turma é **um** dia e horário. Segunda e quarta são duas turmas.
- A lotação da turma limita as matrículas fixas.
- A agenda mantém aulas dos próximos **60 dias** e **só muda o futuro**.
- Encerrar matrícula remove as reservas futuras; o histórico fica.
- Desativar turma ou cadastrar feriado remove as aulas futuras afetadas e **devolve o crédito** de quem tinha reposição nelas.
- Nunca há excesso de lotação: se uma reposição ocupou a vaga antes, a reserva fixa daquele dia não é criada.

Mais detalhes e o motivo de cada decisão: `docs/agendamento.md`.

## 12. Rodar no computador

### O que instalar

- **Git** e **Node.js 22** (a versão usada nos testes do GitHub).
- **Java 21** (JDK), só para emuladores e testes.
- No PowerShell do Windows, use `npm.cmd` e `npx.cmd` se `npm`/`npx` forem bloqueados.

### Baixar

```bash
git clone https://github.com/willrogergomes/espaco-due.git
cd espaco-due
```

Não há `npm install` na raiz: site, app e Worker não têm dependências de produção.

### Só o site

```bash
node site/gerar.mjs      # gera publicar/
npx wrangler dev         # abre em http://127.0.0.1:8787
```

> ⚠️ Assim, `/app/` conecta no **Firebase real**. Não entre com conta de verdade para testar escrita.

### App com banco de mentira (recomendado)

**1.** Num terminal, na raiz, ligue os emuladores:

```bash
npx firebase-tools@14 emulators:start --only auth,firestore --project app-due
```

O nome `app-due` só faz os emuladores casarem com o `config.js`; os dados ficam no seu computador e somem ao fechar.

**2.** Em `app/config.js`, troque para `useEmulators: true`. **Não envie essa mudança no commit.**

**3.** Em outro terminal, rode `npx wrangler dev` e abra **`http://127.0.0.1:8787/app/`** (use `127.0.0.1`, não `localhost`).

Mudou algo em `app/` ou `site/` e a tela não atualizou? Rode `node site/gerar.mjs` de novo e recarregue: o servidor local mostra a cópia que está em `publicar/`.

**4.** Crie uma conta pela tela. Ela nasce como aluno. Para virar Admin no emulador, liste os usuários para achar o id e troque o papel:

```bash
curl -H "Authorization: Bearer owner" "http://127.0.0.1:8080/v1/projects/app-due/databases/(default)/documents/users"

curl -X PATCH -H "Authorization: Bearer owner" -H "Content-Type: application/json" \
  "http://127.0.0.1:8080/v1/projects/app-due/databases/(default)/documents/users/COLE_O_ID?updateMask.fieldPaths=isAdmin" \
  -d '{"fields":{"isAdmin":{"booleanValue":true}}}'
```

Rode no Git Bash (no PowerShell a sintaxe é outra). `Bearer owner` é uma senha fixa que só existe no emulador.

**5.** Antes do commit, volte `useEmulators` para `false` e confira com `git diff`.

**O que funciona nesse modo**

| Funciona | Não funciona |
|---|---|
| login, perfil, mural (sem push), pessoas e papéis, fichas, todas as leituras | botões que chamam a API: cancelar, repor, chamada, matrícula, turma, feriado |

A API recusa por dois motivos: só aceita as origens de `API_ORIGINS` e exige um token assinado pelo Google, que o emulador não gera. **Teste as regras da agenda pelos testes automáticos** (seção 13). Para ver telas com aulas, crie documentos no emulador com o mesmo `curl`.

### Worker

`npx wrangler dev`, dentro de `worker/`, sobe o servidor, mas quase tudo depende dos segredos, que ficam só no Cloudflare. Não peça essas chaves: use os testes.

## 13. Testes

```bash
cd testes
npm ci
npm test
```

O comando sobe o emulador do Firestore, roda os **24 testes** e desliga tudo. Não toca no projeto real nem precisa de segredos. Mensagens `PERMISSION_DENIED` no meio são esperadas: são os testes que conferem bloqueios. O que vale é o resumo final com `fail 0`.

| Arquivo | Cobre |
|---|---|
| `agenda.test.mjs` | geração de 60 dias, lotação, 3 horas, créditos, reposição, chamada, feriados, concorrência na última vaga |
| `regras.test.mjs` | quem lê e grava cada coleção |
| `auth.test.mjs` | tokens válidos, expirados e adulterados |
| `lembretes.test.mjs` | lembrete só na hora certa, para as pessoas certas, uma vez |

No GitHub, os testes rodam em PRs que mexem em `firestore.rules`, `firebase.json`, `worker/`, `testes/` ou no próprio workflow. **PRs só de `app/` ou `site/` não têm teste automático**: confira na tela, no celular (cerca de 390 px) e no computador.

Mudou regra de negócio ou de segurança? Acrescente um teste no mesmo PR. Nos testes, passe `agora` como parâmetro em vez de usar o relógio.

## 14. Deploy, configuração e segredos

### O que acontece quando um PR entra na `main`

| O quê | Quem publica | Quando |
|---|---|---|
| Site + app | Cloudflare Workers Builds (`espaco-due`): roda `site/gerar.mjs` e `wrangler deploy` | mudança na `main` |
| Worker | Cloudflare Workers Builds (`espaco-due-notificacoes`), pasta `worker/` | mudança na `main` |
| Regras do Firestore | GitHub Actions, `firestore-rules.yml` | quando `firestore.rules`, `firebase.json` ou o workflow mudam |
| **Índices do Firestore** | **ninguém: é manual**, pelo Willian | `npx firebase-tools deploy --only firestore:indexes --project app-due` |

As publicações são independentes e podem terminar em ordem diferente. Faça mudanças **compatíveis com a versão anterior**: por exemplo, o app novo não deve quebrar se as regras novas demorarem um minuto a mais.

Se uma publicação falhar, a versão anterior continua no ar. Para desfazer uma mudança, o caminho é um PR de *revert*.

### Variáveis públicas (`worker/wrangler.toml`)

| Variável | Valor atual | Uso |
|---|---|---|
| `FIREBASE_PROJECT_ID` | `app-due` | projeto |
| `APP_URL` | endereço do app, terminado em `/app` | link das notificações |
| `REMINDER_MINUTES` | `60` | antecedência do lembrete |
| `TZ_OFFSET_MINUTES` | `-180` | não é lida pelo código atual, que fixa Brasília |
| `API_ORIGINS` | endereço do site | quem pode chamar a API (CORS) |
| `SUBREQUEST_BUDGET` | `45` | limite de chamadas por execução |

O deploy sobrescreve essas variáveis com o que está no arquivo. Mudar só no painel do Cloudflare não dura.

### Segredos (só os nomes)

| Nome | Onde fica | Para quê |
|---|---|---|
| `FIREBASE_CLIENT_EMAIL` | Cloudflare | conta de serviço |
| `FIREBASE_PRIVATE_KEY` | Cloudflare | conta de serviço |
| `RUN_KEY` | Cloudflare | senha do `/run` |
| `INSTAGRAM_TOKEN` | Cloudflare | feed do Instagram (opcional) |
| `FIREBASE_SERVICE_ACCOUNT` | GitHub Actions | publicar as regras |

Quem contribui **não precisa** de nenhum deles. Se um segredo for parar no Git por engano, avise o Willian na hora: apagar o commit não basta, a chave precisa ser trocada.

### Quando houver o domínio próprio

Trocar `siteUrl` (`conteudo.json`), `routes` (`wrangler.jsonc`), `APP_URL` **e `API_ORIGINS`** (`wrangler.toml`), e liberar o domínio no Firebase Authentication. Sem o `API_ORIGINS`, os botões da agenda param de funcionar no domínio novo.

## 15. Convenções de código

**Gerais**

- Interface, comentários, commits e documentação em **português do Brasil**.
- Funções e variáveis em português. Campos das coleções da agenda em inglês (`teacherId`, `startsAt`); os das coleções de pessoas, mural e fisioterapia em português (`nome`, `criadoEm`).
- Recuo de 2 espaços, aspas simples, ponto e vírgula. Não há formatador automático: siga o arquivo e **não reformate o que não mudou**.
- Sem dependências novas sem combinar.
- Comentários explicam o **porquê**.

**No app**

- Todo valor dinâmico em HTML passa por `esc()`. Sem isso, um nome malicioso executa código no navegador de outra pessoa.
- Telas começam com `shell(rota, ...)`. Depois de um `await`, confira `main.isConnected` se a pessoa puder ter mudado de tela.
- Botões que gravam usam `acao(btn, fn)`. Confirmações usam `modal()`.
- `onSnapshot` deve ir para `S.unsubs`, para ser cancelado na troca de tela.
- Datas sempre pelas funções de Brasília, nunca `new Date().toISOString().slice(0, 10)`.
- Esconder um botão não é segurança. A proteção fica nas regras ou no Worker.

**No Worker**

- Regra que impede uma ação usa `exigir(...)`, com mensagem clara para a pessoa.
- Ler e depois gravar pede `transacao()`. Dentro dela, use `ler()`; as escritas vão no `writes` devolvido.
- Funções de negócio recebem `agora`, para poderem ser testadas.
- Nada de bibliotecas do Node: o código roda no Cloudflare Workers.

**Cache do app:** ao mudar qualquer arquivo de `app/`, aumente `VERSAO` em `app/sw.js` (ex.: `v11` → `v12`).

## 16. Branches e Pull Requests

### Acesso

O repositório é público. Há dois jeitos de contribuir:

- **Colaborador (mais simples):** o Willian convida em *Settings › Collaborators*, e você envia branches direto.
- **Fork:** você copia para a sua conta e abre o PR de lá. O GitHub pode pedir aprovação do Willian para rodar os testes, e a prévia do Cloudflare pode não ser criada.

### Passo a passo

```bash
git switch main
git pull origin main
git switch -c fix/filtro-agenda-professor     # uma branch por assunto

# ...faça as mudanças e teste...

git status
git diff                                      # leia tudo antes de enviar
git add app/agenda.js app/sw.js               # só os arquivos do assunto
git commit -m "Agenda: filtro de professor continua ao trocar de semana"
git push -u origin fix/filtro-agenda-professor
```

Depois, abra o PR para a `main` no GitHub e peça a revisão do Willian (`willrogergomes`). **Quem faz o merge é o Willian**, porque o merge publica.

**Nomes de branch sugeridos:** `feat/...` (novidade), `fix/...` (correção), `site/...` (conteúdo), `docs/...`, `chore/...`. Minúsculas, sem acento, com hífens.

**Commits:** no estilo do projeto, `Área: o que mudou`. Exemplos reais: "Mural: envia a notificação na hora da publicação", "Notificações: renova o token do aparelho, teste pelo servidor e diagnóstico".

**Se a `main` andou enquanto você trabalhava:**

```bash
git fetch origin
git merge origin/main
```

### Modelo de descrição do PR

```markdown
## O que muda
(o que a pessoa vai perceber)

## Por quê

## Como testei
- [ ] Celular (~390 px) e computador
- [ ] `npm test` em testes/ (se mexi em worker/ ou firestore.rules)
- [ ] Papéis conferidos: aluno / professor / fisio / admin

## Cuidados no deploy
(índice novo? segredo novo? muda dado existente?)

## Telas
(imagens de antes e depois, sem dados reais de alunos)
```

### Antes de enviar, confira

- [ ] A branch saiu da `main` atualizada e trata **um** assunto.
- [ ] `useEmulators` está `false`.
- [ ] `VERSAO` do `sw.js` aumentou, se `app/` mudou.
- [ ] Arquivo novo do app está no `SHELL`.
- [ ] `node site/gerar.mjs` roda sem erro.
- [ ] Testes passam, se mexeu em `worker/` ou nas regras.
- [ ] Nada de `publicar/`, `node_modules/`, chaves, `.env` ou dados reais no commit.
- [ ] `git diff` só tem o que você quis mudar.

### Não faça

- Push direto ou *force push* na `main`.
- Afrouxar o `firestore.rules` para "fazer funcionar".
- Liberar escrita do app nas coleções da agenda.
- Desligar ou apagar um teste para o PR passar.
- Rodar `wrangler deploy` ou `firebase deploy` da sua máquina.
- Mudar `.github/workflows/`, `wrangler.*` ou o formato dos ids sem combinar antes.

> ⚠️ **Prévia do PR:** o Cloudflare pode criar um endereço de teste para a branch. Ele usa o **banco real**. Navegar é seguro; **não publique no mural nem mude papéis por ali**, porque o Worker de produção vai enviar a notificação aos alunos. Os botões da agenda são recusados nesse endereço (CORS), e o login com Google pode não funcionar.

## 17. Usando o Google Antigravity

1. Clone o repositório e abra a **pasta raiz** `espaco-due` como workspace, não uma subpasta.
2. Crie a branch **antes** de pedir a mudança ao agente.
3. As regras para o agente estão no arquivo `AGENTS.md`, na raiz. O Antigravity lê esse arquivo sozinho, em toda conversa ([documentação](https://antigravity.google/docs/rules.md)). Cada arquivo de regras é cortado acima de 24.000 bytes; por isso, ele é um resumo e não este documento inteiro.
4. Peça um **plano** antes do código e indique a seção deste documento que trata do assunto.
5. Revise o `git diff` você mesmo. Não deixe o agente rodar `git push` na `main`, `wrangler deploy` ou `firebase deploy`.

### Exemplo de pedido ao agente

> Leia `AGENTS.md` e `docs/agendamento.md`. Quero que a tela "Minhas aulas" mostre também o nome do professor no histórico. Mexa só em `app/agenda.js` e na `VERSAO` do `app/sw.js`. Primeiro mostre o plano, sem escrever código.

## 18. Receitas: onde mexer para cada mudança

| Quero… | Mexa em |
|---|---|
| Mudar texto, endereço, WhatsApp ou horário do site | `site/conteudo.json` |
| Colocar fotos do estúdio | `site/assets/img/espaco/` + `espaco` no `conteudo.json` |
| Colocar foto de profissional | `site/assets/img/profissionais/` + `profissionais[].foto` |
| Criar página no site | `paginas['/nova/'] = pagina({...})` em `gerar.mjs` + `NAV` se for para o menu |
| Mudar a landing de fisioterapia | bloco `fisioPelvica` do `conteudo.json`; layout em `site/lp/` |
| Mudar cores do app | variáveis no `:root` de `app/styles.css` |
| Mudar o menu do app | `menu()` e `menuBase()` em `app/app.js` |
| Mudar a antecedência do lembrete | `REMINDER_MINUTES` em `wrangler.toml` e `lembreteMinutos` em `config.js` |
| Mudar o texto do lembrete | `worker/src/lembretes.js` |
| Mudar o prazo de 3 horas | `PRAZO_CANCELAMENTO_MS` (Worker), `PRAZO_MS` e textos (`app/agenda.js`), testes e doc |
| Mudar os dias de agenda futura | `DIAS_AGENDA` (Worker), textos do app, testes e doc |

**Criar uma tela no app**

1. Escreva `async function viewNova(m)` em `agenda.js` (ou no arquivo do assunto).
2. Confira o papel no começo e redirecione quem não pode.
3. Chame `shell('item-do-menu', '<div class="empty">Carregando…</div>')`, busque os dados e preencha o `main.innerHTML`, com `esc()`.
4. Acrescente `[/^#\/nova$/, viewNova]` em `routes`. A primeira regex que casar vence.
5. Ligue um link ou item de menu e aumente `VERSAO`.

**Criar uma ação da agenda**

1. Escreva a função em `worker/src/agenda.js`, com `transacao()`, `exigir()` e `agora`.
2. Acrescente a rota em `ROTAS` (`api.js`), validando os ids com `texto()` e as datas com `data()`.
3. Escreva o teste em `testes/agenda.test.mjs`.
4. No app, chame `api('sua-rota', {...})` dentro de `acao()`.
5. Atualize `docs/agendamento.md`.

**Gravar um campo novo no perfil**

1. Libere o campo no `allow update` de `users` em `firestore.rules`, com validação de tipo e tamanho.
2. Teste em `regras.test.mjs`: quem pode, quem não pode e valor inválido.
3. Acrescente ao formulário de `viewPerfil`.
4. Dado sensível vai em `privado/dados`, porque professores leem o documento principal.

## 19. Problemas comuns

| Sintoma | Causa provável |
|---|---|
| "Você não tem permissão para isso" | a regra bloqueou: consulta sem o filtro certo, campo novo não liberado ou papel errado |
| Erro "The query requires an index" no console | falta índice composto: acrescente em `firestore.indexes.json` e avise que a publicação é manual |
| "Sem conexão com o servidor" ao cancelar ou repor no computador ou na prévia | esperado: a API só aceita o endereço oficial (CORS) |
| App continua na versão antiga | cache: feche e abra; confira se `VERSAO` subiu |
| App não funciona offline depois da mudança | um arquivo do `SHELL` não existe ou tem nome errado |
| Tela "Falta configurar o Firebase" | `app/config.js` sem os dados |
| Testes não iniciam | Java ausente ou antigo, ou portas 8080/9099 em uso |
| Push não chega | *Perfil › Testar* mostra o motivo. No iPhone, o app precisa estar instalado |
| Mural "na fila" há mais de 15 min | cron parado ou segredos errados; o Admin confere em *Mural › Enviar agora* |
| Turma criada sem aulas | turma inativa, fora da vigência ou todas em feriado; *Mais › Atualizar agenda agora* |
| Trechos laranja no site | campos `[PREENCHER]` do `conteudo.json` |

## 20. Limitações e pendências conhecidas

**Limitações técnicas**

- Papéis e prazos aparecem em dois lugares (app e Worker). Mude os dois.
- Conta inativa é barrada na tela e nas ações da agenda, mas, nas regras do Firestore, `active` só é conferido para fisioterapeutas.
- Mural com muitos aparelhos é enviado em partes, cerca de 40 por execução.
- *Pessoas* e a busca de alunos leem a coleção `users` inteira. Serve para um estúdio, não para milhares de contas.
- Alguns textos ainda falam em "inscrição" pelo app (passo 2 de "Como funciona" no site, `index.html`, manifest e política de privacidade). Hoje quem matricula é o estúdio.
- `docs/agendamento.md` cita Java 11+; use o 21, igual ao GitHub.

**Funcionalidades em aberto** (combine antes de começar)

- Cancelar uma aula pontual (professor doente) com crédito automático.
- Fila de espera em aula lotada.
- Paciente ver a própria ficha; ficha para quem não tem conta.
- Domínio próprio `espacodue.com.br`.

**Conteúdo a preencher no site:** endereço, WhatsApp, telefone, e-mail, Instagram, horários, fotos, nomes das profissionais e dados da fisioterapeuta.

### Glossário

| Termo | Significado |
|---|---|
| Turma | horário fixo semanal (`classes`) |
| Aula | uma data específica da turma (`class_sessions`) |
| Matrícula | aluno fixo na turma (`enrollments`) |
| Reserva | lugar do aluno em uma aula (`bookings`) |
| Reposição | aula feita com um crédito |
| Evolução | registro de um atendimento de fisioterapia |
| CREFITO | registro profissional do fisioterapeuta |
| PWA | site que se instala como app |
| Worker | programa que roda nos servidores do Cloudflare |
| Service worker | script do navegador para offline e push (não é o Worker) |
| ID token | prova de login que o app envia à API |
