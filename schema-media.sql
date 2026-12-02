-- Run AFTER schema.sql: photos, voice notes, status and profile pictures
insert into storage.buckets (id, name, public, file_size_limit) values
  ('media', 'media', false, 8388608),
  ('avatars', 'avatars', false, 524288);

-- One row per person who may view a status; content is encrypted for that viewer
create table public.status_shares (
  post_id uuid not null,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  viewer_id uuid not null references public.profiles(id) on delete cascade,
  iv text not null check (char_length(iv) = 16),
  ciphertext text not null check (char_length(ciphertext) between 20 and 8000),
  created_at timestamptz not null default now(),
  primary key (post_id, viewer_id)
);
alter table public.status_shares enable row level security;
create policy "see statuses" on public.status_shares for select to authenticated
  using (owner_id = auth.uid() or (viewer_id = auth.uid() and created_at > now() - interval '24 hours'));
create policy "share with yourself or people you have messaged" on public.status_shares for insert to authenticated
  with check (owner_id = auth.uid() and (viewer_id = auth.uid() or exists (
    select 1 from public.messages m where m.sender_id = auth.uid() and m.recipient_id = viewer_id)));
create policy "delete own status" on public.status_shares for delete to authenticated
  using (owner_id = auth.uid());
revoke all on public.status_shares from anon, authenticated;
grant select, delete on public.status_shares to authenticated;
grant insert (post_id, owner_id, viewer_id, iv, ciphertext) on public.status_shares to authenticated;

create function public.status_audience() returns setof uuid
language sql security invoker set search_path = public as $$
  select distinct recipient_id from public.messages where sender_id = auth.uid();
$$;

-- Encrypted files: <sender>/<recipient>/<id>  or  <owner>/status/<id>
create policy "upload own media" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "read permitted media" on storage.objects for select to authenticated
  using (bucket_id = 'media' and (
    auth.uid()::text in ((storage.foldername(name))[1], (storage.foldername(name))[2])
    or ((storage.foldername(name))[2] = 'status' and exists (
      select 1 from public.status_shares s
      where s.viewer_id = auth.uid() and s.owner_id::text = (storage.foldername(name))[1]
        and s.created_at > now() - interval '24 hours'))));
create policy "delete own media" on storage.objects for delete to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);

-- Profile pictures: visible to signed-in users, NOT end-to-end encrypted
create policy "read avatars" on storage.objects for select to authenticated
  using (bucket_id = 'avatars');
create policy "add own avatar" on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and name = auth.uid()::text);
create policy "replace own avatar" on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and name = auth.uid()::text)
  with check (bucket_id = 'avatars' and name = auth.uid()::text);
