-- Keyword rules that pick a specific topic for imported shiurim from their titles.
-- auto_topic(title) returns a category id (or null); resort_imported_topics() moves imported
-- shiurim that only have the default "Mussar & Hashkafa" (id 4) topic into the matching one.
-- Re-run after each import:  select public.resort_imported_topics();
-- (Full rule list lives in the database function; see Supabase → Database → Functions.)
create or replace function public.resort_imported_topics() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with targets as (
    select s.id, public.auto_topic(s.title) cat from shiurim s
    where s.source_guid is not null
      and public.auto_topic(s.title) is not null
      and (select array_agg(category_id)::bigint[] from shiur_categories where shiur_id = s.id) = array[4]::bigint[]
  ), del as (
    delete from shiur_categories sc using targets t where sc.shiur_id = t.id and sc.category_id = 4 returning sc.shiur_id
  )
  insert into shiur_categories (shiur_id, category_id) select id, cat from targets on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.resort_imported_topics() from public, anon, authenticated;
