-- =====================================================================
-- 05. Rotinas automáticas (pg_cron). Horários em UTC (Brasília = UTC-3).
-- No Supabase: Database > Extensions > pg_cron (já habilitado por aqui).
-- =====================================================================
do $do$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'pg_cron indisponível: agende gerar_agenda_futura/expirar_creditos por fora';
    return;
  end if;

  create extension if not exists pg_cron with schema pg_catalog;

  -- 00:05 BRT: expira créditos vencidos (na virada do mês, os do mês anterior)
  perform cron.schedule('expirar-creditos',   '5 3 * * *',  'select public.expirar_creditos()');
  -- 00:15 BRT: mantém a janela de 60 dias de aulas e reservas regulares
  perform cron.schedule('gerar-agenda-futura', '15 3 * * *', 'select public.gerar_agenda_futura(60)');
  -- 1º de dezembro: cadastra os feriados nacionais do ano seguinte
  perform cron.schedule('feriados-proximo-ano', '0 4 1 12 *',
    $$select public.gerar_feriados_nacionais(extract(year from now())::int + 1)$$);
end
$do$;
