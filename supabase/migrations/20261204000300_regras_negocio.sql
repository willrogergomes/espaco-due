-- =====================================================================
-- 03. Regras de negócio
--   RPCs (public):  gerar_agenda_futura, cancelar_aula, agendar_reposicao,
--                   marcar_presenca, registrar_chamada, expirar_creditos,
--                   vitrine_reposicao, meu_saldo_creditos
--   Internas (private): geração, sincronização de matrícula, remoção de aulas
-- Todas as RPCs são SECURITY DEFINER: validam papel/dono por conta própria.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Remove uma aula futura (feriado novo, turma alterada/desativada).
-- Reposições confirmadas nela devolvem o crédito ao aluno.
-- ---------------------------------------------------------------------
create function private.remover_aula_futura(p_session_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.class_sessions where id = p_session_id and starts_at > now()) then
    return;  -- aula passada nunca é apagada (histórico/chamada)
  end if;

  update public.makeup_credits mc
     set status = 'disponivel', used_at = null
    from public.bookings b
   where b.session_id = p_session_id
     and b.type = 'reposicao'
     and b.status = 'confirmado'
     and mc.id = b.makeup_credit_id
     and mc.status = 'utilizado';

  delete from public.class_sessions where id = p_session_id;  -- reservas vão junto (cascade)
end $$;

-- ---------------------------------------------------------------------
-- Geração da agenda (núcleo, sem checagem de papel)
-- ---------------------------------------------------------------------
create function private.gerar_agenda(p_dias int default 60, p_class_id uuid default null)
returns table (aulas_criadas int, reservas_criadas int, reservas_sem_vaga int)
language plpgsql security definer set search_path = ''
as $$
declare
  v_hoje     date := public.hoje_local();
  v_fim      date := public.hoje_local() + p_dias;
  v_tz       text := public.fuso_clinica();
  v_aulas    int  := 0;
  v_reservas int  := 0;
  v_sem_vaga int  := 0;
  v_ocupadas int;
  s          record;
  e          record;
begin
  -- 1) Aulas: uma por turma ativa e dia da semana, pulando feriados
  with datas as (
    select c.id as class_id, c.teacher_id, c.start_time, c.duration_minutes, c.max_capacity,
           d::date as session_date
      from public.classes c
     cross join lateral generate_series(
             greatest(v_hoje, c.valid_from)::timestamp,
             least(v_fim, coalesce(c.valid_until, v_fim))::timestamp,
             interval '1 day') as d
     where c.active
       and (p_class_id is null or c.id = p_class_id)
       and extract(dow from d) = c.day_of_week
       and not exists (select 1 from public.holidays h where h.date = d::date)
  ), ins as (
    insert into public.class_sessions
           (class_id, teacher_id, session_date, start_time, starts_at, ends_at, max_capacity)
    select class_id, teacher_id, session_date, start_time,
           (session_date + start_time) at time zone v_tz,
           (session_date + start_time + make_interval(mins => duration_minutes)) at time zone v_tz,
           max_capacity
      from datas
     where (session_date + start_time) at time zone v_tz > now()
    on conflict (class_id, session_date) do nothing
    returning 1
  )
  select count(*) into v_aulas from ins;

  -- 2) Reservas regulares para matrículas vigentes em cada aula futura.
  --    Trava a aula (FOR UPDATE) para não disputar vaga com agendar_reposicao.
  for s in
    select cs.id, cs.class_id, cs.session_date, cs.max_capacity
      from public.class_sessions cs
     where cs.starts_at > now()
       and cs.session_date <= v_fim
       and (p_class_id is null or cs.class_id = p_class_id)
       and exists (
             select 1 from public.enrollments en
              where en.class_id = cs.class_id
                and en.start_date <= cs.session_date
                and (en.end_date is null or en.end_date >= cs.session_date)
                and not exists (select 1 from public.bookings b
                                 where b.session_id = cs.id and b.student_id = en.student_id
                                   and (b.type = 'regular' or b.status in ('confirmado','presente','falta_injustificada'))))
     order by cs.starts_at
     for update of cs
  loop
    select count(*) into v_ocupadas
      from public.bookings b
     where b.session_id = s.id and b.status in ('confirmado', 'presente');

    for e in
      select en.id, en.student_id
        from public.enrollments en
       where en.class_id = s.class_id
         and en.start_date <= s.session_date
         and (en.end_date is null or en.end_date >= s.session_date)
         and not exists (select 1 from public.bookings b
                          where b.session_id = s.id and b.student_id = en.student_id
                            and (b.type = 'regular' or b.status in ('confirmado','presente','falta_injustificada')))
       order by en.created_at
    loop
      if v_ocupadas >= s.max_capacity then
        v_sem_vaga := v_sem_vaga + 1;   -- vaga já tomada por reposição: não faz overbooking
        continue;
      end if;
      insert into public.bookings (session_id, student_id, type, status, enrollment_id)
      values (s.id, e.student_id, 'regular', 'confirmado', e.id)
      on conflict do nothing;
      if found then
        v_ocupadas := v_ocupadas + 1;
        v_reservas := v_reservas + 1;
      end if;
    end loop;
  end loop;

  return query select v_aulas, v_reservas, v_sem_vaga;
