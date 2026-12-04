# Agendamento de Pilates · arquitetura do banco (Supabase/PostgreSQL)

Primeiro passo do novo sistema de agendamento: banco, permissões e regras de negócio.
Nada aqui mexe no app atual (Firebase); é um projeto Supabase separado.

```
supabase/
  migrations/
    20261204000100_esquema.sql            tipos, tabelas, índices, constraints
    20261204000200_rbac_rls.sql           papéis, perfil automático, RLS
    20261204000300_regras_negocio.sql     RPCs e gatilhos de sincronização
    20261204000400_feriados_nacionais.sql cálculo da Páscoa + feriados 2026–2030
    20261204000500_rotinas_agendadas.sql  pg_cron (agenda diária, expiração, feriados do ano)
  tests/
    00_shim_supabase_local.sql            simula auth.uid()/roles num Postgres puro
    01_regras_negocio.sql                 testes das regras e da RLS
    02_concorrencia.sh                    duas reservas simultâneas na última vaga
```

## 1. Modelo de dados

```mermaid
erDiagram
  auth_users ||--|| users : "perfil 1:1"
  users ||--o{ classes : "teacher_id"
  users ||--o{ enrollments : "student_id"
  classes ||--o{ enrollments : "matrícula fixa"
  classes ||--o{ class_sessions : "gera (60 dias)"
  users ||--o{ class_sessions : "teacher_id (cópia)"
  class_sessions ||--o{ bookings : "vagas"
  users ||--o{ bookings : "student_id"
  enrollments |o--o{ bookings : "regular"
  makeup_credits |o--o| bookings : "reposicao consome"
  bookings |o--o| makeup_credits : "cancelamento gera"
  users ||--o{ makeup_credits : "student_id"

  users {
    uuid id PK "= auth.users.id"
    text full_name
    bool is_admin
    bool is_teacher
    bool is_student
    bool active
  }
  classes {
    uuid id PK
    uuid teacher_id FK
    smallint day_of_week "0=dom..6=sáb"
    time start_time
    smallint duration_minutes
    smallint max_capacity
    bool active
    date valid_from
    date valid_until
  }
  enrollments {
    uuid id PK
    uuid class_id FK
    uuid student_id FK
    date start_date
    date end_date "null = ativa"
  }
  holidays {
    bigint id PK
    date date UK
    text description
    holiday_type type "nacional | local"
  }
  class_sessions {
    uuid id PK
    uuid class_id FK
    uuid teacher_id FK
    date session_date
    timestamptz starts_at
    timestamptz ends_at
    smallint max_capacity
  }
  bookings {
    uuid id PK
    uuid session_id FK
    uuid student_id FK
    booking_type type "regular | reposicao"
    booking_status status
    uuid enrollment_id FK
    uuid makeup_credit_id FK
    timestamptz cancelled_at
    timestamptz attendance_marked_at
  }
  makeup_credits {
    uuid id PK
    uuid student_id FK
    char7 reference_month "YYYY-MM"
    credit_status status "disponivel | utilizado | expirado"
    date expires_on "último dia do mês"
    uuid origin_booking_id FK
  }
```

**Status da reserva (`booking_status`):** `confirmado` → `presente` | `falta_injustificada` (chamada), ou `cancelado_no_prazo` | `cancelado_fora_prazo`. Só `confirmado` e `presente` ocupam vaga.

**Garantias no próprio banco**

| Regra | Como |
|---|---|
| Aluno não tem duas matrículas sobrepostas na mesma turma | `EXCLUDE USING gist` com `daterange` |
| Matrícula fixa não passa da lotação | gatilho `enrollments_valida` com `FOR UPDATE` na turma |
| Uma aula por turma por dia | `UNIQUE (class_id, session_date)` |
| Gerador nunca recria reserva regular cancelada | índice único parcial `(session_id, student_id) WHERE type='regular'` |
| Aluno não ocupa duas vagas na mesma aula | índice único parcial nos status ativos |
| Reposição sempre aponta um crédito, e cada crédito só é usado uma vez | `CHECK` + `UNIQUE (makeup_credit_id)` |
| Cancelamento/chamada sempre com data | `CHECK` amarrando status a `cancelled_at` / `attendance_marked_at` |
| `teacher_id` é professor ativo, `student_id` é aluno ativo | gatilhos de validação |

"Hoje", "mês corrente" e o horário das aulas usam o fuso `America/Sao_Paulo` (`fuso_clinica()`, `hoje_local()`).

## 2. Permissões (RBAC + RLS)

