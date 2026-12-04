-- Testes das regras (PostgreSQL puro + 00_shim_supabase_local.sql + migrations).
-- Rode: psql -v ON_ERROR_STOP=1 -f tests/01_regras_negocio.sql   (qualquer falha aborta)
\set QUIET on
\o /dev/null
set client_min_messages = warning;

-- ---------- utilitários de teste ----------
create table public.t_ids (nome text primary key, id uuid);
grant select on public.t_ids to authenticated;
create function public.t_id(p text) returns uuid language sql stable as $$ select id from public.t_ids where nome = p $$;
grant execute on function public.t_id(text) to authenticated;
create function public.t_login(p text) returns void language sql as
$$ select set_config('request.jwt.claim.sub', coalesce(public.t_id(p)::text, ''), false) $$;
grant execute on function public.t_login(text) to authenticated;
-- espera erro contendo p_msg
create function public.t_erro(p_sql text, p_msg text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FALHOU: esperava erro "%" em: %', p_msg, p_sql;
exception when others then
  if sqlerrm like 'FALHOU:%' or position(p_msg in sqlerrm) = 0 then
    raise exception 'FALHOU: esperava "%", veio "%" em: %', p_msg, sqlerrm, p_sql;
  end if;
end $$;
grant execute on function public.t_erro(text, text) to authenticated;

-- ---------- pessoas ----------
insert into auth.users (email, raw_user_meta_data) values
  ('ana@x', '{"full_name":"Ana (admin+prof)"}'), ('bia@x', '{"full_name":"Bia (prof)"}'),
  ('s1@x', '{"full_name":"Aluno 1"}'), ('s2@x', '{"full_name":"Aluno 2"}'),
  ('s3@x', '{"full_name":"Aluno 3"}'), ('s4@x', '{"full_name":"Aluno 4"}');
insert into t_ids select split_part(email,'@',1), id from auth.users;
update users set is_admin = true, is_teacher = true, is_student = false where id = t_id('ana');
update users set is_teacher = true, is_student = false where id = t_id('bia');

do $$ begin
  assert (select count(*) from users where is_student) = 4, 'perfil criado no cadastro';
end $$;

-- ---------- turmas (sexta 10h, cap 2, Ana) e (sábado 9h cap 1, Bia) e (sábado 11h cap 3, Bia) ----------
insert into classes (name, teacher_id, day_of_week, start_time, max_capacity) values
  ('Sexta 10h', t_id('ana'), 5, '10:00', 2),
  ('Sábado 9h', t_id('bia'), 6, '09:00', 1),
  ('Sábado 11h', t_id('bia'), 6, '11:00', 3);
insert into t_ids select name, id from classes;

do $$
declare v_esperado int;
begin
  select count(*) into v_esperado
    from generate_series(hoje_local(), hoje_local() + 60, '1 day') d
   where extract(dow from d) = 5 and d::date not in (select date from holidays)
     and (d::date + time '10:00') at time zone 'America/Sao_Paulo' > now();
  assert (select count(*) from class_sessions where class_id = t_id('Sexta 10h')) = v_esperado,
         'turma nova gera 60 dias de aulas';
  assert not exists (select 1 from class_sessions s join holidays h on h.date = s.session_date),
         'nenhuma aula em feriado';
  assert not exists (select 1 from class_sessions where session_date = '2026-12-25'), 'Natal pulado';
  -- idempotência
  perform gerar_agenda_futura(60);
  assert (select count(*) from class_sessions where class_id = t_id('Sexta 10h')) = v_esperado, 'gerador idempotente';
end $$;

-- ---------- matrículas e reservas regulares ----------
insert into enrollments (class_id, student_id) values
  (t_id('Sexta 10h'), t_id('s1')), (t_id('Sexta 10h'), t_id('s2')), (t_id('Sábado 9h'), t_id('s4'));
select t_erro($$insert into enrollments (class_id, student_id) values (t_id('Sexta 10h'), t_id('s3'))$$, 'sem vaga');
select t_erro($$insert into enrollments (class_id, student_id) values (t_id('Sexta 10h'), t_id('bia'))$$, 'aluno ativo');

do $$ begin
  assert (select count(*) from bookings b join class_sessions s on s.id = b.session_id
           where s.class_id = t_id('Sexta 10h') and b.type = 'regular' and b.status = 'confirmado')
       = 2 * (select count(*) from class_sessions where class_id = t_id('Sexta 10h')), 'regulares criadas';
end $$;

-- ---------- RLS ----------
select t_login('s1'); set role authenticated;
do $$ begin
  assert (select count(*) from bookings where student_id <> t_id('s1')) = 0, 'aluno só vê as próprias reservas';
  assert (select count(*) from bookings) > 0, 'aluno vê as suas';
  assert (select count(*) from users) = 1, 'aluno só vê o próprio perfil';
  assert (select count(*) from class_sessions where class_id = t_id('Sábado 11h')) = 0, 'aluno não lista aulas alheias';
  assert (select count(*) from vitrine_reposicao()) > 0, 'mas vê a vitrine';
end $$;
select t_erro($$insert into bookings (session_id, student_id, type) select id, t_id('s1'), 'regular' from class_sessions limit 1$$, 'row-level security');
select t_erro($$update users set is_admin = true where id = t_id('s1')$$, 'Somente o Admin');
select t_erro($$select gerar_agenda_futura(60)$$, 'Somente o Admin');
reset role;

select t_login('bia'); set role authenticated;
do $$ begin
  assert (select count(*) from class_sessions where teacher_id <> t_id('bia')) = 0, 'professor só vê as próprias aulas';
  assert (select count(*) from classes) = 2, 'professor só vê as próprias turmas';
  assert (select count(*) from users where is_student) = 4, 'professor lê lista global de alunos';
  assert (select count(*) from bookings b join class_sessions s on s.id=b.session_id where s.teacher_id <> t_id('bia')) = 0, 'professor só vê reservas das próprias aulas';
end $$;
do $$
declare n int;
begin
  -- vincula aluno à própria turma
  insert into enrollments (class_id, student_id) values (t_id('Sábado 11h'), t_id('s3'));
  delete from enrollments where class_id = t_id('Sábado 11h') and student_id = t_id('s3');
  -- não mexe em matrícula de turma alheia (RLS esconde as linhas)
  update enrollments set end_date = hoje_local() where class_id = t_id('Sexta 10h');
  get diagnostics n = row_count;
  assert n = 0, 'professor não altera matrícula de turma alheia';
end $$;
reset role;

-- ---------- cancelamento no prazo: 2 créditos no mês, o 3º não gera ----------
-- usa 3 aulas de sexta do mesmo mês da 1ª aula futura
create temp table t_alvo as
  select b.id as booking_id, s.session_date
    from bookings b join class_sessions s on s.id = b.session_id
   where b.student_id = t_id('s1') and s.class_id = t_id('Sexta 10h')
     and date_trunc('month', s.session_date) = date_trunc('month', hoje_local())
     and s.starts_at > now() + interval '3 hours'
   order by s.starts_at limit 3;
grant select on t_alvo to authenticated;

select t_login('s1'); set role authenticated;
do $$
declare r record; v jsonb; n int := 0;
begin
  if (select count(*) from t_alvo) < 3 then raise notice 'pulando: menos de 3 aulas restantes no mês'; return; end if;
  for r in select * from t_alvo order by session_date loop
    n := n + 1;
    v := cancelar_aula(r.booking_id);
    assert v->>'status' = 'cancelado_no_prazo', 'status no prazo';
    assert (v->>'credito_gerado')::boolean = (n <= 2), format('crédito %s: %s', n, v);
  end loop;
  assert (select disponiveis from meu_saldo_creditos()) = 2, 'saldo 2';
end $$;
select t_erro($$select cancelar_aula((select booking_id from t_alvo limit 1))$$, 'confirmadas');
reset role;

-- outro aluno não cancela reserva alheia
select t_login('s2'); set role authenticated;
select t_erro($$select cancelar_aula((select b.id from bookings b where b.student_id = t_id('s1') and b.status = 'confirmado' limit 1))$$,
              'Reserva não encontrada');
reset role;
select t_login('s2');
select t_erro($$select cancelar_aula((select b.id from bookings b where b.student_id = t_id('s1') and b.status = 'confirmado' limit 1))$$,
              'Sem permissão');  -- mesmo achando o id, a função barra

-- ---------- reposição ----------
create temp table t_sab as
  select s.id, s.class_id from class_sessions s
   where s.class_id in (t_id('Sábado 9h'), t_id('Sábado 11h')) and s.starts_at > now()
     and date_trunc('month', s.session_date) = date_trunc('month', hoje_local())
   order by s.starts_at;
grant select on t_sab to authenticated;

select t_login('s3'); set role authenticated;
select t_erro($$select agendar_reposicao((select id from t_sab where class_id = t_id('Sábado 11h') limit 1))$$, 'não tem crédito');
reset role;

select t_login('s1'); set role authenticated;
do $$
declare v_b uuid; v jsonb;
begin
  if not exists (select 1 from makeup_credits where status = 'disponivel') then raise notice 'pulando reposição'; return; end if;
  -- lotada (cap 1 com s4 matriculado)
  begin
    perform agendar_reposicao((select id from t_sab where class_id = t_id('Sábado 9h') limit 1));
    raise exception 'FALHOU: deveria estar lotada';
  exception when others then
    assert sqlerrm = 'Aula lotada', sqlerrm;
  end;
  v_b := agendar_reposicao((select id from t_sab where class_id = t_id('Sábado 11h') limit 1));
  assert (select type from bookings where id = v_b) = 'reposicao';
  assert (select disponiveis from meu_saldo_creditos()) = 1, 'consumiu 1 crédito';
  -- cancelar reposição no prazo: vaga liberada, crédito NÃO volta
  v := cancelar_aula(v_b);
  assert v->>'status' = 'cancelado_no_prazo' and not (v->>'credito_gerado')::boolean, v::text;
  assert (select status from makeup_credits where id = (select makeup_credit_id from bookings where id = v_b)) = 'utilizado', 'crédito permanece utilizado';
  assert (select disponiveis from meu_saldo_creditos()) = 1 and (select gerados_no_mes from meu_saldo_creditos()) = 2;
end $$;
select t_erro($$select agendar_reposicao((select id from class_sessions where session_date >= date_trunc('month', hoje_local()) + interval '1 month' limit 1))$$, 'mês corrente');
reset role;

-- ---------- regra das 3 horas ----------
with s as (
  insert into class_sessions (class_id, teacher_id, session_date, start_time, starts_at, ends_at, max_capacity)
  values (t_id('Sábado 11h'), t_id('bia'), hoje_local() + 100, '00:00', now() + interval '2 hours', now() + interval '3 hours', 3)
  returning id)
insert into t_ids select 'sess_2h', id from s;
with b as (insert into bookings (session_id, student_id, type) values (t_id('sess_2h'), t_id('s2'), 'regular') returning id)
insert into t_ids select 'bk_2h', id from b;

select t_login('s2'); set role authenticated;
select t_erro($$select cancelar_aula(t_id('bk_2h'))$$, 'até 3 horas antes');
reset role;
select t_login('bia'); set role authenticated;   -- professora da aula
do $$ begin
  assert (select cancelar_aula(t_id('bk_2h')) ->> 'status') = 'cancelado_fora_prazo';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from makeup_credits where origin_booking_id = t_id('bk_2h')), 'fora do prazo não gera crédito';
