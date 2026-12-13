-- ============================================================================
-- Marathon Management System - PostgreSQL schema (Supabase, Postgres 15+)
--
-- Run once on a fresh project: Supabase Dashboard > SQL Editor > paste > Run.
-- Then run seed.sql (event details, categories, bib ranges, T-shirt stock).
--
-- Security model: the browser never talks to these tables. Only the Node API
-- does. RLS is ON with no policies, so the public "anon" key can read nothing.
--
-- Lock order used by every function (keeps concurrent calls deadlock-free):
--   registration_orders -> bib_inventory (SKIP LOCKED) -> participants (by id)
--   -> tshirt_inventory (by size)
-- ============================================================================

begin;

-- ---------------------------------------------------------------- types ------
create type shirt_size     as enum ('XS','S','M','L','XL','XXL');
create type order_type     as enum ('INDIVIDUAL','GROUP','INSTITUTION');
create type order_status   as enum ('PENDING_PAYMENT','AWAITING_BANK_APPROVAL','CONFIRMED','REJECTED','EXPIRED');
create type runner_state   as enum (
  'HELD',       -- order created, not paid yet
  'CONFIRMED',  -- paid
  'RELEASED',   -- order expired or rejected; the runner may register again
  'DUPLICATE'   -- paid on an expired order after the same runner was registered elsewhere: refund
);
create type tshirt_status  as enum ('PENDING','RESERVED','SIZE_SWAP_REQUIRED','DISTRIBUTED','SWAPPED');
create type volunteer_role as enum ('BIB_COUNTER','TSHIRT_COUNTER','HYDRATION','ROUTE_MARSHAL');
create type payment_mode   as enum ('UPI','CASH','BANK_TRANSFER');

-- --------------------------------------------------------------- tables ------
create table event_settings (
  id                  smallint primary key default 1 check (id = 1),  -- single row
  event_name          text not null,
  event_date          date not null,
  venue               text not null,
  expo_info           text not null default '',
  registration_open   boolean not null default true,
  -- An unpaid order blocks a duplicate registration of the same runner this long.
  hold_minutes        integer not null default 20 check (hold_minutes between 1 and 1440),
  low_stock_threshold integer not null default 10 check (low_stock_threshold >= 0),
  bank_details        jsonb not null default '{}'::jsonb
);

create table race_categories (
  id         smallint generated always as identity primary key,
  code       text not null unique,                    -- '5K', '10K', '21.1K'
  title      text not null,
  min_age    smallint not null check (min_age >= 0),
  max_age    smallint not null,
  fee_paise  integer not null check (fee_paise >= 100), -- Razorpay minimum is Rs 1
  sort_order smallint not null default 0,
  active     boolean not null default true,
  check (max_age >= min_age)
);

create table institutions (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (length(trim(name)) > 0),
  kind           text not null check (kind in ('SCHOOL','COLLEGE','CORPORATE','OTHER')),
  contact_person text not null,
  contact_phone  text not null,
  contact_email  text,
  gstin          text,
  address        text,
  created_at     timestamptz not null default now()
);

create sequence order_code_seq start 1001;

create table registration_orders (
  id                 uuid primary key default gen_random_uuid(),
  order_code         text not null unique default ('MR' || nextval('order_code_seq')),
  order_type         order_type not null,
  status             order_status not null,
  payment_method     text not null check (payment_method in ('RAZORPAY','NEFT')),
  institution_id     uuid references institutions(id),
  payer_name         text not null,
  payer_phone        text not null check (payer_phone ~ '^[6-9][0-9]{9}$'),
  payer_email        text,
  participant_count  integer not null check (participant_count > 0),
  total_amount_paise integer not null default 0 check (total_amount_paise >= 0),
  idempotency_key    uuid not null unique,
  payload_hash       text not null,
  razorpay_order_id  text unique,
  master_qr_token    text not null unique default ('M' || replace(gen_random_uuid()::text, '-', '')),
  attention_reason   text,       -- non-null = an organizer must look at this order
  reviewed_by        text,       -- admin who approved/rejected a NEFT order
  review_note        text,
  created_at         timestamptz not null default now(),
  confirmed_at       timestamptz,
  updated_at         timestamptz not null default now(),
  check (payment_method <> 'NEFT' or order_type = 'INSTITUTION')
);
create index registration_orders_status_idx on registration_orders (status, created_at desc);
create index registration_orders_attention_idx on registration_orders (created_at) where attention_reason is not null;

create table payments (
  id                  uuid primary key default gen_random_uuid(),
  order_id            uuid not null references registration_orders(id),
  provider            text not null check (provider in ('RAZORPAY','NEFT')),
  razorpay_payment_id text unique,   -- makes webhook redelivery harmless
  bank_reference      text unique,   -- NEFT/RTGS UTR: one transfer cannot approve two orders
  amount_paise        integer not null check (amount_paise > 0),
  status              text not null default 'APPLIED'
                      check (status in ('APPLIED','EXTRA_PAYMENT','AMOUNT_MISMATCH')),
  created_at          timestamptz not null default now(),
  check (num_nonnulls(razorpay_payment_id, bank_reference) = 1)
);
create index payments_order_idx on payments (order_id);

