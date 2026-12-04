# Agendamento de Pilates · arquitetura no Firebase

Primeiro passo do sistema de agendamento: dados, permissões e regras de negócio, no mesmo Firebase do app atual (projeto `app-due`, plano Spark). Ainda não há telas novas; o app de hoje continua funcionando como está.

## 1. Visão geral

```mermaid
flowchart LR
  app["App (PWA)<br/>Aluno · Professor · Admin"]
  rules{{"firestore.rules<br/>leitura por papel"}}
  fs[("Firestore<br/>app-due")]
  api["Worker espaco-due-notificacoes<br/>POST /api/*<br/>(conta de serviço)"]
  cron["Cron diário 00:15<br/>feriados · expiração · 60 dias"]

  app -- "lê (onSnapshot / getDocs)" --> rules --> fs
  app -- "ações com ID token" --> api
  api -- "transações REST" --> fs
  cron --> api
```

- **O app só lê** as coleções da agenda, filtrado pelas regras do Firestore.
- **Toda escrita passa pela API do Worker** (`worker/src/agenda.js`): cancelar, reservar reposição, chamada, matrículas, turmas e feriados. O Worker confere o ID token do Firebase Auth, lê o perfil e aplica as regras dentro de **transações do Firestore**. Como a conta de serviço é a única que escreve, ninguém burla prazo, crédito ou lotação mexendo no app.
- Não usa Cloud Functions (exigiria o plano Blaze). O Worker já existe (lembretes e mural) e ganhou as rotas `/api/*` e um segundo cron.

## 2. Coleções e documentos

Os ids são montados a partir dos dados. Isso garante unicidade sem índice único e torna a geração idempotente.

| Coleção / id | Campos |
|---|---|
| `users/{uid}` (já existe) | `nome`, `email`, `telefone`, **`isAdmin`, `isTeacher`, `isStudent`** (flags acumuláveis). O campo antigo `role` continua valendo: `admin`, `professor` e `aluno` equivalem às flags. |
| `classes/{classId}` | `name`, `teacherId`, `teacherName`, `dayOfWeek` (0=domingo…6), `startTime` "HH:MM", `durationMinutes`, `maxCapacity`, `active`, `validFrom`, `validUntil`, `createdAt`, `updatedAt` |
| `enrollments/{classId}_{studentId}` | `classId`, `studentId`, `studentName`, `teacherId`, `startDate`, `endDate` (null = ativa), `createdBy` |
| `holidays/{YYYY-MM-DD}` | `date`, `description`, `type` ('nacional' \| 'local') |
| `class_sessions/{classId}_{YYYY-MM-DD}` | `classId`, `className`, `teacherId`, `teacherName`, `date`, `month` "YYYY-MM", `startTime`, `startsAt`, `endsAt`, `maxCapacity`, **`occupied`** (reservas `confirmado` + `presente`), `attendanceTakenAt` |
| `bookings/{sessionId}_{studentId}` | `sessionId`, `classId`, `className`, `teacherId`, `studentId`, `studentName`, `date`, `month`, `startsAt`, `type` ('regular' \| 'reposicao'), `status`, `enrollmentId` ou `creditId`, `cancelledAt/By`, `attendanceMarkedAt/By` |
| `makeup_credits/{studentId}_{YYYY-MM}_{1\|2}` | `studentId`, `month`, `status` ('disponivel' \| 'utilizado' \| 'expirado'), `expiresOn` (último dia do mês), `originBookingId`, `usedBookingId`, `usedAt`, `expiredAt` |

**Status da reserva:** `confirmado` → `presente` ou `falta_injustificada` (chamada), ou `cancelado_no_prazo` ou `cancelado_fora_prazo`.

**Garantias que vêm do formato dos ids**
- Uma aula por turma por dia: o id é `classId_data`.
- Uma reserva por aluno por aula: o id é `sessionId_studentId`. Por isso o gerador nunca recria uma reserva que o aluno cancelou.
- **No máximo 2 créditos por aluno por mês:** só existem as posições `_1` e `_2`, e um crédito é criado com a pré-condição "não existe".
- Lotação: `occupied` é atualizado na mesma transação de cada reserva, cancelamento e chamada.

Os campos copiados nas reservas (`teacherId`, `startsAt`, `className`) existem para as regras do Firestore e para o app listar sem juntar coleções. A sincronização da agenda atualiza essas cópias quando a aula muda.

## 3. Permissões (`firestore.rules`)

| Coleção | Aluno | Professor | Admin |
|---|---|---|---|
| `users` | só o próprio (edita nome, telefone, foto) | lista todos (lista global de alunos) | tudo, inclusive mudar as flags |
| `classes` | turmas em que está matriculado | só as suas | todas |
| `enrollments` | as próprias | das suas turmas | todas |
| `class_sessions` | todas (vitrine: só horário e lotação, sem nomes de alunos) | só as suas | todas |
| `bookings` | as próprias | das suas aulas | todas |
| `makeup_credits` | os próprios | não vê | todos |
| `holidays` | lê | lê | lê |