Papéis são flags acumuláveis em `users` (Admin + Professor ao mesmo tempo funciona). Só o Admin altera flags (gatilho `users_protege_papeis`). Todo cadastro novo no Supabase Auth vira aluno automaticamente (`handle_new_user`).

| Tabela | Aluno | Professor | Admin |
|---|---|---|---|
| `users` | só o próprio (edita nome/telefone) | lê todos os alunos (lista global) | tudo |
| `classes` | turmas em que está matriculado | só as suas (`teacher_id`) | tudo |
| `enrollments` | as próprias | lê e vincula/desvincula alunos **nas suas turmas** | tudo |
| `class_sessions` | aulas em que tem reserva; vitrine via `vitrine_reposicao()` | só as suas | tudo |
| `bookings` | as próprias (sem escrita direta) | das suas aulas (sem escrita direta) | tudo |
| `makeup_credits` | os próprios | não vê | tudo |
| `holidays` | lê | lê | cadastra |

Escrita em `bookings` e `makeup_credits` por aluno e professor acontece **só pelas funções** abaixo, que validam dono/papel. `anon` não acessa nada. Políticas que cruzam tabelas usam funções do schema `private` (fora da API) para não haver recursão de RLS.

## 3. Funções (chamadas pelo app com `supabase.rpc(...)`)

| Função | Quem | O que faz |
|---|---|---|
| `cancelar_aula(booking_id)` → jsonb | aluno dono, professor da aula, Admin | Até 3h antes: `cancelado_no_prazo`. Se era **regular**, conta os créditos do aluno no `YYYY-MM` da aula e cria 1 crédito `disponivel` (válido até o fim daquele mês) se houver menos de 2. Se era **reposição**, só libera a vaga; o crédito segue `utilizado` e conta no limite. Com menos de 3h o aluno recebe erro; equipe registra `cancelado_fora_prazo`, sem crédito. Retorna `{status, credito_gerado, credit_id}`. |
| `agendar_reposicao(session_id)` → booking_id | aluno | `SELECT … FOR UPDATE` na aula, confere: futura, do mês corrente, sem feriado, aluno sem reserva nela, `count(confirmado, presente) < max_capacity`, crédito `disponivel` do mês. Marca o crédito `utilizado` e cria a reserva `reposicao`. |
| `gerar_agenda_futura(dias=60)` | Admin ou pg_cron | Cria as aulas das turmas ativas nos próximos 60 dias, pulando `holidays`, e as reservas `regular` das matrículas vigentes. Idempotente. Retorna `(aulas_criadas, reservas_criadas, reservas_sem_vaga)`. |
| `marcar_presenca(booking_id, status)` | professor da aula, Admin | `presente` ou `falta_injustificada`, só no dia da aula ou depois. Falta não gera crédito. |
| `registrar_chamada(session_id, {booking_id: status})` | professor da aula, Admin | A chamada inteira de uma vez. |
| `expirar_creditos()` | Admin ou pg_cron | `disponivel` com `expires_on` vencido vira `expirado`. Roda todo dia 00:05; na virada do mês expira os do mês anterior. |
| `vitrine_reposicao()` | aluno | Aulas futuras do mês corrente com vaga, já com `vagas_livres`, sem expor quem reservou. |
| `meu_saldo_creditos()` | aluno | Saldo do mês corrente: disponíveis, utilizados, expirados, gerados no mês (limite 2). |
| `gerar_feriados_nacionais(ano, pontos_facultativos=false)` | Admin ou pg_cron | Feriados nacionais do ano (inclui Sexta-feira Santa pela Páscoa e 20/11). Carnaval e Corpus Christi entram só com o parâmetro, por serem pontos facultativos. |

**Sincronização automática (gatilhos)**

- **Matrícula criada/encerrada/alterada:** apaga as reservas regulares **futuras e confirmadas** que saíram da vigência e cria as que faltam. Aulas passadas, presenças e cancelamentos ficam como estão.
- **Turma criada:** já gera as aulas dos próximos 60 dias.
- **Turma com dia/horário/duração/vigência alterados ou desativada:** refaz as aulas futuras dela. Reposições já marcadas nessas aulas devolvem o crédito ao aluno.
- **Troca de professor ou de lotação:** propaga só às aulas futuras.
- **Feriado cadastrado:** remove as aulas futuras daquela data (devolvendo créditos de reposição). **Feriado removido:** recria.

**Concorrência:** `agendar_reposicao` e o gerador travam a `class_session` com `FOR UPDATE`; a contagem de créditos de um aluno no mês é serializada com `pg_advisory_xact_lock`, então dois cancelamentos simultâneos não criam um 3º crédito. O teste `02_concorrencia.sh` prova o caso da última vaga (e falha se o `FOR UPDATE` for removido).