end $$;

-- ---------- chamada ----------
with s as (
  insert into class_sessions (class_id, teacher_id, session_date, start_time, starts_at, ends_at, max_capacity)
  values (t_id('Sexta 10h'), t_id('ana'), hoje_local() - 1, '10:00',
          (hoje_local() - 1 + time '10:00') at time zone 'America/Sao_Paulo',
          (hoje_local() - 1 + time '10:50') at time zone 'America/Sao_Paulo', 2)
  returning id)
insert into t_ids select 'sess_ontem', id from s;
insert into bookings (session_id, student_id, type, enrollment_id)
select t_id('sess_ontem'), e.student_id, 'regular', e.id from enrollments e where e.class_id = t_id('Sexta 10h');

select t_login('bia'); set role authenticated;
select t_erro($$select marcar_presenca((select id from bookings where session_id = t_id('sess_ontem') limit 1), 'presente')$$, 'Reserva não encontrada');
reset role;  -- como postgres o id é visível, mas a função ainda barra a Bia
select t_erro(format('select marcar_presenca(%L, %L)', (select id from bookings where session_id = t_id('sess_ontem') limit 1), 'presente'),
              'Só o professor responsável');
select t_login('ana'); set role authenticated;
do $$ begin
  assert registrar_chamada(t_id('sess_ontem'), (
    select jsonb_object_agg(id, case when student_id = t_id('s1') then 'presente' else 'falta_injustificada' end)
      from bookings where session_id = t_id('sess_ontem'))) = 2;
  assert (select count(*) from bookings where session_id = t_id('sess_ontem') and status = 'presente') = 1;
  assert (select count(*) from bookings where session_id = t_id('sess_ontem') and status = 'falta_injustificada') = 1;
  assert not exists (select 1 from makeup_credits mc join bookings b on b.id = mc.origin_booking_id where b.session_id = t_id('sess_ontem')),
         'falta não gera crédito';
