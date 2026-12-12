-- Run once, AFTER schema.sql: "Delete for everyone" and "Delete for me"

-- Only the sender can delete for everyone. The encrypted content is wiped; a placeholder stays.
create function public.delete_for_everyone(msg_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  update messages set ciphertext = 'deleted-for-everyone' where id = msg_id and sender_id = auth.uid();
  if not found then raise exception 'You can only delete your own messages for everyone'; end if;
end $$;
revoke all on function public.delete_for_everyone(bigint) from public, anon;
grant execute on function public.delete_for_everyone(bigint) to authenticated;

-- "Delete for me" hides a message from one person only
create table public.hidden_messages (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  message_id bigint not null references public.messages(id) on delete cascade,
  primary key (user_id, message_id)
);
alter table public.hidden_messages enable row level security;
create policy "see own hidden" on public.hidden_messages for select to authenticated using (user_id = auth.uid());
create policy "hide messages in your chats" on public.hidden_messages for insert to authenticated
  with check (user_id = auth.uid() and exists (
    select 1 from public.messages m where m.id = message_id and auth.uid() in (m.sender_id, m.recipient_id)));
revoke all on public.hidden_messages from anon, authenticated;
grant select on public.hidden_messages to authenticated;
grant insert (message_id) on public.hidden_messages to authenticated;

-- The chat list must skip messages you've hidden
create or replace function public.chat_list()
returns table (user_id uuid, username text, iv text, ciphertext text, sender_id uuid, created_at timestamptz, unread bigint)
language sql security invoker set search_path = public as $$
  with mine as (
    select m.*, case when m.sender_id = auth.uid() then m.recipient_id else m.sender_id end as other
    from public.messages m
    where auth.uid() in (m.sender_id, m.recipient_id)
      and not exists (select 1 from public.hidden_messages h where h.user_id = auth.uid() and h.message_id = m.id)
  ), latest as (
    select distinct on (other) * from mine order by other, id desc
  )
  select p.id, p.username, l.iv, l.ciphertext, l.sender_id, l.created_at,
    (select count(*) from mine u where u.other = l.other and u.recipient_id = auth.uid() and u.read_at is null)
  from latest l join public.profiles p on p.id = l.other
  order by l.id desc;
$$;
