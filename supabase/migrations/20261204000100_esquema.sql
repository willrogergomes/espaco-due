-- =====================================================================
-- Espaço Due · Agendamento de Pilates
-- 01. Esquema: tipos, tabelas, índices e constraints
-- Alvo: PostgreSQL 15+ / Supabase. Fuso da clínica: America/Sao_Paulo.
-- =====================================================================

create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------
create type public.holiday_type   as enum ('nacional', 'local');
create type public.booking_type   as enum ('regular', 'reposicao');
create type public.booking_status as enum (
  'confirmado',            -- vaga ocupada, aula ainda não registrada
  'presente',              -- chamada: compareceu
  'falta_injustificada',   -- chamada: faltou (não gera crédito)
  'cancelado_no_prazo',    -- cancelou até 3h antes (libera a vaga)
  'cancelado_fora_prazo'   -- cancelamento tardio registrado pela equipe (sem crédito)
);
create type public.credit_status  as enum ('disponivel', 'utilizado', 'expirado');

-- Fuso único da clínica: "hoje", "mês corrente" e horários das aulas usam ele.
create function public.fuso_clinica() returns text
language sql immutable parallel safe
as $$ select 'America/Sao_Paulo'::text $$;

create function public.hoje_local() returns date
language sql stable parallel safe
as $$ select (now() at time zone public.fuso_clinica())::date $$;

create function public.set_updated_at() returns trigger
language plpgsql
as $$ begin new.updated_at := now(); return new; end $$;