end $$;
select t_erro($$select marcar_presenca((select b.id from bookings b join class_sessions s on s.id = b.session_id
                 where s.starts_at > now() + interval '1 day' and b.status = 'confirmado' and s.teacher_id = t_id('ana') limit 1), 'presente')$$,
              'no dia da aula');
select t_erro($$select marcar_presenca((select id from bookings where session_id = t_id('sess_ontem') limit 1), 'cancelado_no_prazo')$$, 'inválido');
reset role;

-- ---------- expiração ----------
insert into makeup_credits (student_id, reference_month, expires_on)
values (t_id('s3'), to_char(hoje_local() - interval '1 month', 'YYYY-MM'),
        (date_trunc('month', hoje_local()) - interval '1 day')::date);
do $$ begin
  assert expirar_creditos() = 1, 'expira crédito do mês anterior';
  assert (select status from makeup_credits where student_id = t_id('s3')) = 'expirado';
  assert (select count(*) from makeup_credits where status = 'disponivel') = 1, 'crédito do mês corrente continua';
end $$;

-- ---------- matrícula alterada: só o futuro muda ----------
do $$
declare v_fut int; v_passado int;
begin
  update enrollments set end_date = hoje_local() where class_id = t_id('Sexta 10h') and student_id = t_id('s2');
  select count(*) into v_fut from bookings b join class_sessions s on s.id = b.session_id
   where b.student_id = t_id('s2') and s.class_id = t_id('Sexta 10h') and s.starts_at > now() and s.session_date > hoje_local();
  select count(*) into v_passado from bookings where session_id = t_id('sess_ontem') and student_id = t_id('s2');
  assert v_fut = 0, 'reservas futuras removidas ao encerrar matrícula';
  assert v_passado = 1, 'histórico preservado';

  -- nova matrícula (s3) entra nas aulas futuras
  insert into enrollments (class_id, student_id, start_date) values (t_id('Sexta 10h'), t_id('s3'), hoje_local() + 1);
  assert (select count(*) from bookings b join class_sessions s on s.id = b.session_id
           where b.student_id = t_id('s3') and s.class_id = t_id('Sexta 10h') and b.type = 'regular')
       = (select count(*) from class_sessions where class_id = t_id('Sexta 10h') and starts_at > now() and session_date >= hoje_local() + 1),
         'reservas regulares criadas para a nova matrícula';
