-- =====================================================================
-- 02. RBAC (flags em users) e RLS
-- Regra geral: leitura via RLS; escrita em bookings e makeup_credits só
-- pelas funções de negócio (security definer) ou pelo Admin.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Funções de papel (security definer para não recursar na RLS de users)
-- ---------------------------------------------------------------------
create function public.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select u.is_admin and u.active from public.users u where u.id = auth.uid()), false) $$;

create function public.is_teacher() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select u.is_teacher and u.active from public.users u where u.id = auth.uid()), false) $$;

create function public.is_student() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select u.is_student and u.active from public.users u where u.id = auth.uid()), false) $$;

-- ---------------------------------------------------------------------
-- Perfil criado automaticamente no cadastro (Supabase Auth)
-- ---------------------------------------------------------------------
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.users (id, email, full_name, phone, is_student)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data ->> 'full_name', ''),
          new.raw_user_meta_data ->> 'phone',
          true)
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Só Admin altera papéis/ativo. (auth.uid() nulo = SQL do painel/cron.)
create function public.users_protege_papeis() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.is_admin() and (
       new.is_admin   is distinct from old.is_admin
    or new.is_teacher is distinct from old.is_teacher
    or new.is_student is distinct from old.is_student
    or new.active     is distinct from old.active
    or new.id         is distinct from old.id) then
    raise exception 'Somente o Admin altera papéis ou o status de um usuário' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger users_protege_papeis before update on public.users
  for each row execute function public.users_protege_papeis();

-- ---------------------------------------------------------------------
-- Integridade de papéis em turmas e matrículas
-- ---------------------------------------------------------------------
create function public.classes_valida_professor() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.users where id = new.teacher_id and is_teacher and active) then
    raise exception 'teacher_id precisa ser um usuário professor ativo' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger classes_valida_professor before insert or update of teacher_id on public.classes
  for each row execute function public.classes_valida_professor();

create function public.enrollments_valida() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_cap  smallint;
  v_qtd  int;
begin
  if not exists (select 1 from public.users where id = new.student_id and is_student and active) then
    raise exception 'student_id precisa ser um aluno ativo' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and (new.class_id <> old.class_id or new.student_id <> old.student_id) then
    raise exception 'Não altere turma/aluno de uma matrícula: encerre e crie outra' using errcode = '23514';
  end if;

  -- Lotação da matrícula fixa (trava a turma para serializar matrículas simultâneas)
  select max_capacity into v_cap from public.classes where id = new.class_id for update;
  select count(*) into v_qtd
    from public.enrollments e
   where e.class_id = new.class_id
     and e.id <> new.id
     and (e.end_date is null or e.end_date >= greatest(new.start_date, public.hoje_local()))
     and (new.end_date is null or e.start_date <= new.end_date);
  if (new.end_date is null or new.end_date >= public.hoje_local()) and v_qtd >= v_cap then
    raise exception 'Turma sem vaga para matrícula fixa (% de %)', v_qtd, v_cap using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' and new.created_by is null then
    new.created_by := auth.uid();
  end if;
  return new;
end $$;

create trigger enrollments_valida before insert or update on public.enrollments
  for each row execute function public.enrollments_valida();

-- ---------------------------------------------------------------------
-- RLS
-- Políticas que cruzam tabelas usam funções security definer do schema
-- "private" (fora da API) para evitar recursão entre políticas.
-- ---------------------------------------------------------------------
create schema if not exists private;
grant usage on schema private to authenticated;

create function private.turmas_do_professor() returns setof uuid
language sql stable security definer set search_path = ''
as $$ select c.id from public.classes c where c.teacher_id = auth.uid() $$;

create function private.turmas_do_aluno() returns setof uuid
language sql stable security definer set search_path = ''
as $$ select e.class_id from public.enrollments e where e.student_id = auth.uid() $$;

create function private.aulas_do_professor() returns setof uuid
language sql stable security definer set search_path = ''
as $$ select s.id from public.class_sessions s where s.teacher_id = auth.uid() $$;

create function private.aulas_do_aluno() returns setof uuid
language sql stable security definer set search_path = ''
as $$ select b.session_id from public.bookings b where b.student_id = auth.uid() $$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;

alter table public.users          enable row level security;
alter table public.classes        enable row level security;
alter table public.enrollments    enable row level security;
alter table public.holidays       enable row level security;
alter table public.class_sessions enable row level security;
alter table public.bookings       enable row level security;
alter table public.makeup_credits enable row level security;

-- users ---------------------------------------------------------------
create policy users_select on public.users for select to authenticated
  using (
    id = (select auth.uid())
    or (select public.is_admin())
    or ((select public.is_teacher()) and (is_student or is_teacher))  -- lista global de alunos
  );
create policy users_update_self on public.users for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy users_admin_all on public.users for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- classes -------------------------------------------------------------
create policy classes_select on public.classes for select to authenticated
  using (
    (select public.is_admin())
    or teacher_id = (select auth.uid())
    or id in (select private.turmas_do_aluno())
  );
create policy classes_admin_all on public.classes for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- enrollments ---------------------------------------------------------
create policy enrollments_select on public.enrollments for select to authenticated
  using (
    (select public.is_admin())
    or student_id = (select auth.uid())
    or class_id in (select private.turmas_do_professor())
  );
-- Admin, ou o professor da turma, vincula/desvincula alunos
create policy enrollments_write on public.enrollments for all to authenticated
  using (
    (select public.is_admin())
    or class_id in (select private.turmas_do_professor())
  )
  with check (
    (select public.is_admin())
    or class_id in (select private.turmas_do_professor())
  );

-- holidays ------------------------------------------------------------
create policy holidays_select on public.holidays for select to authenticated using (true);
create policy holidays_admin_all on public.holidays for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- class_sessions ------------------------------------------------------
-- Aluno vê as aulas em que tem reserva; a vitrine de reposição vem da
-- função vitrine_reposicao() (que calcula vagas sem expor reservas alheias).
create policy class_sessions_select on public.class_sessions for select to authenticated
  using (
    (select public.is_admin())
    or teacher_id = (select auth.uid())
    or id in (select private.aulas_do_aluno())
  );
create policy class_sessions_admin_all on public.class_sessions for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- bookings ------------------------------------------------------------
create policy bookings_select on public.bookings for select to authenticated
  using (
    (select public.is_admin())
    or student_id = (select auth.uid())
    or session_id in (select private.aulas_do_professor())
  );
create policy bookings_admin_all on public.bookings for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- makeup_credits ------------------------------------------------------
create policy makeup_credits_select on public.makeup_credits for select to authenticated
  using ((select public.is_admin()) or student_id = (select auth.uid()));
create policy makeup_credits_admin_all on public.makeup_credits for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- ---------------------------------------------------------------------
-- Grants: anon não acessa nada; authenticated passa pela RLS.
-- ---------------------------------------------------------------------
revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