-- ---------------------------------------------------------------------
-- users: perfil 1:1 com auth.users, papéis por flags (acumuláveis)
-- ---------------------------------------------------------------------
create table public.users (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text        not null default '',
  email       text,
  phone       text,
  is_admin    boolean     not null default false,
  is_teacher  boolean     not null default false,
  is_student  boolean     not null default false,
  active      boolean     not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index users_students_idx on public.users (full_name) where is_student and active;
create index users_teachers_idx on public.users (full_name) where is_teacher and active;
create trigger users_updated_at before update on public.users
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- classes: turmas recorrentes (molde semanal)
-- ---------------------------------------------------------------------
create table public.classes (
  id               uuid primary key default gen_random_uuid(),
  name             text        not null check (length(trim(name)) > 0),
  teacher_id       uuid        not null references public.users (id) on delete restrict,
  day_of_week      smallint    not null check (day_of_week between 0 and 6), -- 0 = domingo (extract(dow))
  start_time       time        not null,
  duration_minutes smallint    not null default 50 check (duration_minutes between 15 and 240),
  max_capacity     smallint    not null check (max_capacity between 1 and 50),
  active           boolean     not null default true,
  valid_from       date        not null default current_date,
  valid_until      date,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint classes_validade_ck check (valid_until is null or valid_until >= valid_from)
);
create index classes_teacher_idx on public.classes (teacher_id) where active;
create index classes_dow_idx     on public.classes (day_of_week) where active;
create trigger classes_updated_at before update on public.classes
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- enrollments: matrícula fixa do aluno na turma (período de vigência)
-- ---------------------------------------------------------------------
create table public.enrollments (
  id          uuid primary key default gen_random_uuid(),
  class_id    uuid        not null references public.classes (id) on delete cascade,
  student_id  uuid        not null references public.users (id) on delete cascade,
  start_date  date        not null default current_date,
  end_date    date,                                   -- null = matrícula ativa
  created_by  uuid        references public.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint enrollments_periodo_ck check (end_date is null or end_date >= start_date),
  -- o mesmo aluno não pode ter duas matrículas sobrepostas na mesma turma
  constraint enrollments_sem_sobreposicao_ex exclude using gist (
    class_id with =, student_id with =, daterange(start_date, end_date, '[]') with &&
  )
);
create index enrollments_student_idx on public.enrollments (student_id);
create index enrollments_class_ativas_idx on public.enrollments (class_id) where end_date is null;

-- ---------------------------------------------------------------------
-- holidays: dias sem expediente
-- ---------------------------------------------------------------------
create table public.holidays (
  id          bigint generated always as identity primary key,
  date        date         not null unique,
  description text         not null,
  type        public.holiday_type not null,
  created_at  timestamptz  not null default now()
);

-- ---------------------------------------------------------------------
-- class_sessions: aulas reais datadas (geradas a partir de classes)
-- teacher_id e max_capacity são copiados da turma (permitem substituição
-- pontual sem mexer no molde).
-- ---------------------------------------------------------------------
create table public.class_sessions (
  id            uuid primary key default gen_random_uuid(),
  class_id      uuid        not null references public.classes (id) on delete restrict,
  teacher_id    uuid        not null references public.users (id) on delete restrict,
  session_date  date        not null,
  start_time    time        not null,
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  max_capacity  smallint    not null check (max_capacity between 1 and 50),
  created_at    timestamptz not null default now(),
  constraint class_sessions_unica_por_dia unique (class_id, session_date),
  constraint class_sessions_horario_ck check (ends_at > starts_at)
);
create index class_sessions_teacher_idx on public.class_sessions (teacher_id, session_date);
create index class_sessions_date_idx    on public.class_sessions (session_date);
create index class_sessions_starts_idx  on public.class_sessions (starts_at);

-- ---------------------------------------------------------------------
-- makeup_credits: créditos de reposição (máx. 2 por aluno por mês)
-- ---------------------------------------------------------------------
create table public.makeup_credits (
  id                uuid primary key default gen_random_uuid(),
  student_id        uuid        not null references public.users (id) on delete cascade,
  reference_month   char(7)     not null check (reference_month ~ '^\d{4}-(0[1-9]|1[0-2])$'), -- 'YYYY-MM' da aula cancelada
  status            public.credit_status not null default 'disponivel',
  expires_on        date        not null,             -- último dia do reference_month
  origin_booking_id uuid        unique,               -- reserva regular cancelada que gerou o crédito
  created_at        timestamptz not null default now(),
  used_at           timestamptz,
  expired_at        timestamptz,
  constraint makeup_credits_uso_ck    check ((status = 'utilizado') = (used_at is not null)),
  constraint makeup_credits_expira_ck check ((status = 'expirado')  = (expired_at is not null))
);
create index makeup_credits_mes_idx on public.makeup_credits (student_id, reference_month);
create index makeup_credits_disponiveis_idx on public.makeup_credits (expires_on) where status = 'disponivel';

-- ---------------------------------------------------------------------
-- bookings: ocupação de vaga em uma aula
-- ---------------------------------------------------------------------
create table public.bookings (
  id                   uuid primary key default gen_random_uuid(),
  session_id           uuid        not null references public.class_sessions (id) on delete cascade,
  student_id           uuid        not null references public.users (id) on delete cascade,
  type                 public.booking_type   not null,
  status               public.booking_status not null default 'confirmado',
  enrollment_id        uuid        references public.enrollments (id) on delete set null,   -- só em 'regular'
  makeup_credit_id     uuid        unique references public.makeup_credits (id) on delete restrict, -- só em 'reposicao'
  created_at           timestamptz not null default now(),
  created_by           uuid        references public.users (id) on delete set null,
  cancelled_at         timestamptz,
  cancelled_by         uuid        references public.users (id) on delete set null,
  attendance_marked_at timestamptz,
  attendance_marked_by uuid        references public.users (id) on delete set null,
  constraint bookings_credito_ck check ((type = 'reposicao') = (makeup_credit_id is not null)),
  constraint bookings_cancelamento_ck check (
    (status in ('cancelado_no_prazo', 'cancelado_fora_prazo')) = (cancelled_at is not null)
  ),
  constraint bookings_chamada_ck check (
    (status in ('presente', 'falta_injustificada')) = (attendance_marked_at is not null)
  )
);
alter table public.makeup_credits
  add constraint makeup_credits_origem_fk foreign key (origin_booking_id)
  references public.bookings (id) on delete set null;

-- No máximo 1 reserva regular por aluno por aula (mesmo cancelada): o gerador
-- nunca recria uma reserva que o aluno cancelou.
create unique index bookings_regular_unica on public.bookings (session_id, student_id)
  where type = 'regular';
-- No máximo 1 reserva "viva" por aluno por aula.
create unique index bookings_ativa_unica on public.bookings (session_id, student_id)
  where status in ('confirmado', 'presente', 'falta_injustificada');
-- Contagem de ocupação (status que ocupam vaga).
create index bookings_ocupacao_idx on public.bookings (session_id)
  where status in ('confirmado', 'presente');
create index bookings_student_idx on public.bookings (student_id, created_at desc);
