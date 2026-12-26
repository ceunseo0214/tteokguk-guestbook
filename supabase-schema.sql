-- Supabase SQL Editor에서 한 번 실행하세요.
create table if not exists public.guestbook_entries (
  id uuid primary key default gen_random_uuid(),
  nickname varchar(12) not null,
  message varchar(120) not null,
  created_at timestamptz not null default now()
);

create index if not exists guestbook_entries_created_at_idx
  on public.guestbook_entries (created_at desc);

-- 브라우저에 비밀키를 노출하지 않고 Render 서버의 service_role 키로만 접근합니다.
alter table public.guestbook_entries enable row level security;
