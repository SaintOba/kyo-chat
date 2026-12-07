-- Run once, AFTER schema.sql, schema-media.sql and schema-delete.sql: group chats (up to 20 people)

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  is_admin boolean not null default false,
  added_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index on public.group_members (user_id);

-- Every message is encrypted separately for each member, so there is one row per member
create sequence public.group_message_seq;
create table public.group_messages (
  id bigint generated always as identity primary key,
  mid bigint not null,
  group_id uuid not null references public.groups(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  iv text not null check (char_length(iv) = 16),
  ciphertext text not null check (char_length(ciphertext) between 20 and 24000),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (mid, recipient_id)
);
create index on public.group_messages (recipient_id, group_id, mid desc);

-- Helpers used by the rules below
create function public.is_group_member(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members where group_id = gid and user_id = auth.uid());
$$;
create function public.is_group_admin(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members where group_id = gid and user_id = auth.uid() and is_admin);
$$;
-- You may only add people you have chatted with
create function public.knows_user(other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from messages where (sender_id = auth.uid() and recipient_id = other)
                                           or (sender_id = other and recipient_id = auth.uid()));
$$;
-- Group files live in <sender>/g-<group id>/<file>
create function public.is_group_media(folder text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when folder ~ '^g-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         then public.is_group_member(substr(folder, 3)::uuid) else false end;
$$;

alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_messages enable row level security;
create policy "see your groups" on public.groups for select to authenticated using (public.is_group_member(id));
create policy "see members of your groups" on public.group_members for select to authenticated using (public.is_group_member(group_id));
create policy "see your own copies" on public.group_messages for select to authenticated using (recipient_id = auth.uid());
create policy "mark your copies read" on public.group_messages for update to authenticated
  using (recipient_id = auth.uid()) with check (recipient_id = auth.uid());
create policy "delete your own copies" on public.group_messages for delete to authenticated using (recipient_id = auth.uid());
revoke all on public.groups, public.group_members, public.group_messages from anon, authenticated;
grant select on public.groups, public.group_members to authenticated;
grant select, delete on public.group_messages to authenticated;
grant update (read_at) on public.group_messages to authenticated;
-- Everything else goes through the functions below, which check who is allowed

create function public.create_group(p_name text, p_members uuid[]) returns uuid
language plpgsql security definer set search_path = public as $$
declare gid uuid; u uuid; others uuid[];
begin
  if auth.uid() is null then raise exception 'Not logged in'; end if;
  p_name := btrim(coalesce(p_name, ''));
  if char_length(p_name) not between 1 and 40 then raise exception 'The group name must be 1 to 40 characters'; end if;
  others := array(select distinct x from unnest(p_members) x where x <> auth.uid());
  if coalesce(array_length(others, 1), 0) < 1 then raise exception 'Choose at least one person'; end if;
  if array_length(others, 1) > 19 then raise exception 'A group can have up to 20 people'; end if;
  foreach u in array others loop
    if not public.knows_user(u) then raise exception 'You can only add people you have chatted with'; end if;
  end loop;
  insert into groups (name, created_by) values (p_name, auth.uid()) returning id into gid;
  insert into group_members (group_id, user_id, is_admin) values (gid, auth.uid(), true);
  insert into group_members (group_id, user_id) select gid, x from unnest(others) x;
  return gid;
end $$;

create function public.add_group_members(p_group uuid, p_members uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid; total int;
begin
  if not public.is_group_admin(p_group) then raise exception 'Only a group admin can add people'; end if;
  foreach u in array array(select distinct x from unnest(p_members) x) loop
    if not public.knows_user(u) then raise exception 'You can only add people you have chatted with'; end if;
    insert into group_members (group_id, user_id) values (p_group, u) on conflict do nothing;
  end loop;
  select count(*) into total from group_members where group_id = p_group;
  if total > 20 then raise exception 'A group can have up to 20 people'; end if;
end $$;

create function public.remove_group_member(p_group uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_group_admin(p_group) then raise exception 'Only a group admin can remove people'; end if;
  if p_user = auth.uid() then raise exception 'Use Leave group instead'; end if;
  delete from group_members where group_id = p_group and user_id = p_user;
  delete from group_messages where group_id = p_group and recipient_id = p_user;
end $$;

create function public.leave_group(p_group uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from group_members where group_id = p_group and user_id = auth.uid();
  if not found then raise exception 'You are not in this group'; end if;
  delete from group_messages where group_id = p_group and recipient_id = auth.uid();
  if not exists (select 1 from group_members where group_id = p_group) then
    delete from groups where id = p_group;
  elsif not exists (select 1 from group_members where group_id = p_group and is_admin) then
    update group_members set is_admin = true
    where group_id = p_group and user_id = (select user_id from group_members where group_id = p_group order by added_at, user_id limit 1);
  end if;
end $$;

create function public.rename_group(p_group uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_group_admin(p_group) then raise exception 'Only a group admin can rename the group'; end if;
  p_name := btrim(coalesce(p_name, ''));
  if char_length(p_name) not between 1 and 40 then raise exception 'The group name must be 1 to 40 characters'; end if;
  update groups set name = p_name where id = p_group;
end $$;

-- One call stores every member's copy of a message under one shared number
create function public.send_group_message(p_group uuid, p_rows jsonb)
returns table (out_mid bigint, out_row bigint, out_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare new_mid bigint; r jsonb;
begin
  if not public.is_group_member(p_group) then raise exception 'You are not in this group'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 20 then raise exception 'Bad message'; end if;
  new_mid := nextval('public.group_message_seq');
  for r in select * from jsonb_array_elements(p_rows) loop
    if not exists (select 1 from group_members where group_id = p_group and user_id = (r->>'recipient_id')::uuid) then
      raise exception 'Someone is no longer in this group. Reopen the group and try again';
    end if;
    insert into group_messages (mid, group_id, sender_id, recipient_id, iv, ciphertext)
    values (new_mid, p_group, auth.uid(), (r->>'recipient_id')::uuid, r->>'iv', r->>'ciphertext');
  end loop;
  return query select g.mid, g.id, g.created_at from group_messages g where g.mid = new_mid and g.recipient_id = auth.uid();
end $$;

-- Only the sender can delete a message for everyone
create function public.delete_group_message(p_group uuid, p_mid bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  update group_messages set ciphertext = 'deleted-for-everyone'
  where group_id = p_group and mid = p_mid and sender_id = auth.uid();
  if not found then raise exception 'You can only delete your own messages for everyone'; end if;
end $$;

-- Group list: latest message and unread count
create function public.group_list()
returns table (group_id uuid, name text, created_at timestamptz, mid bigint, iv text, ciphertext text, sender_id uuid, last_at timestamptz, unread bigint)
language sql stable security invoker set search_path = public as $$
  select g.id, g.name, g.created_at, l.mid, l.iv, l.ciphertext, l.sender_id, l.created_at,
    (select count(*) from group_messages u where u.group_id = g.id and u.recipient_id = auth.uid()
       and u.sender_id <> auth.uid() and u.read_at is null)
  from groups g
  left join lateral (select * from group_messages m where m.group_id = g.id and m.recipient_id = auth.uid()
                     order by m.mid desc limit 1) l on true
  order by coalesce(l.created_at, g.created_at) desc;
$$;

revoke all on function public.create_group(text, uuid[]), public.add_group_members(uuid, uuid[]),
  public.remove_group_member(uuid, uuid), public.leave_group(uuid), public.rename_group(uuid, text),
  public.send_group_message(uuid, jsonb), public.delete_group_message(uuid, bigint), public.group_list(),
  public.knows_user(uuid), public.is_group_member(uuid), public.is_group_admin(uuid), public.is_group_media(text)
  from public, anon;
grant execute on function public.create_group(text, uuid[]), public.add_group_members(uuid, uuid[]),
  public.remove_group_member(uuid, uuid), public.leave_group(uuid), public.rename_group(uuid, text),
  public.send_group_message(uuid, jsonb), public.delete_group_message(uuid, bigint), public.group_list(),
  public.knows_user(uuid), public.is_group_member(uuid), public.is_group_admin(uuid), public.is_group_media(text)
  to authenticated;

-- Group photos, videos and files
create policy "read group media" on storage.objects for select to authenticated
  using (bucket_id = 'media' and public.is_group_media((storage.foldername(name))[2]));

alter publication supabase_realtime add table public.group_messages, public.group_members, public.groups;