end $$;

-- RPC: Admin ou rotina agendada (pg_cron roda sem JWT, auth.uid() nulo)
create function public.gerar_agenda_futura(p_dias int default 60)
returns table (aulas_criadas int, reservas_criadas int, reservas_sem_vaga int)
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Somente o Admin gera a agenda' using errcode = '42501';
  end if;
  if p_dias not between 1 and 120 then
    raise exception 'p_dias deve estar entre 1 e 120' using errcode = '22023';
  end if;
  return query select * from private.gerar_agenda(p_dias, null);
end $$;

-- ---------------------------------------------------------------------
-- Matrícula fixa alterada: só reservas FUTURAS mudam
-- ---------------------------------------------------------------------
create function private.sincronizar_matricula() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_old public.enrollments := case when tg_op in ('UPDATE','DELETE') then old end;
  v_new public.enrollments := case when tg_op in ('INSERT','UPDATE') then new end;
begin
  -- Remove reservas regulares futuras que saíram da vigência (ou da matrícula apagada)
  if v_old.id is not null then
    delete from public.bookings b
     using public.class_sessions s
     where s.id = b.session_id
       and b.student_id = v_old.student_id   -- (enrollment_id já pode ter virado null pela FK)
       and s.session_date >= v_old.start_date
       and (v_old.end_date is null or s.session_date <= v_old.end_date)
       and s.class_id = v_old.class_id
       and b.type = 'regular'
       and b.status = 'confirmado'
       and s.starts_at > now()
       and (v_new.id is null
            or s.session_date < v_new.start_date
            or (v_new.end_date is not null and s.session_date > v_new.end_date));
  end if;

  -- Cria as reservas regulares futuras que faltarem
  if v_new.id is not null then
    perform private.gerar_agenda(60, v_new.class_id);
  end if;
  return null;
end $$;

create trigger enrollments_sincroniza
  after insert or update or delete on public.enrollments
  for each row execute function private.sincronizar_matricula();

-- ---------------------------------------------------------------------
-- Turma alterada: propaga às aulas futuras
-- ---------------------------------------------------------------------
create function private.sincronizar_turma() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  if new.day_of_week      is distinct from old.day_of_week
  or new.start_time       is distinct from old.start_time
  or new.duration_minutes is distinct from old.duration_minutes
  or new.active           is distinct from old.active
  or new.valid_from       is distinct from old.valid_from
  or new.valid_until      is distinct from old.valid_until then
    -- Horário/dia/vigência mudou: refaz as aulas futuras da turma
    for r in select id from public.class_sessions where class_id = new.id and starts_at > now() loop
      perform private.remover_aula_futura(r.id);
    end loop;
    perform private.gerar_agenda(60, new.id);
  else
    if new.teacher_id is distinct from old.teacher_id then
      update public.class_sessions set teacher_id = new.teacher_id
       where class_id = new.id and starts_at > now() and teacher_id = old.teacher_id;
    end if;
    if new.max_capacity is distinct from old.max_capacity then
      update public.class_sessions set max_capacity = new.max_capacity
       where class_id = new.id and starts_at > now() and max_capacity = old.max_capacity;
      perform private.gerar_agenda(60, new.id);
    end if;
  end if;
  return null;