A escrita nas coleções da agenda é bloqueada para todos (`allow write: if false`). Ela acontece pela API do Worker.

No cadastro, a conta nasce como aluno (`role: 'aluno'`, opcionalmente `isStudent: true`). Ninguém se promove sozinho; só o Admin altera papéis.

## 4. Regras de negócio (API do Worker)

O app chama `POST https://espaco-due-notificacoes.<conta>.workers.dev/api/<rota>` com `Authorization: Bearer <await user.getIdToken()>` e um corpo JSON. A resposta é `{ ok, resultado }` ou `{ erro }` com o código HTTP correspondente.

| Rota | Quem | Equivale a | O que faz |
|---|---|---|---|
| `cancelar-aula` `{bookingId}` | dono da reserva, professor da aula, Admin | `cancelar_aula` | Até 3h antes: `cancelado_no_prazo` e libera a vaga. Se era **regular**, cria 1 crédito `disponivel` no mês da aula (válido até o último dia daquele mês), desde que o aluno ainda não tenha 2 créditos nesse mês. Se era **reposição**, só libera a vaga, e o crédito continua `utilizado`, contando no limite. Com menos de 3h o aluno recebe erro; a equipe consegue registrar `cancelado_fora_prazo`, sem crédito. Depois que a aula começou, só pela chamada. |
| `agendar-reposicao` `{sessionId}` | aluno | `agendar_reposicao` | **Transação** que lê e trava a aula, a reserva, o feriado e os créditos do mês. Confere se a aula é futura e do mês corrente, se não há feriado, se o aluno ainda não tem reserva nela, se `occupied < maxCapacity` e se há crédito disponível. Depois soma 1 em `occupied`, marca o crédito como `utilizado` e cria a reserva `reposicao`. |
| `chamada` `{sessionId, chamada: {bookingId: 'presente' \| 'falta_injustificada'}}` | professor da aula, Admin | lista de presença | Só no dia da aula ou depois. Reservas canceladas não entram. Falta não gera crédito. |
| `matricula/vincular` `{classId, studentId, startDate?}` | professor da turma, Admin | | Respeita a lotação da turma fixa (transação) e cria as reservas regulares das aulas futuras. |
| `matricula/encerrar` `{classId, studentId, endDate?}` | professor da turma, Admin | | Apaga só as reservas regulares **futuras e confirmadas** depois da data de fim. |
| `turma` `{classId?, dados}` | Admin | | Cria ou edita a turma e ajusta as aulas futuras. |
| `feriado` `{acao: 'adicionar' \| 'remover' \| 'nacionais', …}` | Admin | | Cadastra ou remove um feriado, ou gera os nacionais de um ano, e ajusta a agenda. |
| `agenda/gerar` | Admin | `gerar_agenda_futura` | Roda a sincronização na hora. |

**Sincronização da agenda (`gerar_agenda_futura`)**

Roda no cron diário e depois de cada mudança em matrícula, turma ou feriado. Mexe só no que é **futuro**:
- Cria as aulas das turmas ativas nos próximos 60 dias, pulando `holidays`, já com as reservas `regular` dos alunos matriculados naquela data.
- Se a matrícula terminou, remove as reservas regulares futuras que ainda estavam confirmadas. Passado, presença e cancelamentos ficam como estão.
- Se a turma mudou de professor, lotação, horário ou nome, atualiza as aulas futuras e as cópias nas reservas.
- Se a turma mudou de dia, foi desativada, ou se um feriado novo caiu numa data com aula, apaga as aulas futuras afetadas. Quem tinha reposição marcada nelas **recebe o crédito de volta**. Se o feriado for removido, a aula volta.
- Se uma reposição já ocupou a vaga antes de uma matrícula nova, **não faz overbooking**: conta em `reservasSemVaga`.
- Cada aula e as reservas dela vão num mesmo commit, com pré-condição de versão. Se uma reposição mexeu na aula no meio do caminho, o commit falha e a sincronização relê tudo e tenta de novo.

**Concorrência:** o Firestore trava os documentos lidos dentro de uma transação. Duas pessoas reservando a última vaga ao mesmo tempo são atendidas uma de cada vez, e a segunda recebe "Aula lotada". O teste de concorrência roda 5 rodadas disso e falha se a transação for removida.

**Rotina diária (cron `15 3 * * *`, 00:15 em Brasília):**
1. Garante os feriados nacionais do ano corrente e do próximo. Um feriado que o Admin apagou de propósito não volta.
2. Expira os créditos `disponivel` vencidos. Na virada do mês, os do mês anterior viram `expirado`.
3. Sincroniza os próximos 60 dias.

**Feriados nacionais:** Confraternização, Sexta-feira Santa (calculada pela Páscoa), Tiradentes, Trabalho, Independência, Aparecida, Finados, República, Consciência Negra (20/11, Lei 14.759/2023) e Natal. Carnaval e Corpus Christi são pontos facultativos e só entram se o Admin pedir.