create table bib_inventory (
  bib_number     text primary key,
  category_id    smallint not null references race_categories(id),
  seq            integer not null,
  status         text not null default 'AVAILABLE' check (status in ('AVAILABLE','ASSIGNED','BLOCKED')),
  participant_id uuid unique,
  assigned_at    timestamptz,
  check ((status = 'ASSIGNED') = (participant_id is not null)),
  unique (category_id, seq)
);
create index bib_inventory_available_idx on bib_inventory (category_id, seq) where status = 'AVAILABLE';

create table participants (
  id                  uuid primary key default gen_random_uuid(),
  order_id            uuid not null references registration_orders(id),
  position            integer not null,              -- order within the form / Excel sheet
  category_id         smallint not null references race_categories(id),
  full_name           text not null check (length(trim(full_name)) between 2 and 100),
  dob                 date not null,
  gender              text not null check (gender in ('M','F','O')),
  phone               text,                          -- deliberately NOT unique (families share one)
  aadhaar_last4       text check (aadhaar_last4 ~ '^[0-9]{4}$'),  -- the full number is never stored
  state               runner_state not null default 'HELD',
  bib_number          text unique references bib_inventory(bib_number),
  qr_token            text not null unique default ('R' || replace(gen_random_uuid()::text, '-', '')),
  tshirt_size         shirt_size not null,           -- size registered for
  tshirt_status       tshirt_status not null default 'PENDING',
  distributed_size    shirt_size,                    -- size actually handed over
  bib_collected_at    timestamptz,
  tshirt_collected_at timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (order_id, position)
);
-- One live registration per runner per category. Partial, so an abandoned or
-- rejected order does not lock the runner out forever.
create unique index participants_no_duplicate_runner
  on participants (lower(trim(full_name)), dob, category_id)
  where state in ('HELD','CONFIRMED');
create index participants_sync_idx on participants (updated_at, id) where state = 'CONFIRMED';
create index participants_swap_idx on participants (created_at) where tshirt_status = 'SIZE_SWAP_REQUIRED';

alter table bib_inventory
  add constraint bib_inventory_participant_fk foreign key (participant_id) references participants(id);

-- reserved_count stays at "paid registrations in this size" for the whole event.
-- fulfilled_count is how many of those runners have already collected a shirt
-- (in any size). Without it, stock promised to runners who have not arrived yet
-- could not be told apart from stock freed by swaps.
create table tshirt_inventory (
  size              shirt_size primary key,
  total_ordered     integer not null default 0 check (total_ordered >= 0),
  reserved_count    integer not null default 0 check (reserved_count >= 0),
  distributed_count integer not null default 0 check (distributed_count >= 0),
  damaged_or_buffer integer not null default 0 check (damaged_or_buffer >= 0),
  fulfilled_count   integer not null default 0 check (fulfilled_count >= 0),
  updated_at        timestamptz not null default now(),
  check (fulfilled_count <= reserved_count)
);

create table volunteers (
  id              uuid primary key default gen_random_uuid(),
  full_name       text not null,
  phone           text not null unique check (phone ~ '^[6-9][0-9]{9}$'),
  role            volunteer_role not null,
  status          text not null default 'PENDING' check (status in ('PENDING','APPROVED','REJECTED')),
  pin_hash        text not null,
  failed_attempts integer not null default 0,
  locked_until    timestamptz,
  reviewed_by     text,
  reviewed_at     timestamptz,
  created_at      timestamptz not null default now()
);

create table kit_handover_logs (
  id               uuid primary key default gen_random_uuid(),
  client_event_id  uuid not null unique,          -- generated on the phone: offline re-sync is idempotent
  participant_id   uuid not null references participants(id),
  volunteer_id     uuid references volunteers(id),
  action           text not null check (action in ('HANDOVER','EXCHANGE')),
  bib_handed       boolean not null,              -- what was applied
  registered_size  shirt_size not null,
  distributed_size shirt_size,                    -- what was applied (null = no shirt in this event)
  requested_size   shirt_size,                    -- what the phone reported
  is_size_swap     boolean not null default false,
  is_conflict      boolean not null default false, -- e.g. two offline counters served the same runner
  handed_over_at   timestamptz not null,
  synced_at        timestamptz not null default now()
);
create index kit_handover_participant_idx on kit_handover_logs (participant_id);
create index kit_handover_conflict_idx on kit_handover_logs (synced_at desc) where is_conflict;

