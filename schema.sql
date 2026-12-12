-- Kyo Chat: run once in Supabase > SQL Editor
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  created_at timestamptz not null default now()
);

create table public.messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  iv text not null check (char_length(iv) = 16),
  ciphertext text not null check (char_length(ciphertext) between 20 and 24000),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  check (sender_id <> recipient_id)
);
create index on public.messages (sender_id, recipient_id, id desc);
create index on public.messages (recipient_id, sender_id, id desc);

-- Public keys are readable by signed-in users; locked private keys only by their owner.
-- Public keys cannot be changed. Owners can replace their locked copies after using a recovery key.
create table public.public_keys (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  public_key text not null check (char_length(public_key) < 200)
);
create table public.key_backups (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  salt text not null,
  iv text not null,
  wrapped_key text not null,
  rec_salt text not null,
  rec_iv text not null,
  rec_wrapped_key text not null
);
alter table public.public_keys enable row level security;
alter table public.key_backups enable row level security;
create policy "read public keys" on public.public_keys
  for select to authenticated using (true);
create policy "add own public key" on public.public_keys
  for insert to authenticated with check (auth.uid() = user_id);
create policy "read own backup" on public.key_backups
  for select to authenticated using (auth.uid() = user_id);
create policy "add own backup" on public.key_backups
  for insert to authenticated with check (auth.uid() = user_id);
create policy "update own backup" on public.key_backups
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
revoke all on public.public_keys, public.key_backups from anon, authenticated;
grant select, insert on public.public_keys, public.key_backups to authenticated;
grant update (salt, iv, wrapped_key, rec_salt, rec_iv, rec_wrapped_key) on public.key_backups to authenticated;

create function public.setup_keys(pub text, k_salt text, k_iv text, wrapped text, r_salt text, r_iv text, r_wrapped text) returns void
language sql security invoker set search_path = public as $$
  insert into public.public_keys values (auth.uid(), pub);
  insert into public.key_backups values (auth.uid(), k_salt, k_iv, wrapped, r_salt, r_iv, r_wrapped);
$$;

alter table public.profiles enable row level security;
alter table public.messages enable row level security;

create policy "signed-in users see profiles" on public.profiles
  for select to authenticated using (true);
create policy "see own messages" on public.messages
  for select to authenticated using (auth.uid() in (sender_id, recipient_id));
create policy "send as yourself" on public.messages
  for insert to authenticated with check (auth.uid() = sender_id);
create policy "recipient marks read" on public.messages
  for update to authenticated using (auth.uid() = recipient_id) with check (auth.uid() = recipient_id);

-- Limit which columns the browser can write
revoke all on public.profiles, public.messages from anon, authenticated;
grant select on public.profiles, public.messages to authenticated;
grant insert (sender_id, recipient_id, iv, ciphertext) on public.messages to authenticated;
grant update (read_at) on public.messages to authenticated;

-- Create a profile automatically on sign up
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username)
  values (new.id, lower(new.raw_user_meta_data->>'username'));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.username_available(name text) returns boolean
language sql security definer set search_path = public as $$
  select not exists (select 1 from public.profiles where username = lower(name));
$$;

-- Chat list: latest message and unread count per person
create function public.chat_list()
returns table (user_id uuid, username text, iv text, ciphertext text, sender_id uuid, created_at timestamptz, unread bigint)
language sql security invoker set search_path = public as $$
  with mine as (
    select m.*, case when m.sender_id = auth.uid() then m.recipient_id else m.sender_id end as other
    from public.messages m where auth.uid() in (m.sender_id, m.recipient_id)
  ), latest as (
    select distinct on (other) * from mine order by other, id desc
  )
  select p.id, p.username, l.iv, l.ciphertext, l.sender_id, l.created_at,
    (select count(*) from mine u where u.other = l.other and u.recipient_id = auth.uid() and u.read_at is null)
  from latest l join public.profiles p on p.id = l.other
  order by l.id desc;
$$;

alter publication supabase_realtime add table public.messages;