**Fuso:** "hoje" e "mês corrente" seguem `America/Sao_Paulo`. Os horários das aulas usam UTC-3 fixo, porque o Brasil não tem horário de verão desde 2019.

## 5. Telas sugeridas

**Aluno** (celular)
1. **Início:** próxima aula com o botão Cancelar e o prazo visível ("pode cancelar até 07:00"), e o saldo do mês ("1 crédito · vale até 31/12").
2. **Minhas aulas:** reservas futuras e histórico (presente, falta, cancelada), com selo Regular ou Reposição. Consulta `bookings where studentId == uid orderBy startsAt`.
3. **Repor aula (vitrine):** aulas do mês corrente com `occupied < maxCapacity`, filtros por dia, horário e professor, e botão Reservar (desabilitado sem crédito). Consulta `class_sessions where month == mês atual orderBy startsAt`.
4. **Confirmação de cancelamento:** avisa antes se vai gerar crédito ("você já usou os 2 créditos do mês: a vaga será liberada sem crédito").
5. **Perfil:** como já existe.

**Professor**
1. **Hoje:** aulas do dia com lotação (ex.: 3/4) e atalho para a chamada.
2. **Chamada:** alunos confirmados com Presente ou Falta em um toque e Salvar. Também mostra chamadas pendentes de dias anteriores.
3. **Minhas turmas:** alunos fixos, **vincular aluno** (busca na lista global) e **encerrar matrícula** com data.
4. **Agenda:** semana e mês das suas aulas, com regulares e reposições.

**Admin** (computador; quem também é professor vê as telas de Professor)
1. **Painel:** ocupação da semana, aulas lotadas, chamadas pendentes, créditos a vencer no mês.
2. **Agenda geral:** todas as aulas, filtro por professor; abrir uma aula, ver reservas, cancelar em nome do aluno (inclusive fora do prazo).
3. **Turmas:** criar e editar (dia, horário, duração, lotação, professor, vigência) e desativar.
4. **Pessoas:** ligar e desligar papéis (Admin, Professor, Aluno) e ativar ou inativar contas.
5. **Aluno (detalhe):** matrículas, histórico, créditos do mês.
6. **Feriados:** lista por ano, cadastrar feriado local, gerar os nacionais.
7. **Relatórios:** frequência, faltas, uso de reposição por mês.

## 6. Arquivos

```
firestore.rules              + coleções da agenda e papéis por flag (compatível com "role")
firestore.indexes.json       índices compostos das consultas do app
worker/src/agenda.js         regras de negócio (transações, sincronização, feriados, expiração)
worker/src/api.js            rotas POST /api/*, CORS, erros
worker/src/auth.js           verificação do ID token do Firebase Auth
worker/src/firebase.js       cliente Firestore/FCM (saiu do index.js) + transações e lotes
worker/src/index.js          + rota /api e cron diário da agenda
worker/wrangler.toml         + cron "15 3 * * *" e API_ORIGINS
testes/                      testes no emulador (regras, agenda, concorrência, token)
.github/workflows/testes.yml roda os testes em cada PR
```

**Testar:** `cd testes && npm ci && npm test`. Precisa de Java 11+; o emulador do Firestore sobe sozinho.

**Publicar:**
- `firestore.rules` e o Worker são publicados sozinhos quando o PR entra na `main` (GitHub Actions e Workers Builds).
- Os índices são uma vez só: `npx firebase-tools deploy --only firestore:indexes --project app-due`. Também dá para clicar no link que o Firestore mostra no console na primeira consulta.

## 7. Decisões tomadas e pontos em aberto

Decisões (fáceis de mudar):
- O aluno que tenta cancelar com menos de 3h **recebe erro** no app. `cancelado_fora_prazo` só é registrado pela equipe.
- O crédito vale para o **mês da aula cancelada**. Exemplo: cancelar em 28/11 a aula de 02/12 gera um crédito de dezembro, que pode ser usado a partir de 01/12.
- O aluno que cancelou uma aula não reserva reposição **na mesma aula** (uma reserva por aluno por aula).
- O aluno vê todas as aulas (só horário, professor e lotação) para montar a vitrine.
- Uma reserva regular removida por fim de matrícula é apagada, sem virar "cancelada".

Em aberto:
- **Convivência com o app atual:** hoje o aluno entra sozinho nas turmas (`turmas` e `inscricoes`). Na regra nova, quem matricula é o professor ou o Admin. Quando as telas novas ficarem prontas, migramos as inscrições atuais para `classes` e `enrollments` (um script), ou o novo modelo começa do zero?
- **Uma turma do app atual tem vários dias** (`dias: [1, 3]`); no modelo novo cada turma tem um dia (`dayOfWeek`). Na migração, uma turma de segunda e quarta viraria duas turmas.
- **Cancelar uma aula pontual** (professor doente) com crédito automático para os alunos.
- **Fila de espera** para aulas lotadas.
- **Lembretes:** o lembrete atual usa `turmas`; quando a agenda nova entrar em uso, ele passa a usar `class_sessions` e `bookings`.
