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

-- Live drivers: who is on the road right now (opt-in, anonymous, kept for 5 minutes)
create table if not exists public.drivers (
  id uuid primary key,
  lat double precision not null,
  lng double precision not null,
  heading real,
  speed real not null,
  updated_at timestamptz not null default now()
);
create index if not exists drivers_updated_idx on public.drivers (updated_at);
alter table public.drivers enable row level security;
-- no policies: the table is reached only through the two functions below

create or replace function public.drivers_ping(p_id uuid, p_lat double precision, p_lng double precision, p_heading real, p_speed real)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_lat not between -90 and 90 or p_lng not between -180 and 180 or p_speed not between 0 and 90 then
    raise exception 'bad position';
  end if;
  insert into drivers (id, lat, lng, heading, speed, updated_at)
  values (p_id, p_lat, p_lng, case when p_heading between 0 and 360 then p_heading end, p_speed, now())
  on conflict (id) do update set lat = excluded.lat, lng = excluded.lng, heading = excluded.heading, speed = excluded.speed, updated_at = now();
  delete from drivers where updated_at < now() - interval '5 minutes';
end $$;

create or replace function public.drivers_near(p_id uuid, p_lat double precision, p_lng double precision, p_km double precision default 10)
returns table (tag text, lat double precision, lng double precision, heading real, speed real, age_s integer)
language sql security definer set search_path = public stable as $$
  select left(md5(d.id::text), 10), d.lat, d.lng, d.heading, d.speed, extract(epoch from now() - d.updated_at)::int
  from drivers d
  where d.id <> p_id
    and d.updated_at > now() - interval '2 minutes'
    and d.lat between p_lat - least(p_km, 25) / 111.0 and p_lat + least(p_km, 25) / 111.0
    and d.lng between p_lng - least(p_km, 25) / (111.0 * cos(radians(p_lat))) and p_lng + least(p_km, 25) / (111.0 * cos(radians(p_lat)))
  limit 300;
$$;

revoke all on function public.drivers_ping(uuid, double precision, double precision, real, real) from public;
revoke all on function public.drivers_near(uuid, double precision, double precision, double precision) from public;
grant execute on function public.drivers_ping(uuid, double precision, double precision, real, real) to anon, authenticated;
grant execute on function public.drivers_near(uuid, double precision, double precision, double precision) to anon, authenticated;