**Rotinas (pg_cron, horário de Brasília):** 00:05 expira créditos, 00:15 completa a janela de 60 dias, 1º/12 cadastra os feriados do ano seguinte.

## 4. Telas sugeridas

**Aluno** (PWA, celular primeiro)
1. **Início:** próxima aula (data, hora, professor), botão Cancelar com o prazo visível ("pode cancelar até 07:00"), saldo do mês ("1 crédito disponível · expira 31/12").
2. **Minhas aulas:** lista das reservas futuras e histórico (presente, falta, cancelada), com selo Regular/Reposição.
3. **Repor aula (vitrine):** aulas do mês corrente com vagas, filtro por dia/horário/professor, botão Reservar (desabilitado sem crédito). Usa `vitrine_reposicao()`.
4. **Confirmação de cancelamento:** diz antes de confirmar se vai gerar crédito ("você já usou 2 créditos este mês: a vaga será liberada sem crédito").
5. **Perfil:** nome, telefone, sair.

**Professor**
1. **Hoje:** aulas do dia com lotação (ex.: 3/4) e atalho para a chamada.
2. **Chamada:** lista dos alunos confirmados com Presente/Falta em um toque, salvar tudo (`registrar_chamada`). Também acessível para aulas de dias anteriores pendentes.
3. **Minhas turmas:** turmas fixas com alunos matriculados; **vincular aluno** (busca na lista global) e **encerrar matrícula** com data.
4. **Agenda:** semana/mês das suas aulas, com reservas regulares e reposições.

**Admin** (desktop primeiro; se também for professor, vê as telas de Professor)
1. **Painel:** ocupação da semana, aulas lotadas, chamadas pendentes, créditos a expirar no mês.
2. **Agenda geral:** todas as aulas por dia/semana, filtro por professor; abrir aula, ver reservas, cancelar em nome do aluno (inclusive fora do prazo).
3. **Turmas:** criar/editar (dia, horário, duração, lotação, professor, vigência), desativar.
4. **Pessoas:** alunos e equipe, ligar/desligar papéis (Admin/Professor/Aluno), ativar/inativar.
5. **Aluno (detalhe):** matrículas, histórico, créditos do mês, ajuste manual.
6. **Feriados:** lista por ano, cadastrar feriado local, botão "gerar feriados nacionais do ano".
7. **Relatórios:** frequência, faltas, uso de reposição por mês.

## 5. Como aplicar e testar

**No Supabase:** `supabase link --project-ref <ref>` e `supabase db push` (aplica as migrations em ordem). Depois, no SQL Editor, marque o primeiro Admin:

```sql
update public.users set is_admin = true, is_teacher = true where email = 'seu-email';
```

**Testes num Postgres 15+ local** (sem Supabase):

```bash
createdb teste
for f in tests/00_shim_supabase_local.sql migrations/*.sql tests/01_regras_negocio.sql; do
  psql -d teste -v ON_ERROR_STOP=1 -f "$f"
done
PSQL="psql -d teste" bash tests/02_concorrencia.sh
```

## 6. Decisões tomadas e pontos em aberto

Decisões (fáceis de mudar se preferir outro comportamento):
- O aluno cancelando com menos de 3h **recebe erro** no app; `cancelado_fora_prazo` é registrado pela equipe.
- Se uma reposição ocupou a vaga antes de uma matrícula nova, o gerador **não faz overbooking**: pula e conta em `reservas_sem_vaga`.
- O crédito vale para o mês **da aula cancelada** (ex.: cancelar em 28/11 a aula de 02/12 gera crédito de dezembro, usável a partir de 01/12).
- Feriado novo apaga as aulas futuras daquela data e devolve créditos de reposição; não gera crédito novo para as regulares.
- Reservas regulares removidas por fim de matrícula são apagadas (não viram "cancelado").

Em aberto:
- **Migração do Firebase:** o app atual usa Firestore (`turmas`, `inscricoes`, `users`). Quer um plano para migrar usuários, turmas e inscrições para o Supabase, ou o novo sistema começa do zero?
- **Cancelar uma aula pontual** (professor doente): hoje dá para cadastrar um feriado `local` na data, mas isso fecha a clínica inteira. Vale ter um status de aula cancelada pela clínica, com crédito automático para os alunos?
- **Fila de espera** para aulas lotadas na vitrine.
- **Notificações** (lembrete de aula, crédito expirando): podem reaproveitar o Worker de notificações atual.
