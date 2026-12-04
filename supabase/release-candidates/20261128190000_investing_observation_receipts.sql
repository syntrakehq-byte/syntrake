-- Preview candidate, after canonical R2-D. No provider prices or article content.
begin;
create table investing.observation_receipts (
  snapshot_id uuid not null references investing.portfolio_import_snapshots(id),
  observation_id uuid not null,
  cutoff timestamptz not null,
  source_sha text not null check (source_sha ~ '^[0-9a-f]{40}$'),
  coverage jsonb not null check (jsonb_typeof(coverage) = 'object'),
  primary key (snapshot_id, observation_id)
);
alter table investing.observation_receipts enable row level security;
alter table investing.observation_receipts force row level security;
revoke all on investing.observation_receipts from public, anon, authenticated, service_role;
grant select, insert on investing.observation_receipts to investing_import_writer;
-- The referenced snapshot must also pass R2-D's membership and owner RLS.
create policy own_finalized_snapshot on investing.observation_receipts
  for all to investing_import_writer using (exists (
    select 1 from investing.portfolio_import_snapshots s
    where s.id = observation_receipts.snapshot_id and s.snapshot_status = 'finalized'
      and s.actor_user_id = nullif(current_setting('syntrake.actor_user_id',true),'')
  ));
commit;