end $$;

create trigger classes_sincroniza
  after update on public.classes
  for each row execute function private.sincronizar_turma();

create function private.turma_nova() returns trigger
language plpgsql security definer set search_path = ''
as $$ begin perform private.gerar_agenda(60, new.id); return null; end $$;

create trigger classes_gera_agenda
  after insert on public.classes
  for each row execute function private.turma_nova();

-- ---------------------------------------------------------------------
-- Feriado cadastrado/removido
-- ---------------------------------------------------------------------
create function private.sincronizar_feriado() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  if tg_op in ('INSERT', 'UPDATE') then
    for r in select id from public.class_sessions where session_date = new.date and starts_at > now() loop
      perform private.remover_aula_futura(r.id);
    end loop;
  end if;
  if tg_op in ('DELETE', 'UPDATE') then
    perform private.gerar_agenda(60, null);  -- recria aulas da data liberada
  end if;
  return null;
end $$;

create trigger holidays_sincroniza
  after insert or update or delete on public.holidays
  for each row execute function private.sincronizar_feriado();

-- ---------------------------------------------------------------------
-- cancelar_aula
-- Aluno: só até 3h antes. Regular no prazo gera crédito (máx. 2/mês da aula).
-- Reposição no prazo: libera a vaga, crédito continua 'utilizado'.
-- Equipe (Admin ou professor da aula) com menos de 3h: 'cancelado_fora_prazo'.
-- ---------------------------------------------------------------------
create function public.cancelar_aula(p_booking_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_booking public.bookings;
  v_session public.class_sessions;
  v_equipe  boolean;
  v_mes     text;
  v_qtd     int;
  v_credito uuid;
begin
  if v_uid is null then
    raise exception 'Não autenticado' using errcode = '28000';
  end if;

  select * into v_booking from public.bookings where id = p_booking_id for update;
  if not found then
    raise exception 'Reserva não encontrada' using errcode = 'P0002';
  end if;
  select * into v_session from public.class_sessions where id = v_booking.session_id;

  v_equipe := public.is_admin() or (public.is_teacher() and v_session.teacher_id = v_uid);
  if v_booking.student_id <> v_uid and not v_equipe then
    raise exception 'Sem permissão para cancelar esta reserva' using errcode = '42501';
  end if;
  if v_booking.status <> 'confirmado' then
    raise exception 'Só é possível cancelar reservas confirmadas (status atual: %)', v_booking.status
      using errcode = 'P0001';
  end if;
  if now() >= v_session.starts_at then
    raise exception 'A aula já começou; use a chamada' using errcode = 'P0001';
  end if;

  -- Fora do prazo (menos de 3h)
  if now() > v_session.starts_at - interval '3 hours' then
    if not v_equipe then
      raise exception 'Cancelamento permitido somente até 3 horas antes da aula'
        using errcode = 'P0001', hint = 'Fale com a recepção.';
    end if;
    update public.bookings
       set status = 'cancelado_fora_prazo', cancelled_at = now(), cancelled_by = v_uid
     where id = v_booking.id;
    return jsonb_build_object('booking_id', v_booking.id, 'status', 'cancelado_fora_prazo',
                              'credito_gerado', false, 'credit_id', null);
  end if;

  -- No prazo
  update public.bookings
     set status = 'cancelado_no_prazo', cancelled_at = now(), cancelled_by = v_uid
   where id = v_booking.id;

  if v_booking.type = 'regular' then
    v_mes := to_char(v_session.session_date, 'YYYY-MM');
    -- Serializa a contagem do aluno naquele mês (evita 3º crédito em cancelamentos simultâneos)
    perform pg_advisory_xact_lock(hashtextextended('credito:' || v_booking.student_id::text || ':' || v_mes, 0));
    select count(*) into v_qtd
      from public.makeup_credits
     where student_id = v_booking.student_id and reference_month = v_mes;

    if v_qtd < 2 then
      insert into public.makeup_credits (student_id, reference_month, status, expires_on, origin_booking_id)
      values (v_booking.student_id, v_mes, 'disponivel',
              (date_trunc('month', v_session.session_date) + interval '1 month - 1 day')::date,
              v_booking.id)
      returning id into v_credito;
    end if;
  end if;

  return jsonb_build_object('booking_id', v_booking.id, 'status', 'cancelado_no_prazo',
                            'credito_gerado', v_credito is not null, 'credit_id', v_credito);
end $$;

-- ---------------------------------------------------------------------
-- agendar_reposicao: consome 1 crédito do mês e ocupa vaga livre.
-- FOR UPDATE na class_session serializa reservas concorrentes da mesma aula.
-- ---------------------------------------------------------------------
create function public.agendar_reposicao(p_session_id uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_session  public.class_sessions;
  v_ocupadas int;
  v_credito  uuid;
  v_booking  uuid;
begin
  if v_uid is null or not public.is_student() then
    raise exception 'Somente alunos agendam reposição' using errcode = '42501';
  end if;

  select * into v_session from public.class_sessions where id = p_session_id for update;
  if not found then
    raise exception 'Aula não encontrada' using errcode = 'P0002';
  end if;
  if v_session.starts_at <= now() then
    raise exception 'Só é possível reservar aulas futuras' using errcode = 'P0001';
  end if;
  if date_trunc('month', v_session.session_date) <> date_trunc('month', public.hoje_local()) then
    raise exception 'Reposição só em aulas do mês corrente' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.holidays where date = v_session.session_date) then
    raise exception 'Não há expediente nesta data' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.bookings
              where session_id = v_session.id and student_id = v_uid
                and status in ('confirmado', 'presente', 'falta_injustificada')) then
    raise exception 'Você já tem reserva nesta aula' using errcode = 'P0001';
  end if;

  select count(*) into v_ocupadas
    from public.bookings
   where session_id = v_session.id and status in ('confirmado', 'presente');
  if v_ocupadas >= v_session.max_capacity then
    raise exception 'Aula lotada' using errcode = 'P0001';
  end if;

  select id into v_credito
    from public.makeup_credits
   where student_id = v_uid
     and status = 'disponivel'
     and reference_month = to_char(v_session.session_date, 'YYYY-MM')
     and expires_on >= v_session.session_date
   order by created_at
   limit 1
   for update skip locked;
  if v_credito is null then
    raise exception 'Você não tem crédito de reposição disponível neste mês' using errcode = 'P0001';
  end if;

  update public.makeup_credits set status = 'utilizado', used_at = now() where id = v_credito;

  insert into public.bookings (session_id, student_id, type, status, makeup_credit_id, created_by)
  values (v_session.id, v_uid, 'reposicao', 'confirmado', v_credito, v_uid)
  returning id into v_booking;

  return v_booking;