-- The event ledger. Sponsor money is an INCOME row; registration income is
-- computed from confirmed orders, never typed in by hand.
create table expenses (
  id                uuid primary key default gen_random_uuid(),
  entry_type        text not null default 'EXPENSE' check (entry_type in ('EXPENSE','INCOME')),
  title             text not null check (length(trim(title)) > 0),
  category          text not null check (category in
                      ('PRINTING','MEDALS','HYDRATION','TIMING_VENDOR','PERMITS','VENUE','TSHIRTS','OTHER','SPONSOR')),
  vendor_name       text not null default '',     -- or the sponsor's name
  amount            numeric(12,2) not null check (amount > 0),  -- rupees
  payment_mode      payment_mode not null,
  payment_status    text not null default 'PENDING' check (payment_status in ('PENDING','PAID')), -- PAID = received, for income
  receipt_image_url text,                          -- object path in the private "receipts" bucket
  entry_date        date not null default current_date,
  created_by        text not null,
  created_at        timestamptz not null default now(),
  check ((entry_type = 'INCOME') = (category = 'SPONSOR'))
);
create index expenses_date_idx on expenses (entry_date desc);

-- Transactional outbox: the row is written in the same transaction that confirms
-- the order, so a crash can never lose a WhatsApp confirmation.
create table notifications (
  id                  uuid primary key default gen_random_uuid(),
  order_id            uuid not null references registration_orders(id),
  kind                text not null default 'REGISTRATION_CONFIRMED',
  status              text not null default 'QUEUED' check (status in ('QUEUED','SENT','FAILED')),
  attempts            integer not null default 0,
  next_attempt_at     timestamptz not null default now(),
  provider_message_id text,
  last_error          text,
  created_at          timestamptz not null default now(),
  sent_at             timestamptz,
  unique (order_id, kind)
);
create index notifications_due_idx on notifications (next_attempt_at) where status = 'QUEUED';

