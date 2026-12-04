#!/usr/bin/env bash
# Duas reservas de reposição simultâneas na última vaga: só uma pode entrar.
# Uso: PSQL="psql -h localhost -U postgres -d teste" bash tests/02_concorrencia.sh  (após 01_regras_negocio.sql)
set -euo pipefail
PSQL=${PSQL:-psql}
$PSQL -qAt -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
insert into classes (name, teacher_id, day_of_week, start_time, max_capacity, active)
values ('Concorrência', t_id('bia'), 0, '07:00', 1, false);
insert into t_ids select 'Concorrência', id from classes where name = 'Concorrência';
with s as (
  insert into class_sessions (class_id, teacher_id, session_date, start_time, starts_at, ends_at, max_capacity)
  values (t_id('Concorrência'), t_id('bia'), hoje_local(), '23:59', now() + interval '1 hour', now() + interval '2 hours', 1)
  returning id)
insert into t_ids select 'sess_conc', id from s;
insert into makeup_credits (student_id, reference_month, expires_on)
select t_id(n), to_char(hoje_local(), 'YYYY-MM'), (date_trunc('month', hoje_local()) + interval '1 month - 1 day')::date
  from unnest(array['s3','s4']) n;
SQL

# A: reserva e segura a transação por 2s
$PSQL -qAt -v ON_ERROR_STOP=1 >/tmp/conc_a.log 2>&1 <<'SQL' &
begin;
select t_login('s3'); set local role authenticated;
select agendar_reposicao(t_id('sess_conc'));
select pg_sleep(2);
commit;
SQL
sleep 0.5
# B: tenta a mesma vaga enquanto A não terminou (fica esperando o lock e depois vê lotada)
set +e
$PSQL -qAt -v ON_ERROR_STOP=1 >/tmp/conc_b.log 2>&1 <<'SQL'
select t_login('s4'); set role authenticated;
select agendar_reposicao(t_id('sess_conc'));
SQL
set -e
wait

grep -q 'Aula lotada' /tmp/conc_b.log || { echo "FALHOU: B deveria ver 'Aula lotada'"; cat /tmp/conc_a.log /tmp/conc_b.log; exit 1; }
n=$($PSQL -qAt -c "select count(*) from bookings where session_id = t_id('sess_conc') and status = 'confirmado'")
c=$($PSQL -qAt -c "select status from makeup_credits where student_id = t_id('s4') and reference_month = to_char(hoje_local(),'YYYY-MM')")
[ "$n" = 1 ] && [ "$c" = disponivel ] || { echo "FALHOU: reservas=$n crédito s4=$c"; exit 1; }
echo 'CONCORRÊNCIA OK: 1 reserva, o segundo aluno recebeu "Aula lotada" e manteve o crédito'