end $$;

-- ---------------------------------------------------------------------
-- Chamada (lista de presença)
-- ---------------------------------------------------------------------
create function public.marcar_presenca(p_booking_id uuid, p_status public.booking_status)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_booking public.bookings;
  v_session public.class_sessions;
begin
  if p_status not in ('presente', 'falta_injustificada') then
    raise exception 'Status de chamada inválido: %', p_status using errcode = '22023';
  end if;

  select * into v_booking from public.bookings where id = p_booking_id for update;
  if not found then
    raise exception 'Reserva não encontrada' using errcode = 'P0002';
  end if;
  select * into v_session from public.class_sessions where id = v_booking.session_id;

  if not (public.is_admin() or (public.is_teacher() and v_session.teacher_id = v_uid)) then
    raise exception 'Só o professor responsável ou o Admin faz a chamada' using errcode = '42501';
  end if;
  if v_session.session_date > public.hoje_local() then
    raise exception 'A chamada só pode ser feita no dia da aula ou depois' using errcode = 'P0001';
  end if;
  if v_booking.status not in ('confirmado', 'presente', 'falta_injustificada') then
    raise exception 'Reserva cancelada não entra na chamada' using errcode = 'P0001';
  end if;

  update public.bookings
     set status = p_status, attendance_marked_at = now(), attendance_marked_by = v_uid
   where id = v_booking.id;
