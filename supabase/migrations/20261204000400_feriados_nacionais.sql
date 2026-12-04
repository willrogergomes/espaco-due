-- =====================================================================
-- 04. Feriados nacionais do Brasil
-- Fixos (Lei 662/1949, Lei 6.802/1980, Lei 14.759/2023) + Sexta-feira Santa
-- (data móvel, calculada pela Páscoa). Carnaval e Corpus Christi são pontos
-- facultativos federais, não feriados: entram só com p_pontos_facultativos.
-- Feriados estaduais/municipais: cadastre com type = 'local'.
-- =====================================================================

create function public.pascoa(p_ano int) returns date
language plpgsql immutable
as $$
declare
  a int := p_ano % 19;  b int := p_ano / 100;  c int := p_ano % 100;
  d int := b / 4;       e int := b % 4;        f int := (b + 8) / 25;
  g int := (b - f + 1) / 3;
  h int := (19 * a + b - d - g + 15) % 30;
  i int := c / 4;       k int := c % 4;
  l int := (32 + 2 * e + 2 * i - h - k) % 7;
  m int := (a + 11 * h + 22 * l) / 451;
begin
  return make_date(p_ano, (h + l - 7 * m + 114) / 31, ((h + l - 7 * m + 114) % 31) + 1);
end $$;

create function public.gerar_feriados_nacionais(p_ano int, p_pontos_facultativos boolean default false)
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  v_pascoa date := public.pascoa(p_ano);
  v_qtd    int;
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Somente o Admin' using errcode = '42501';
  end if;

  insert into public.holidays (date, description, type)
  select f.data, f.descricao, 'nacional'::public.holiday_type
    from (values
      (make_date(p_ano,  1,  1), 'Confraternização Universal'),
      (v_pascoa - 2,             'Sexta-feira Santa'),
      (make_date(p_ano,  4, 21), 'Tiradentes'),
      (make_date(p_ano,  5,  1), 'Dia do Trabalho'),
      (make_date(p_ano,  9,  7), 'Independência do Brasil'),
      (make_date(p_ano, 10, 12), 'Nossa Senhora Aparecida'),
      (make_date(p_ano, 11,  2), 'Finados'),
      (make_date(p_ano, 11, 15), 'Proclamação da República'),
      (make_date(p_ano, 11, 20), 'Dia Nacional de Zumbi e da Consciência Negra'),
      (make_date(p_ano, 12, 25), 'Natal')
    ) as f(data, descricao)
  union all
  select f.data, f.descricao, 'nacional'::public.holiday_type
    from (values
      (v_pascoa - 48, 'Carnaval (ponto facultativo)'),
      (v_pascoa - 47, 'Carnaval (ponto facultativo)'),
      (v_pascoa + 60, 'Corpus Christi (ponto facultativo)')
    ) as f(data, descricao)
   where p_pontos_facultativos
  on conflict (date) do nothing;

  get diagnostics v_qtd = row_count;
  return v_qtd;
end $$;

revoke execute on function public.pascoa(int), public.gerar_feriados_nacionais(int, boolean) from public, anon;
grant  execute on function public.pascoa(int), public.gerar_feriados_nacionais(int, boolean) to authenticated;

-- Seed: 2026 a 2030
select public.gerar_feriados_nacionais(ano) from generate_series(2026, 2030) as ano;
