-- Planned time blocks on the day timeline: "work on task X from A to B".
-- Purely a plan; actual focus time is still recorded in einding.sessions.
create table if not exists einding.blocks (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references einding.tasks(id) on delete cascade,
  start_at timestamptz not null,
  end_at timestamptz not null check (end_at > start_at),
  created_at timestamptz not null default now()
);

create index if not exists blocks_start_at_idx on einding.blocks (start_at);
create index if not exists sessions_started_at_idx on einding.sessions (started_at);
