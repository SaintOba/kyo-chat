-- Run once, after schema.sql: display name and "about" on profiles
alter table public.profiles
  add column display_name text check (char_length(display_name) <= 40),
  add column about text check (char_length(about) <= 160);
create policy "update own profile" on public.profiles
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
grant update (display_name, about) on public.profiles to authenticated;
