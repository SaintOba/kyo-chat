-- Run once, AFTER schema-media.sql: lets you see who viewed your status
create table public.status_views (
  post_id uuid not null,
  viewer_id uuid not null references public.profiles(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (post_id, viewer_id),
  -- deleting a status also deletes its view records
  foreign key (post_id, viewer_id) references public.status_shares(post_id, viewer_id) on delete cascade
);
alter table public.status_views enable row level security;
create policy "see your own views and views of your status" on public.status_views for select to authenticated
  using (viewer_id = auth.uid() or exists (
    select 1 from public.status_shares s
    where s.post_id = status_views.post_id and s.viewer_id = status_views.viewer_id and s.owner_id = auth.uid()));
create policy "record your own view" on public.status_views for insert to authenticated
  with check (viewer_id = auth.uid() and exists (
    select 1 from public.status_shares s
    where s.post_id = status_views.post_id and s.viewer_id = auth.uid() and s.owner_id <> auth.uid()));
revoke all on public.status_views from anon, authenticated;
grant select on public.status_views to authenticated;
grant insert (post_id, viewer_id) on public.status_views to authenticated;