end $$;

-- ---------- feriado novo devolve crédito de reposição ----------
select t_login('s1'); set role authenticated;
do $$
declare v_b uuid; v_cred uuid; v_data date;
begin
  if (select disponiveis from meu_saldo_creditos()) = 0 then raise notice 'pulando feriado'; return; end if;
  v_b := agendar_reposicao((select id from t_sab where class_id = t_id('Sábado 11h') offset 1 limit 1));
  select makeup_credit_id into v_cred from bookings where id = v_b;
  perform set_config('t.cred', v_cred::text, false);
  perform set_config('t.data', (select s.session_date from bookings b join class_sessions s on s.id = b.session_id where b.id = v_b)::text, false);
end $$;
reset role;
do $$ begin
  if current_setting('t.data', true) is null or current_setting('t.data', true) = '' then return; end if;
  insert into holidays (date, description, type) values (current_setting('t.data')::date, 'Aniversário da cidade', 'local');
  assert not exists (select 1 from class_sessions where session_date = current_setting('t.data')::date), 'aulas do feriado removidas';
  assert (select status from makeup_credits where id = current_setting('t.cred')::uuid) = 'disponivel', 'crédito devolvido';
  delete from holidays where date = current_setting('t.data')::date;
  assert exists (select 1 from class_sessions where session_date = current_setting('t.data')::date), 'aulas recriadas ao remover feriado';
end $$;

-- ---------- troca de professor e de capacidade ----------
do $$ begin
  update classes set teacher_id = t_id('bia') where id = t_id('Sexta 10h');
  assert not exists (select 1 from class_sessions where class_id = t_id('Sexta 10h') and starts_at > now() and teacher_id <> t_id('bia'));
  assert (select teacher_id from class_sessions where id = t_id('sess_ontem')) = t_id('ana'), 'aula passada mantém professor';
  update classes set teacher_id = t_id('ana') where id = t_id('Sexta 10h');
end $$;

\echo 'TODOS OS TESTES PASSARAM'
