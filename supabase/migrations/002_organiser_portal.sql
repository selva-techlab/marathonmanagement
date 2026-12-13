-- ============================================================================
-- 002: organiser portal
-- Run after schema.sql. A new project runs schema.sql, this file, then seed.sql.
-- Safe on a database that already holds registrations: nothing is deleted.
--
-- Aadhaar: the API encrypts the number (AES-256-GCM) before it gets here, so this
-- database never sees it. `aadhaar` is the ciphertext, which differs every time,
-- so uniqueness is enforced on `aadhaar_hash`, a keyed fingerprint.
-- ============================================================================
begin;

-- ------------------------------------------------- T-shirt sizes are a list ---
-- They were a fixed enum. Organisers can now add sizes (for example kids' sizes).
drop view tshirt_reconciliation;
alter table participants      alter column tshirt_size type text, alter column distributed_size type text;
alter table kit_handover_logs alter column registered_size type text, alter column distributed_size type text,
                              alter column requested_size type text;
alter table tshirt_inventory  alter column size type text;
drop type shirt_size cascade;   -- also drops the functions that took it; recreated below
create domain shirt_size as text check (value ~ '^[A-Z0-9][A-Z0-9 /-]{0,11}$');

alter table tshirt_inventory
  add column active boolean not null default true,
  add column sort_order integer not null default 100;
update tshirt_inventory set sort_order = coalesce(array_position(array['XS','S','M','L','XL','XXL'], size), 100);

create view tshirt_reconciliation with (security_invoker = true) as
select t.*, t.available < coalesce((select low_stock_threshold from event_settings), 0) as is_low,
  t.reserved_count + t.swap_required as demand   -- everyone who registered and paid for this size
from (
  select
    i.size, i.active, i.sort_order, i.total_ordered, i.reserved_count, i.distributed_count, i.damaged_or_buffer,
    i.reserved_count - i.fulfilled_count                          as awaiting_pickup,
    i.distributed_count - i.reserved_count                        as distributed_vs_reserved,
    i.distributed_count - i.fulfilled_count                       as net_swaps,
    i.total_ordered - i.damaged_or_buffer - i.distributed_count   as physical_remaining,
    i.total_ordered - i.damaged_or_buffer - i.distributed_count
      - (i.reserved_count - i.fulfilled_count)                    as available,
    (select count(*)::int from participants p
      where p.tshirt_status = 'SIZE_SWAP_REQUIRED' and p.tshirt_size = i.size) as swap_required
  from tshirt_inventory i
) t;

-- ---------------------------------------------------------------- settings ---
alter table event_settings
  add column registration_opens  date,   -- null = no limit; both days are included, Indian time
  add column registration_closes date,
  add column aadhaar_key_check   text,   -- lets the API refuse to start with the wrong key
  add check (registration_closes >= registration_opens);

create function registration_is_open() returns boolean language sql stable set search_path = public as $$
  select coalesce((select registration_open
    and (now() at time zone 'Asia/Kolkata')::date >= coalesce(registration_opens, '-infinity')
    and (now() at time zone 'Asia/Kolkata')::date <= coalesce(registration_closes, 'infinity')
    from event_settings where id = 1), false)
$$;

-- ------------------------------------------------------------ institutions ---
alter table institutions drop constraint institutions_kind_check;
alter table institutions add constraint institutions_kind_check
  check (kind in ('SCHOOL','COLLEGE','CORPORATE','RUNNING_CLUB','OTHER'));

-- ------------------------------------------------------------ participants ---
create sequence registration_no_seq start 10001;
alter table participants
  add column registration_no     text not null unique default ('REG' || nextval('registration_no_seq')),
  add column aadhaar             text,   -- ciphertext; null only on rows older than this migration
  add column aadhaar_hash        text,
  add column blood_group         text check (blood_group in ('A+','A-','B+','B-','AB+','AB-','O+','O-','UNKNOWN')),
  add column emergency_name      text,
  add column emergency_phone     text check (emergency_phone ~ '^[6-9][0-9]{9}$'),
  add column institution_id      uuid references institutions(id),
  add column registration_source text not null default 'public' check (registration_source in ('public','bulk')),
  add column group_id            uuid,   -- shared by family members registered together
  add check (num_nonnulls(aadhaar, aadhaar_hash) in (0, 2));

-- One live registration per Aadhaar number. Partial, so an abandoned payment or a
-- rejected invoice does not lock that person out for good. There is deliberately
-- no unique rule on phone, and no longer one on name + birth date.
create unique index participants_aadhaar_unique on participants (aadhaar_hash) where state in ('HELD','CONFIRMED');
drop index participants_no_duplicate_runner;
create index participants_last4_idx on participants (aadhaar_last4);
create index participants_phone_idx on participants (phone);
create index participants_institution_idx on participants (institution_id) where institution_id is not null;

update participants p set
  institution_id = o.institution_id,
  registration_source = case when o.order_type = 'INSTITUTION' then 'bulk' else 'public' end,
  group_id = case when o.order_type = 'GROUP' then o.id end
from registration_orders o where o.id = p.order_id;

-- ------------------------------------------------------ orders and payments ---
alter table registration_orders
  add column consent_at timestamptz,
  drop constraint registration_orders_payment_method_check,
  drop constraint registration_orders_check;
alter table registration_orders
  add constraint registration_orders_payment_method_check check (payment_method in ('RAZORPAY','NEFT','OFFLINE','FREE')),
  add constraint registration_orders_bulk_check check (payment_method = 'RAZORPAY' or order_type = 'INSTITUTION');
alter table payments drop constraint payments_provider_check, drop constraint payments_amount_paise_check;
alter table payments
  add constraint payments_provider_check check (provider in ('RAZORPAY','NEFT','OFFLINE','FREE')),
  add constraint payments_amount_paise_check check (amount_paise > 0 or provider = 'FREE');

-- ---------------------------------------------------------------- expenses ---
alter table expenses add column paid_by text not null default '';
alter table expenses drop constraint expenses_category_check;
alter table expenses add constraint expenses_category_check check (category in
  ('TSHIRTS','MEDALS','BIBS','HYDRATION','MEDICAL','PERMITS','MARKETING','VENUE','TIMING_VENDOR','PRINTING','OTHER','SPONSOR'));

-- -------------------------------------------------------------- organisers ---
alter table admin_users rename to organisers;
alter table organisers
  add column full_name text not null default '',
  add column role      text not null default 'ADMIN' check (role in ('ADMIN','VOLUNTEER')),
  add column active    boolean not null default true,
  add column added_by  text;
create unique index organisers_email_unique on organisers (lower(email));

-- Sessions live here, not in the browser: the cookie holds a random token and
-- this table only its hash, so access can be cut off at once.
create table organiser_sessions (
  token_hash text primary key,
  user_id    uuid not null references organisers(user_id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index organiser_sessions_user_idx on organiser_sessions (user_id);

-- -------------------------------------------------------------- audit log ----
create table audit_logs (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  actor     text not null,
  action    text not null,      -- EDIT_PARTICIPANT, DOWNLOAD, BULK_IMPORT, ...
  entity_id text,
  detail    jsonb not null default '{}'
);
create index audit_logs_at_idx on audit_logs (at desc);
create index audit_logs_entity_idx on audit_logs (entity_id) where entity_id is not null;
create function audit_is_append_only() returns trigger language plpgsql as $$
begin raise exception 'audit_logs is append-only'; end $$;
create trigger append_only before update or delete on audit_logs for each row execute function audit_is_append_only();

-- ------------------------------------------------------------- route maps ----
create table routes (
  category_id smallint primary key references race_categories(id) on delete cascade,
  map_path    text,               -- object in the private "routes" bucket
  maps_url    text,               -- Google Maps link
  published   boolean not null default false,
  updated_at  timestamptz not null default now()
);
create table route_points (
  id          uuid primary key default gen_random_uuid(),
  category_id smallint not null references routes(category_id) on delete cascade,
  kind        text not null check (kind in ('WATER','AID','MEDICAL')),
  name        text not null check (length(trim(name)) > 0),
  km          numeric(5,2) not null check (km >= 0)
);
create index route_points_idx on route_points (category_id, km);

-- ------------------------------------------------------------- functions -----
drop function find_registered_runners(jsonb);

-- Which of these Aadhaar fingerprints belong to a finished registration (or an
-- invoice)? Unpaid checkouts are left out: create_registration_order handles them.
create function registered_aadhaar(p_hashes text[]) returns setof text
language sql stable set search_path = public as $$
  select p.aadhaar_hash from participants p join registration_orders o on o.id = p.order_id
  where p.aadhaar_hash = any(p_hashes) and p.state in ('HELD','CONFIRMED') and o.status <> 'PENDING_PAYMENT'
$$;

create function parse_runners(p_runners jsonb, p_default_phone text) returns table (
  "position" integer, full_name text, dob date, gender text, phone text, aadhaar text, aadhaar_hash text, aadhaar_last4 text,
  blood_group text, emergency_name text, emergency_phone text, category_code text, tshirt_size shirt_size)
language sql immutable set search_path = public as $$
  select r.ord::int, trim(r.j->>'full_name'), (r.j->>'dob')::date, r.j->>'gender',
         coalesce(nullif(r.j->>'phone', ''), p_default_phone),
         nullif(r.j->>'aadhaar', ''), nullif(r.j->>'aadhaar_hash', ''), nullif(r.j->>'aadhaar_last4', ''),
         nullif(r.j->>'blood_group', ''), nullif(r.j->>'emergency_name', ''), nullif(r.j->>'emergency_phone', ''),
         r.j->>'category_code', (r.j->>'tshirt_size')::shirt_size
  from jsonb_array_elements(p_runners) with ordinality r(j, ord)
$$;

create or replace function create_registration_order(p jsonb) returns jsonb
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
  v_inst_id   uuid := (p->>'institution_id')::uuid;
  v_problem   jsonb;
  v_stale     uuid;
begin
  select * into v_settings from event_settings where id = 1;

  select * into v_existing from registration_orders where idempotency_key = v_key;
  if not found then
    if v_settings.id is null or (v_type <> 'INSTITUTION' and not registration_is_open()) then
      raise exception 'REGISTRATION_CLOSED';
    end if;
    if (v_type = 'INDIVIDUAL' and v_count <> 1)
       or (v_type = 'GROUP' and v_count not between 2 and 15)
       or (v_type = 'INSTITUTION' and v_count not between 1 and 1000) then
      raise exception 'INVALID_PARTICIPANT_COUNT';
    end if;

    insert into registration_orders
      (order_type, status, payment_method, payer_name, payer_phone, payer_email,
       participant_count, idempotency_key, payload_hash, institution_id, consent_at)
    values
      (v_type,
       case when v_method = 'NEFT' then 'AWAITING_BANK_APPROVAL' else 'PENDING_PAYMENT' end::order_status,
       v_method, p->'payer'->>'name', v_phone, nullif(p->'payer'->>'email', ''),
       v_count, v_key, p->>'payload_hash', v_inst_id, now())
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

  if exists (select 1 from parse_runners(p->'participants', v_phone) r where r.aadhaar is null or r.aadhaar_hash is null) then
    raise exception 'AADHAAR_REQUIRED';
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

  select jsonb_agg(jsonb_build_object('size', w.tshirt_size, 'requested', w.n, 'available', greatest(coalesce(v.available, 0), 0)))
    into v_problem
  from (select r.tshirt_size, count(*) n from parse_runners(p->'participants', v_phone) r group by 1) w
  left join tshirt_reconciliation v on v.size = w.tshirt_size
  where v.size is null or not v.active or v.available < w.n;
  if v_problem is not null then
    raise exception 'TSHIRT_OUT_OF_STOCK' using detail = v_problem::text;
  end if;

  -- An abandoned checkout by the same payer, or one past its hold time, gives way.
  for v_stale in
    select distinct o.id
    from parse_runners(p->'participants', v_phone) r
    join participants x on x.aadhaar_hash = r.aadhaar_hash and x.state = 'HELD'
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
  where r.aadhaar_hash in (select registered_aadhaar(array(select h.aadhaar_hash from parse_runners(p->'participants', v_phone) h)));
  if v_problem is not null then
    raise exception 'DUPLICATE_AADHAAR' using detail = v_problem::text;
  end if;
  select jsonb_agg(distinct r.full_name) into v_problem
  from parse_runners(p->'participants', v_phone) r
  join participants x on x.aadhaar_hash = r.aadhaar_hash and x.state in ('HELD','CONFIRMED');
  if v_problem is not null then
    raise exception 'AADHAAR_IN_PROGRESS' using detail = v_problem::text;
  end if;

  begin
    -- Sorted by the unique key so two overlapping bulk uploads cannot deadlock.
    insert into participants
      (order_id, position, category_id, full_name, dob, gender, phone, aadhaar, aadhaar_hash, aadhaar_last4, blood_group,
       emergency_name, emergency_phone, tshirt_size, institution_id, registration_source, group_id)
    select v_order_id, r.position, c.id, r.full_name, r.dob, r.gender, r.phone, r.aadhaar, r.aadhaar_hash, r.aadhaar_last4, r.blood_group,
           r.emergency_name, r.emergency_phone, r.tshirt_size, v_inst_id,
           case when v_type = 'INSTITUTION' then 'bulk' else 'public' end, case when v_type = 'GROUP' then v_order_id end
    from parse_runners(p->'participants', v_phone) r join race_categories c on c.code = r.category_code
    order by r.aadhaar_hash;
  exception when unique_violation then
    raise exception 'DUPLICATE_AADHAAR' using detail = '[]';
  end;

  update registration_orders set
    total_amount_paise = case when v_method = 'FREE' then 0 else
      (select sum(c.fee_paise) from participants x join race_categories c on c.id = x.category_id where x.order_id = v_order_id) end
  where id = v_order_id;

  return order_summary(v_order_id) || '{"replay": false}';
end $$;

create or replace function settle_order(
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
          case when p_provider <> 'RAZORPAY' then p_reference end, p_amount_paise)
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

create function set_tshirt_stock(p_size shirt_size, p_total integer, p_damaged integer) returns integer
language plpgsql set search_path = public as $$
begin
  perform 1 from tshirt_inventory order by size for update;
  update tshirt_inventory set total_ordered = p_total, damaged_or_buffer = p_damaged where size = p_size;
  return reserve_tshirts(null);
end $$;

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

-- Bulk entries from the organiser portal. Invoice orders wait for approve_neft_order;
-- money already received and free entries are confirmed at once.
create function import_bulk_order(p jsonb, p_reference text, p_actor text) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_order  jsonb := create_registration_order(p);
  v_method text := p->>'payment_method';
  v_ref    text := coalesce(nullif(p_reference, ''), v_method || '-' || (v_order->>'order_code'));
begin
  if v_method in ('OFFLINE','FREE') and v_order->>'status' = 'PENDING_PAYMENT' then
    if exists (select 1 from payments where bank_reference = v_ref) then raise exception 'UTR_ALREADY_USED'; end if;
    v_order := v_order || (settle_order((v_order->>'id')::uuid, v_method, v_ref, (v_order->>'total_amount_paise')::int, p_actor) - 'replay');
  end if;
  return v_order;
end $$;

-- An organiser corrects one runner. p holds only the fields to change. Keeps bibs and
-- T-shirt reservations right and writes the audit entry. Aadhaar is logged masked.
create function edit_participant(p_id uuid, p jsonb, p_actor text) returns void
language plpgsql set search_path = public as $$
declare
  v_order   uuid;
  v         participants;
  v_cat     race_categories;
  v_old_cat text;
  v_size    text := p->>'tshirt_size';
  v_dob     date;
  v_log     jsonb := '{}';
  k         text;
begin
  select order_id into v_order from participants where id = p_id;
  perform 1 from registration_orders where id = v_order for update;
  select * into v from participants where id = p_id for update;
  if v.id is null or v.state not in ('HELD','CONFIRMED') then raise exception 'PARTICIPANT_NOT_EDITABLE'; end if;

  foreach k in array array['full_name','dob','gender','phone','blood_group','emergency_name','emergency_phone','tshirt_size'] loop
    if p ? k and (p->>k) is distinct from (to_jsonb(v)->>k) then
      v_log := v_log || jsonb_build_object(k, jsonb_build_array(to_jsonb(v)->>k, p->>k));
    end if;
  end loop;
  if p ? 'aadhaar_hash' and p->>'aadhaar_hash' is distinct from v.aadhaar_hash then
    v_log := v_log || jsonb_build_object('aadhaar', jsonb_build_array('XXXX-XXXX-' || coalesce(v.aadhaar_last4, '????'), 'XXXX-XXXX-' || (p->>'aadhaar_last4')));
  end if;

  select code into v_old_cat from race_categories where id = v.category_id;
  select * into v_cat from race_categories where code = coalesce(p->>'category_code', v_old_cat);
  v_dob := coalesce((p->>'dob')::date, v.dob);
  if v_cat.id is null or date_part('year', age((select event_date from event_settings), v_dob)) not between v_cat.min_age and v_cat.max_age then
    raise exception 'AGE_OR_CATEGORY_INVALID';
  end if;

  if v_cat.id <> v.category_id then
    v_log := v_log || jsonb_build_object('category', jsonb_build_array(v_old_cat, v_cat.code));
    -- An unpaid order already has a fixed price at the payment gateway.
    if v.state <> 'CONFIRMED' then raise exception 'CATEGORY_CHANGE_UNPAID'; end if;
    if v.bib_collected_at is not null then raise exception 'BIB_ALREADY_COLLECTED'; end if;
    if v.bib_number is not null then
      update participants set bib_number = null where id = p_id;
      update bib_inventory set status = 'AVAILABLE', participant_id = null, assigned_at = null where bib_number = v.bib_number;
    end if;
    update participants set category_id = v_cat.id where id = p_id;
    if allocate_bibs(v_order) > 0 then raise exception 'CATEGORY_SOLD_OUT'; end if;
  end if;

  if v_size is not null and v_size <> v.tshirt_size then
    if v.tshirt_collected_at is not null then raise exception 'TSHIRT_ALREADY_COLLECTED'; end if;
    if not exists (select 1 from tshirt_inventory where size = v_size) then raise exception 'TSHIRT_OUT_OF_STOCK'; end if;
    if v.state = 'CONFIRMED' then
      perform 1 from tshirt_inventory where size in (v_size, v.tshirt_size) order by size for update;
      update tshirt_inventory set reserved_count = reserved_count + 1
      where size = v_size and total_ordered - damaged_or_buffer - distributed_count - (reserved_count - fulfilled_count) > 0;
      if not found then raise exception 'TSHIRT_OUT_OF_STOCK'; end if;
      if v.tshirt_status = 'RESERVED' then
        update tshirt_inventory set reserved_count = reserved_count - 1 where size = v.tshirt_size;
      end if;
      update participants set tshirt_status = 'RESERVED' where id = p_id;
    end if;
  end if;

  begin
    update participants set
      full_name = coalesce(p->>'full_name', full_name), dob = v_dob, gender = coalesce(p->>'gender', gender),
      phone = coalesce(p->>'phone', phone), tshirt_size = coalesce(v_size, tshirt_size),
      blood_group = case when p ? 'blood_group' then nullif(p->>'blood_group', '') else blood_group end,
      emergency_name = coalesce(p->>'emergency_name', emergency_name), emergency_phone = coalesce(p->>'emergency_phone', emergency_phone),
      aadhaar = coalesce(p->>'aadhaar', aadhaar), aadhaar_hash = coalesce(p->>'aadhaar_hash', aadhaar_hash),
      aadhaar_last4 = coalesce(p->>'aadhaar_last4', aadhaar_last4)
    where id = p_id;
  exception when unique_violation then
    raise exception 'DUPLICATE_AADHAAR' using detail = '[]';
  end;
  if v_log <> '{}' then
    insert into audit_logs (actor, action, entity_id, detail) values (p_actor, 'EDIT_PARTICIPANT', v.registration_no, v_log);
  end if;
end $$;

-- More places in a category: continues its bib numbers (a new category needs a prefix).
create function add_places(p_code text, p_prefix text, p_count integer) returns integer
language plpgsql set search_path = public as $$
declare v_last integer; v_prefix text;
begin
  select b.seq, regexp_replace(b.bib_number, '[0-9]+$', '') into v_last, v_prefix
  from bib_inventory b join race_categories c on c.id = b.category_id where c.code = p_code order by b.seq desc limit 1;
  return add_bibs(p_code, coalesce(v_prefix, p_prefix), coalesce(v_last, 0) + 1, coalesce(v_last, 0) + p_count);
end $$;

-- ------------------------------------------------------------- lockdown ------
do $$
declare x text;
begin
  for x in select format('%I', c.relname) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' loop
    execute format('alter table public.%s enable row level security', x);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    for x in select format('%I', c.relname) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v') loop
      execute format('revoke all on public.%s from anon, authenticated', x);
    end loop;
    for x in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') loop
      execute format('revoke all on function %s from public, anon, authenticated', x);
      execute format('grant execute on function %s to service_role', x);
    end loop;
  end if;
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('routes', 'routes', false, 10485760, array['image/jpeg','image/png','image/webp','application/pdf'])
    on conflict (id) do nothing;
  end if;
end $$;

commit;
