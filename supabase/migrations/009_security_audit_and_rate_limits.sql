-- Review Desk — 009 Distributed Atomic Rate Limiting & Immutable Security Audit Log

-- 1. Distributed Rate-Limit Buckets (service_role / SECURITY DEFINER only; no direct client access)
create table if not exists public.rate_limit_buckets (
  bucket_key text primary key,
  window_start timestamptz not null default now(),
  request_count integer not null default 1 check (request_count >= 0),
  updated_at timestamptz not null default now()
);

alter table public.rate_limit_buckets enable row level security;
revoke all on table public.rate_limit_buckets from public, anon, authenticated;
grant all on table public.rate_limit_buckets to service_role;

-- Atomic fixed-window counter with automatic window reset and remaining/retry metadata
create or replace function public.check_rate_limit(
  p_bucket_key text,
  p_window_seconds integer,
  p_max_requests integer
)
returns table (
  allowed boolean,
  current_count integer,
  remaining integer,
  retry_after_seconds integer,
  reset_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_window interval := make_interval(secs => greatest(1, p_window_seconds));
  v_row public.rate_limit_buckets;
  v_reset timestamptz;
begin
  if p_bucket_key is null or length(trim(p_bucket_key)) = 0 then
    raise exception 'Invalid rate limit bucket key';
  end if;

  insert into public.rate_limit_buckets (bucket_key, window_start, request_count, updated_at)
  values (p_bucket_key, v_now, 1, v_now)
  on conflict (bucket_key) do update
  set
    window_start = case
      when public.rate_limit_buckets.window_start + v_window <= v_now then v_now
      else public.rate_limit_buckets.window_start
    end,
    request_count = case
      when public.rate_limit_buckets.window_start + v_window <= v_now then 1
      else public.rate_limit_buckets.request_count + 1
    end,
    updated_at = v_now
  returning * into v_row;

  v_reset := v_row.window_start + v_window;

  return query select
    v_row.request_count <= p_max_requests as allowed,
    v_row.request_count as current_count,
    greatest(0, p_max_requests - v_row.request_count) as remaining,
    greatest(1, ceil(extract(epoch from (v_reset - v_now)))::integer) as retry_after_seconds,
    v_reset as reset_at;
end;
$$;

revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;

create or replace function public.reset_rate_limit(p_bucket_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.rate_limit_buckets where bucket_key = p_bucket_key;
end;
$$;

revoke all on function public.reset_rate_limit(text) from public, anon, authenticated;
grant execute on function public.reset_rate_limit(text) to service_role;

-- 2. Immutable Security Audit Logs (append-only via service_role; no user read/write/modify)
create table if not exists public.security_audit_logs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  correlation_id text not null,
  event_type text not null,
  actor_id uuid,
  actor_role text,
  target_id text,
  ip_hash text,
  outcome text not null check (outcome in ('allowed', 'denied', 'error', 'rate_limited')),
  detail jsonb not null default '{}'::jsonb
);

create index if not exists idx_security_audit_logs_created on public.security_audit_logs(created_at desc);
create index if not exists idx_security_audit_logs_event on public.security_audit_logs(event_type, created_at desc);

alter table public.security_audit_logs enable row level security;
revoke all on table public.security_audit_logs from public, anon, authenticated;
grant select, insert on table public.security_audit_logs to service_role;

create or replace function public.prevent_security_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'security_audit_logs entries are append-only';
end;
$$;

drop trigger if exists trg_security_audit_immutable on public.security_audit_logs;
create trigger trg_security_audit_immutable
before update or delete on public.security_audit_logs
for each row execute function public.prevent_security_audit_mutation();

-- 3. Index for fast per-student storage quota checks
create index if not exists idx_submission_versions_student_size
on public.submission_versions(student_id, submitted_at desc);
