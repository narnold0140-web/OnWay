-- OnWay: közös kátyútérkép. Futtasd egyszer a Supabase SQL Editorban (New query → beillesztés → Run).
-- Shared pothole map. Anyone may read and report; nobody can edit or delete rows directly,
-- only through the two functions below.

create table if not exists public.potholes (
  id uuid primary key default gen_random_uuid(),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  severity text not null default 'mid' check (severity in ('mid', 'high')),
  count integer not null default 1,      -- how many times it was reported or confirmed
  gone_votes integer not null default 0, -- "Már nincs" answers since the last confirmation
  removed boolean not null default false,
  source text not null default 'manual' check (source in ('auto', 'manual')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists potholes_lat_lng on public.potholes (lat, lng);

alter table public.potholes enable row level security;

-- Readers see live potholes confirmed in the last 180 days; old, unconfirmed ones fade out.
drop policy if exists "read live potholes" on public.potholes;
create policy "read live potholes" on public.potholes
  for select to anon, authenticated
  using (not removed and updated_at > now() - interval '180 days');

create or replace function public.onway_dist(lat1 float8, lng1 float8, lat2 float8, lng2 float8)
returns float8 language sql immutable set search_path = public as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$$;

-- Report a pothole. A report within 15 m of a live one confirms that one instead of adding a new row.
create or replace function public.report_pothole(p_lat float8, p_lng float8, p_severity text, p_source text)
returns public.potholes language plpgsql security definer set search_path = public as $$
declare
  hit public.potholes;
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'invalid position';
  end if;
  if p_severity not in ('mid', 'high') then p_severity := 'mid'; end if;
  if p_source not in ('auto', 'manual') then p_source := 'manual'; end if;

  select * into hit from public.potholes
   where not removed
     and lat between p_lat - 0.0003 and p_lat + 0.0003
     and lng between p_lng - 0.0005 and p_lng + 0.0005
     and onway_dist(lat, lng, p_lat, p_lng) <= 15
   order by onway_dist(lat, lng, p_lat, p_lng)
   limit 1;

  if found then
    update public.potholes
       set count = count + 1, gone_votes = 0, updated_at = now(),
           severity = case when p_severity = 'high' then 'high' else severity end
     where id = hit.id
     returning * into hit;
    return hit;
  end if;

  insert into public.potholes (lat, lng, severity, source)
  values (p_lat, p_lng, p_severity, p_source)
  returning * into hit;
  return hit;
end;
$$;

-- Answer the in-car question: still there (confirms it) or gone (removed once "gone" outweighs the confirmations).
create or replace function public.vote_pothole(p_id uuid, p_still boolean)
returns public.potholes language plpgsql security definer set search_path = public as $$
declare
  row_ public.potholes;
begin
  if p_still then
    update public.potholes set count = count + 1, gone_votes = 0, updated_at = now()
     where id = p_id and not removed returning * into row_;
  else
    update public.potholes
       set gone_votes = gone_votes + 1,
           removed = (gone_votes + 1) >= greatest(1, least(count, 3))
     where id = p_id and not removed returning * into row_;
  end if;
  return row_;
end;
$$;

revoke all on function public.report_pothole(float8, float8, text, text) from public;
revoke all on function public.vote_pothole(uuid, boolean) from public;
grant execute on function public.report_pothole(float8, float8, text, text) to anon, authenticated;
grant execute on function public.vote_pothole(uuid, boolean) to anon, authenticated;
grant select on public.potholes to anon, authenticated;