end $$;

-- Chamada da aula inteira de uma vez: {"<booking_id>": "presente" | "falta_injustificada", ...}
create function public.registrar_chamada(p_session_id uuid, p_chamada jsonb)
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  r     record;
  v_qtd int := 0;
begin
  for r in select key::uuid as booking_id, value as status from jsonb_each_text(p_chamada) loop
    if not exists (select 1 from public.bookings where id = r.booking_id and session_id = p_session_id) then
      raise exception 'Reserva % não pertence à aula %', r.booking_id, p_session_id using errcode = '22023';
    end if;
    perform public.marcar_presenca(r.booking_id, r.status::public.booking_status);
    v_qtd := v_qtd + 1;
  end loop;
  return v_qtd;
end $$;

-- ---------------------------------------------------------------------
-- Expiração de créditos (roda todo dia; na virada do mês expira os do mês anterior)
-- ---------------------------------------------------------------------
create function public.expirar_creditos()
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  v_qtd int;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Somente o Admin' using errcode = '42501';
  end if;
  update public.makeup_credits
     set status = 'expirado', expired_at = now()
   where status = 'disponivel'
     and expires_on < public.hoje_local();
  get diagnostics v_qtd = row_count;
  return v_qtd;
end $$;

-- ---------------------------------------------------------------------
-- Leitura para o aluno
-- ---------------------------------------------------------------------
-- Vitrine: aulas futuras do mês corrente com vaga livre
create function public.vitrine_reposicao()
returns table (session_id uuid, class_name text, teacher_name text, session_date date,
               start_time time, starts_at timestamptz, vagas_livres int)
language sql stable security definer set search_path = ''
as $$
  select s.id, c.name, t.full_name, s.session_date, s.start_time, s.starts_at,
         (s.max_capacity - coalesce(o.ocupadas, 0))::int
    from public.class_sessions s
    join public.classes c on c.id = s.class_id
    join public.users   t on t.id = s.teacher_id
    left join lateral (
      select count(*) as ocupadas from public.bookings b
       where b.session_id = s.id and b.status in ('confirmado', 'presente')) o on true
   where auth.uid() is not null
     and s.starts_at > now()
     and date_trunc('month', s.session_date) = date_trunc('month', public.hoje_local())
     and s.max_capacity - coalesce(o.ocupadas, 0) > 0
     and not exists (select 1 from public.bookings b
                      where b.session_id = s.id and b.student_id = auth.uid()
                        and b.status in ('confirmado', 'presente', 'falta_injustificada'))
   order by s.starts_at
$$;

-- Saldo do mês corrente
create function public.meu_saldo_creditos()
returns table (reference_month text, disponiveis int, utilizados int, expirados int,
               gerados_no_mes int, limite_mensal int)
language sql stable security definer set search_path = ''
as $$
  select to_char(public.hoje_local(), 'YYYY-MM'),
         count(*) filter (where mc.status = 'disponivel')::int,
         count(*) filter (where mc.status = 'utilizado')::int,
         count(*) filter (where mc.status = 'expirado')::int,
         count(*)::int,
         2
    from public.makeup_credits mc
   where mc.student_id = auth.uid()
     and mc.reference_month = to_char(public.hoje_local(), 'YYYY-MM')
$$;

-- ---------------------------------------------------------------------
-- Permissões de execução
-- ---------------------------------------------------------------------
revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.turmas_do_professor(), private.turmas_do_aluno(),
                          private.aulas_do_professor(), private.aulas_do_aluno() to authenticated;

revoke execute on all functions in schema public from public, anon;
grant execute on function
  public.is_admin(), public.is_teacher(), public.is_student(),
  public.hoje_local(), public.fuso_clinica(),
  public.gerar_agenda_futura(int),
  public.cancelar_aula(uuid),
  public.agendar_reposicao(uuid),
  public.marcar_presenca(uuid, public.booking_status),
  public.registrar_chamada(uuid, jsonb),
  public.expirar_creditos(),
  public.vitrine_reposicao(),
  public.meu_saldo_creditos()
to authenticated;