-- Maps Supabase Auth users to organizer access.
create table admin_users (
  user_id    uuid primary key,     -- auth.users.id
  email      text not null,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------- triggers ------
create function touch_updated_at() returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;
create trigger touch before update on registration_orders for each row execute function touch_updated_at();
create trigger touch before update on participants        for each row execute function touch_updated_at();
create trigger touch before update on tshirt_inventory    for each row execute function touch_updated_at();

-- ---------------------------------------------------------------- views ------
create view tshirt_reconciliation with (security_invoker = true) as
select
  t.size,
  t.total_ordered,
  t.reserved_count,
  t.distributed_count,
  t.damaged_or_buffer,
  t.reserved_count - t.fulfilled_count                          as awaiting_pickup,
  t.distributed_count - t.reserved_count                        as distributed_vs_reserved,
  -- Net effect of swaps so far: +3 = three more given out than were registered.
  t.distributed_count - t.fulfilled_count                       as net_swaps,
  t.total_ordered - t.damaged_or_buffer - t.distributed_count   as physical_remaining,
  -- Free to promise to a new registration or a swap.
  t.total_ordered - t.damaged_or_buffer - t.distributed_count
    - (t.reserved_count - t.fulfilled_count)                    as available,
  (select count(*)::int from participants p
    where p.tshirt_status = 'SIZE_SWAP_REQUIRED' and p.tshirt_size = t.size) as swap_required,
  (t.total_ordered - t.damaged_or_buffer - t.distributed_count
    - (t.reserved_count - t.fulfilled_count))
    <= coalesce((select low_stock_threshold from event_settings), 0)         as is_low
from tshirt_inventory t;

create view ledger_summary with (security_invoker = true) as
select *,
  registration_income + sponsor_received - expenses_paid                                         as net_cash,
  registration_income + sponsor_received + sponsor_pledged - expenses_paid - expenses_pending    as net_projected
from (
  select
    (select coalesce(sum(total_amount_paise), 0) / 100.0 from registration_orders where status = 'CONFIRMED') as registration_income,
    coalesce(sum(amount) filter (where entry_type = 'INCOME'  and payment_status = 'PAID'), 0)    as sponsor_received,
    coalesce(sum(amount) filter (where entry_type = 'INCOME'  and payment_status = 'PENDING'), 0) as sponsor_pledged,
    coalesce(sum(amount) filter (where entry_type = 'EXPENSE' and payment_status = 'PAID'), 0)    as expenses_paid,
    coalesce(sum(amount) filter (where entry_type = 'EXPENSE' and payment_status = 'PENDING'), 0) as expenses_pending
  from expenses
) s;

-- =============================================================================
-- RPC functions
-- Business errors: RAISE EXCEPTION '<CODE>' with optional JSON in DETAIL.
-- The API turns those codes into HTTP responses.
-- =============================================================================

create function order_summary(p_order_id uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', o.id, 'order_code', o.order_code, 'order_type', o.order_type, 'status', o.status,
    'payment_method', o.payment_method, 'participant_count', o.participant_count,
    'total_amount_paise', o.total_amount_paise, 'razorpay_order_id', o.razorpay_order_id,
    'payer_name', o.payer_name, 'payer_phone', o.payer_phone, 'payer_email', o.payer_email,
    'attention_reason', o.attention_reason)
  from registration_orders o where o.id = p_order_id
$$;

-- Runners in p_runners that already have a live registration.
create function find_registered_runners(p_runners jsonb) returns table (idx integer, full_name text, category_code text)
language sql stable set search_path = public as $$
  select (r.ord - 1)::int, r.j->>'full_name', r.j->>'category_code'
  from jsonb_array_elements(p_runners) with ordinality r(j, ord)
  join race_categories c on c.code = r.j->>'category_code'
  join participants p
    on lower(trim(p.full_name)) = lower(trim(r.j->>'full_name'))
   and p.dob = (r.j->>'dob')::date and p.category_id = c.id
   and p.state in ('HELD','CONFIRMED')
  join registration_orders o on o.id = p.order_id
  where o.status <> 'PENDING_PAYMENT'
  order by 1
$$;

create function parse_runners(p_runners jsonb, p_default_phone text) returns table (
  "position" integer, full_name text, dob date, gender text, phone text,
  aadhaar_last4 text, category_code text, tshirt_size shirt_size)
language sql immutable set search_path = public as $$
  select r.ord::int, trim(r.j->>'full_name'), (r.j->>'dob')::date, r.j->>'gender',
         coalesce(nullif(r.j->>'phone', ''), p_default_phone), nullif(r.j->>'aadhaar_last4', ''),
         r.j->>'category_code', (r.j->>'tshirt_size')::shirt_size
  from jsonb_array_elements(p_runners) with ordinality r(j, ord)
$$;

-- Creates an order and its participants. Safe to call twice with the same
-- idempotency key: the second call returns the first order.
create function create_registration_order(p jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_key       uuid := (p->>'idempotency_key')::uuid;
  v_type      order_type := (p->>'order_type')::order_type;
  v_method    text := p->>'payment_method';
  v_phone     text := p->'payer'->>'phone';
  v_count     integer := jsonb_array_length(p->'participants');
  v_settings  event_settings;
  v_existing  registration_orders;
  v_order_id  uuid;
  v_inst_id   uuid;
  v_problem   jsonb;
  v_stale     uuid;
begin
  select * into v_settings from event_settings where id = 1;

  select * into v_existing from registration_orders where idempotency_key = v_key;
  if not found then
    if v_settings.id is null or not v_settings.registration_open then
      raise exception 'REGISTRATION_CLOSED';
    end if;
    if (v_type = 'INDIVIDUAL' and v_count <> 1)
       or (v_type = 'GROUP' and v_count not between 2 and 15)
       or (v_type = 'INSTITUTION' and v_count not between 1 and 1000) then
      raise exception 'INVALID_PARTICIPANT_COUNT';
    end if;

    insert into registration_orders
      (order_type, status, payment_method, payer_name, payer_phone, payer_email,
       participant_count, idempotency_key, payload_hash)
    values
      (v_type,
       case when v_method = 'NEFT' then 'AWAITING_BANK_APPROVAL' else 'PENDING_PAYMENT' end::order_status,
       v_method, p->'payer'->>'name', v_phone, nullif(p->'payer'->>'email', ''),
       v_count, v_key, p->>'payload_hash')
    on conflict (idempotency_key) do nothing     -- waits for a concurrent double-click to commit
    returning id into v_order_id;

    if v_order_id is null then
      select * into v_existing from registration_orders where idempotency_key = v_key;
    end if;
  end if;

  if v_order_id is null then
    if v_existing.payload_hash <> p->>'payload_hash' then
      raise exception 'IDEMPOTENCY_KEY_REUSED';
    end if;
    return order_summary(v_existing.id) || '{"replay": true}';
  end if;

  -- Category exists and age on race day is within its limits.
  select jsonb_agg(r.full_name) into v_problem
  from parse_runners(p->'participants', v_phone) r left join race_categories c on c.code = r.category_code and c.active
  where c.id is null
     or date_part('year', age(v_settings.event_date, r.dob)) not between c.min_age and c.max_age;
  if v_problem is not null then
    raise exception 'AGE_OR_CATEGORY_INVALID' using detail = v_problem::text;
  end if;

  -- Enough bibs left? (A courtesy check; the real allocation happens on payment.)
  select jsonb_agg(w.category_code) into v_problem
  from (select r.category_code, count(*) n from parse_runners(p->'participants', v_phone) r group by 1) w
  join race_categories c on c.code = w.category_code
  where (select count(*) from (select 1 from bib_inventory b
           where b.category_id = c.id and b.status = 'AVAILABLE' limit w.n) x) < w.n;
  if v_problem is not null then
    raise exception 'CATEGORY_SOLD_OUT' using detail = v_problem::text;
  end if;

  select jsonb_agg(jsonb_build_object('size', w.tshirt_size, 'requested', w.n, 'available', greatest(v.available, 0)))
    into v_problem
  from (select r.tshirt_size, count(*) n from parse_runners(p->'participants', v_phone) r group by 1) w
  join tshirt_reconciliation v on v.size = w.tshirt_size
  where v.available < w.n;
  if v_problem is not null then
    raise exception 'TSHIRT_OUT_OF_STOCK' using detail = v_problem::text;
  end if;

  -- An abandoned checkout by the same payer, or one past its hold time, gives way.
  for v_stale in
    select distinct o.id
    from parse_runners(p->'participants', v_phone) r
    join race_categories c on c.code = r.category_code
    join participants x on lower(trim(x.full_name)) = lower(r.full_name) and x.dob = r.dob
                       and x.category_id = c.id and x.state = 'HELD'
    join registration_orders o on o.id = x.order_id
    where o.status = 'PENDING_PAYMENT'
      and (o.payer_phone = v_phone or o.created_at < now() - make_interval(mins => v_settings.hold_minutes))
    order by o.id
  loop
    update registration_orders set status = 'EXPIRED' where id = v_stale and status = 'PENDING_PAYMENT';
    if found then
      update participants set state = 'RELEASED' where order_id = v_stale and state = 'HELD';
    end if;
  end loop;

  select jsonb_agg(distinct r.full_name) into v_problem
  from parse_runners(p->'participants', v_phone) r
  join race_categories c on c.code = r.category_code
  join participants x on lower(trim(x.full_name)) = lower(r.full_name) and x.dob = r.dob
                     and x.category_id = c.id and x.state in ('HELD','CONFIRMED');
  if v_problem is not null then
    raise exception 'DUPLICATE_RUNNER' using detail = v_problem::text;
  end if;

  begin
    -- Sorted by the unique key so two overlapping bulk uploads cannot deadlock.
    insert into participants
      (order_id, position, category_id, full_name, dob, gender, phone, aadhaar_last4, tshirt_size)
    select v_order_id, r.position, c.id, r.full_name, r.dob, r.gender, r.phone, r.aadhaar_last4, r.tshirt_size
    from parse_runners(p->'participants', v_phone) r join race_categories c on c.code = r.category_code
    order by lower(r.full_name), r.dob, c.id;
  exception when unique_violation then
    raise exception 'DUPLICATE_RUNNER' using detail = '[]';
  end;

  if v_type = 'INSTITUTION' then
    insert into institutions (name, kind, contact_person, contact_phone, contact_email, gstin, address)
    values (p->'institution'->>'name', p->'institution'->>'kind', p->'payer'->>'name', v_phone,
            nullif(p->'payer'->>'email', ''), nullif(p->'institution'->>'gstin', ''),
            nullif(p->'institution'->>'address', ''))
    returning id into v_inst_id;
  end if;

  update registration_orders set
    institution_id = v_inst_id,
    total_amount_paise = (select sum(c.fee_paise) from participants x
                          join race_categories c on c.id = x.category_id where x.order_id = v_order_id)
  where id = v_order_id;

  return order_summary(v_order_id) || '{"replay": false}';
end $$;

-- Gives bibs to the order's paid runners that have none. SKIP LOCKED means
-- concurrent payments pick different rows instead of queueing for the same one.
create function allocate_bibs(p_order_id uuid) returns integer   -- runners still without a bib
language plpgsql set search_path = public as $$
declare v_cat record;
begin
  for v_cat in
    select category_id, count(*)::int n from participants
    where order_id = p_order_id and state = 'CONFIRMED' and bib_number is null
    group by category_id order by category_id
  loop
    with picked as materialized (
      select b.bib_number, b.seq from bib_inventory b
      where b.category_id = v_cat.category_id and b.status = 'AVAILABLE'
      order by b.seq limit v_cat.n
      for update skip locked
    ), bibs as (
      select bib_number, row_number() over (order by seq) rn from picked
    ), runners as (
      select id, row_number() over (order by position) rn from participants
      where order_id = p_order_id and category_id = v_cat.category_id
        and state = 'CONFIRMED' and bib_number is null
    ), assigned as (
      update bib_inventory b set status = 'ASSIGNED', participant_id = r.id, assigned_at = now()
      from bibs join runners r using (rn)
      where b.bib_number = bibs.bib_number
      returning b.bib_number, b.participant_id
    )
    update participants x set bib_number = a.bib_number from assigned a where x.id = a.participant_id;
  end loop;

  return (select count(*) from participants
          where order_id = p_order_id and state = 'CONFIRMED' and bib_number is null);
end $$;

-- Reserves shirts for paid runners, never beyond the available stock. Runners
-- who miss out are flagged SIZE_SWAP_REQUIRED. p_order_id null = retry every
-- flagged runner (after a vendor top-up), first paid first served.
create function reserve_tshirts(p_order_id uuid) returns integer   -- newly reserved
language plpgsql set search_path = public as $$
declare
  v_size  record;
  v_got   integer;
  v_total integer := 0;
  v_ids   uuid[];
begin
  -- Two plain queries, so a payment never scans the whole table while holding stock rows.
  if p_order_id is null then
    -- The caller already holds the stock rows, i.e. this runs against the usual lock
    -- order. SKIP LOCKED never waits, so it cannot deadlock; a skipped runner is being
    -- served at a counter this very moment.
    v_ids := array(select id from participants where tshirt_status = 'SIZE_SWAP_REQUIRED' and state = 'CONFIRMED'
                   for update skip locked);
  else
    v_ids := array(select id from participants where order_id = p_order_id and state = 'CONFIRMED'
                   and tshirt_status in ('PENDING','SIZE_SWAP_REQUIRED'));
  end if;

  for v_size in
    select x.tshirt_size as size, count(*)::int n from participants x
    where x.id = any(v_ids)
    group by 1 order by 1
  loop
    -- Conditional atomic increment: row-locked, and limited to what is free.
    with cur as (
      select size, greatest(0, total_ordered - damaged_or_buffer - distributed_count
                               - (reserved_count - fulfilled_count)) as free
      from tshirt_inventory where size = v_size.size for update
    ), upd as (
      update tshirt_inventory t set reserved_count = t.reserved_count + least(cur.free, v_size.n)
      from cur where t.size = cur.size returning least(cur.free, v_size.n) as got
    )
    select coalesce((select got from upd), 0) into v_got;

    with ranked as (
      select x.id, row_number() over (order by o.confirmed_at, x.order_id, x.position) rn
      from participants x join registration_orders o on o.id = x.order_id
      where x.id = any(v_ids) and x.tshirt_size = v_size.size
    )
    update participants x
    set tshirt_status = case when ranked.rn <= v_got then 'RESERVED' else 'SIZE_SWAP_REQUIRED' end::tshirt_status
    from ranked where x.id = ranked.id;

    v_total := v_total + v_got;
  end loop;
  return v_total;
end $$;

-- The single place where money turns into confirmed runners. Used by the
-- Razorpay webhook, the checkout callback and NEFT approval.
create function settle_order(
  p_order_id uuid, p_provider text, p_reference text, p_amount_paise integer, p_actor text default null
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_order   registration_orders;
  v_payment uuid;
  v_runner  record;
  v_attention text[] := '{}';
begin
  select * into v_order from registration_orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;

  insert into payments (order_id, provider, razorpay_payment_id, bank_reference, amount_paise)
  values (p_order_id, p_provider,
          case when p_provider = 'RAZORPAY' then p_reference end,
          case when p_provider = 'NEFT' then p_reference end, p_amount_paise)
  on conflict do nothing returning id into v_payment;

  if v_payment is null then   -- webhook redelivery, or the callback got here first
    return order_summary(p_order_id) || '{"replay": true}';
  end if;

  if v_order.status = 'CONFIRMED' then
    update payments set status = 'EXTRA_PAYMENT' where id = v_payment;
    update registration_orders set attention_reason = concat_ws('; ', attention_reason, 'Paid twice: refund ' || p_reference)
    where id = p_order_id;
    return order_summary(p_order_id) || '{"replay": false}';
  end if;

  if p_amount_paise <> v_order.total_amount_paise then
    update payments set status = 'AMOUNT_MISMATCH' where id = v_payment;
    update registration_orders set attention_reason = concat_ws('; ', attention_reason,
      format('Amount mismatch on %s: got %s, expected %s paise', p_reference, p_amount_paise, v_order.total_amount_paise))
    where id = p_order_id;
    return order_summary(p_order_id) || '{"replay": false}';
  end if;

  -- Money arrived after the order expired. Take the runners back unless the same
  -- person has been registered through another order meanwhile.
  if v_order.status in ('EXPIRED','REJECTED') then
    for v_runner in select id, full_name from participants
                    where order_id = p_order_id and state = 'RELEASED' order by lower(full_name), dob, category_id
    loop
      begin
        update participants set state = 'HELD' where id = v_runner.id;
      exception when unique_violation then
        update participants set state = 'DUPLICATE' where id = v_runner.id;
        v_attention := v_attention || ('Already registered elsewhere, refund fee: ' || v_runner.full_name);
      end;
    end loop;
  end if;

  update registration_orders
  set status = 'CONFIRMED', confirmed_at = clock_timestamp(), reviewed_by = coalesce(p_actor, reviewed_by)
  where id = p_order_id;
  update participants set state = 'CONFIRMED' where order_id = p_order_id and state = 'HELD';

  if allocate_bibs(p_order_id) > 0 then
    v_attention := v_attention || 'Bibs ran out: add bibs, then use Retry bibs'::text;
  end if;
  perform reserve_tshirts(p_order_id);   -- last, so the six hot stock rows are locked only briefly

  if cardinality(v_attention) > 0 then
    update registration_orders set attention_reason = array_to_string(v_attention, '; ') where id = p_order_id;
  end if;

  if exists (select 1 from participants where order_id = p_order_id and state = 'CONFIRMED') then
    insert into notifications (order_id) values (p_order_id) on conflict do nothing;
  end if;
  return order_summary(p_order_id) || '{"replay": false}';
end $$;

-- Razorpay webhook / callback entry point. Returns null for orders that are not
-- ours (the same Razorpay account may serve other sites).
create function confirm_razorpay_payment(p_razorpay_order_id text, p_payment_id text, p_amount_paise integer)
returns jsonb language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from registration_orders where razorpay_order_id = p_razorpay_order_id;
  if v_id is null then return null; end if;
  return settle_order(v_id, 'RAZORPAY', p_payment_id, p_amount_paise);
end $$;

create function approve_neft_order(p_order_id uuid, p_utr text, p_amount_paise integer, p_admin text)
returns jsonb language plpgsql set search_path = public as $$
declare v_order registration_orders;
begin
  select * into v_order from registration_orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.status <> 'AWAITING_BANK_APPROVAL' then raise exception 'ORDER_NOT_AWAITING_APPROVAL'; end if;
  -- Unlike a webhook, a human can fix these, so refuse instead of recording them.
  if p_amount_paise <> v_order.total_amount_paise then raise exception 'AMOUNT_MISMATCH'; end if;
  if exists (select 1 from payments where bank_reference = p_utr) then raise exception 'UTR_ALREADY_USED'; end if;
  return settle_order(p_order_id, 'NEFT', p_utr, p_amount_paise, p_admin);
end $$;

create function reject_neft_order(p_order_id uuid, p_note text, p_admin text)
returns jsonb language plpgsql set search_path = public as $$
begin
  update registration_orders set status = 'REJECTED', reviewed_by = p_admin, review_note = p_note
  where id = p_order_id and status = 'AWAITING_BANK_APPROVAL';
  if not found then raise exception 'ORDER_NOT_AWAITING_APPROVAL'; end if;
  update participants set state = 'RELEASED' where order_id = p_order_id and state = 'HELD';
  return order_summary(p_order_id);
end $$;

-- After adding rows to bib_inventory: serve a paid order that missed out.
create function retry_bibs(p_order_id uuid) returns integer
language plpgsql set search_path = public as $$
declare v_missing integer;
begin
  perform 1 from registration_orders where id = p_order_id and status = 'CONFIRMED' for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  v_missing := allocate_bibs(p_order_id);
  if v_missing = 0 then
    update registration_orders set attention_reason = null
    where id = p_order_id and attention_reason = 'Bibs ran out: add bibs, then use Retry bibs';
  end if;
  return v_missing;
end $$;

-- Vendor delivery or damage count. Extra stock goes to flagged runners first.
create function set_tshirt_stock(p_size shirt_size, p_total integer, p_damaged integer) returns integer
language plpgsql set search_path = public as $$
begin
  perform 1 from tshirt_inventory order by size for update;
  update tshirt_inventory set total_ordered = p_total, damaged_or_buffer = p_damaged where size = p_size;
  return reserve_tshirts(null);
end $$;

-- Organizer agrees a new size with a SIZE_SWAP_REQUIRED runner before the expo.
create function resolve_size_swap(p_participant_id uuid, p_new_size shirt_size) returns void
language plpgsql set search_path = public as $$
begin
  perform 1 from participants where id = p_participant_id and tshirt_status = 'SIZE_SWAP_REQUIRED' for update;
  if not found then raise exception 'NOT_AWAITING_SIZE_SWAP'; end if;
  update tshirt_inventory set reserved_count = reserved_count + 1
  where size = p_new_size
    and total_ordered - damaged_or_buffer - distributed_count - (reserved_count - fulfilled_count) > 0;
  if not found then raise exception 'TSHIRT_OUT_OF_STOCK'; end if;
  update participants set tshirt_size = p_new_size, tshirt_status = 'RESERVED' where id = p_participant_id;
end $$;

-- Applies a batch of expo handovers, possibly recorded offline hours ago.
-- Each: {client_event_id, participant_id, action, bib_handed, tshirt_size, handed_over_at}
-- Outcomes: APPLIED | CONFLICT (already collected) | REPLAY | NOT_ELIGIBLE
-- A shirt that physically left the counter is always counted, even if the books
-- say the size is finished; the dashboard then shows the negative balance.
create function record_kit_handovers(p_events jsonb, p_volunteer_id uuid) returns jsonb
language plpgsql set search_path = public as $$
declare
  e record;
  v participants;
  v_bib boolean;
  v_shirt shirt_size;
  v_conflict boolean;
  v_out jsonb := '[]';
  v_outcome text;
begin
  perform 1 from participants
  where id in (select (j->>'participant_id')::uuid from jsonb_array_elements(p_events) j) order by id for update;
  perform 1 from tshirt_inventory order by size for update;

  for e in
    select (j->>'client_event_id')::uuid as event_id, (j->>'participant_id')::uuid as participant_id,
           coalesce(j->>'action', 'HANDOVER') as action, coalesce((j->>'bib_handed')::boolean, false) as bib,
           (j->>'tshirt_size')::shirt_size as size,
           least(coalesce((j->>'handed_over_at')::timestamptz, now()), now()) as at
    from jsonb_array_elements(p_events) with ordinality t(j, ord) order by ord
  loop
    select * into v from participants where id = e.participant_id;
    if exists (select 1 from kit_handover_logs where client_event_id = e.event_id) then
      v_outcome := 'REPLAY';
    elsif v.id is null or v.state <> 'CONFIRMED' then
      v_outcome := 'NOT_ELIGIBLE';
    else
      v_bib := false; v_shirt := null; v_conflict := false;

      if e.bib then
        if v.bib_collected_at is null and v.bib_number is not null then v_bib := true; else v_conflict := true; end if;
      end if;

      if e.size is not null then
        if e.action = 'EXCHANGE' and v.tshirt_collected_at is not null then
          -- Runner came back: the old shirt returns to the pile.
          v_shirt := e.size;
          update tshirt_inventory set distributed_count = distributed_count - 1 where size = v.distributed_size;
          update tshirt_inventory set distributed_count = distributed_count + 1 where size = e.size;
        elsif v.tshirt_collected_at is null then
          v_shirt := e.size;
          update tshirt_inventory set distributed_count = distributed_count + 1 where size = e.size;
          if v.tshirt_status = 'RESERVED' then
            update tshirt_inventory set fulfilled_count = fulfilled_count + 1 where size = v.tshirt_size;
          end if;
        else
          v_conflict := true;
        end if;
      end if;

      update participants set
        bib_collected_at    = case when v_bib then e.at else bib_collected_at end,
        tshirt_collected_at = case when v_shirt is not null then coalesce(tshirt_collected_at, e.at) else tshirt_collected_at end,
        distributed_size    = coalesce(v_shirt, distributed_size),
        tshirt_status       = case when v_shirt is null then tshirt_status
                                   when v_shirt = tshirt_size then 'DISTRIBUTED'::tshirt_status
                                   else 'SWAPPED'::tshirt_status end
      -- A conflict changes nothing but still bumps updated_at, so every phone re-reads the truth.
      where id = v.id and (v_bib or v_shirt is not null or v_conflict);

      insert into kit_handover_logs (client_event_id, participant_id, volunteer_id, action, bib_handed,
        registered_size, distributed_size, requested_size, is_size_swap, is_conflict, handed_over_at)
      values (e.event_id, v.id, p_volunteer_id, e.action, v_bib, v.tshirt_size, v_shirt, e.size,
              coalesce(v_shirt <> v.tshirt_size, false), v_conflict, e.at);
      v_outcome := case when v_conflict then 'CONFLICT' else 'APPLIED' end;
    end if;
    v_out := v_out || jsonb_build_object('client_event_id', e.event_id, 'participant_id', e.participant_id, 'outcome', v_outcome);
  end loop;
  return v_out;
end $$;

-- Creates bibs <prefix><from>..<prefix><to>, zero-padded to 4 digits. Re-runnable.
create function add_bibs(p_category_code text, p_prefix text, p_from integer, p_to integer) returns integer
language plpgsql set search_path = public as $$
declare v_n integer;
begin
  insert into bib_inventory (bib_number, category_id, seq)
  select p_prefix || lpad(n::text, 4, '0'), c.id, n
  from race_categories c, generate_series(p_from, p_to) n where c.code = p_category_code
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ------------------------------------------------------------- lockdown ------
do $$
declare t text; f text;
begin
  for t in select unnest(array['event_settings','race_categories','institutions','registration_orders','payments',
    'bib_inventory','participants','tshirt_inventory','volunteers','kit_handover_logs','expenses','notifications','admin_users'])
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;

  -- These roles exist on Supabase, not on a plain local Postgres.
  if exists (select 1 from pg_roles where rolname = 'anon') then
    for t in select unnest(array['event_settings','race_categories','institutions','registration_orders','payments',
      'bib_inventory','participants','tshirt_inventory','volunteers','kit_handover_logs','expenses','notifications','admin_users',
      'tshirt_reconciliation','ledger_summary'])
    loop
      execute format('revoke all on public.%I from anon, authenticated', t);
    end loop;
    -- Supabase exposes public functions as /rest/v1/rpc/*; nobody may call these but the API.
    for f in select p.oid::regprocedure::text from pg_proc p
             where p.pronamespace = 'public'::regnamespace and p.proname in (
               'order_summary','parse_runners','find_registered_runners','create_registration_order','allocate_bibs','reserve_tshirts',
               'settle_order','confirm_razorpay_payment','approve_neft_order','reject_neft_order','retry_bibs',
               'set_tshirt_stock','resolve_size_swap','record_kit_handovers','add_bibs','touch_updated_at')
    loop
      execute format('revoke all on function %s from public, anon, authenticated', f);
      execute format('grant execute on function %s to service_role', f);
    end loop;
  end if;

  -- Private buckets: receipts are opened through short-lived signed URLs.
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('receipts', 'receipts', false, 5242880, array['image/jpeg','image/png','image/webp','application/pdf'])
    on conflict (id) do nothing;
  end if;
end $$;

commit;
