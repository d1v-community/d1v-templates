-- Users table
create table if not exists users (
  id text primary key,
  username text not null,
  display_name text,
  email text,
  avatar_url text,
  created_at timestamp not null default now(),
  updated_at timestamp not null default now()
);

-- Email verification codes
create table if not exists verification_codes (
  id text primary key,
  email text not null,
  code text not null,
  purpose text not null default 'login',
  expires_at timestamp not null,
  used text not null default 'false',
  created_at timestamp not null default now()
);
create index if not exists verification_codes_email_idx on verification_codes(email);
create index if not exists verification_codes_email_purpose_idx on verification_codes(email, purpose);

-- Payment checkout requests
create table if not exists payment_checkout_requests (
  id text primary key,
  app_user_id text not null references users(id),
  external_buyer_user_id text not null,
  product_id text not null,
  checkout_status text not null,
  payment_link_url text,
  success_url text not null,
  cancel_url text not null,
  last_transaction_id text,
  last_error text,
  created_at timestamp not null default now(),
  updated_at timestamp not null default now()
);

-- Payment webhook events
create table if not exists payment_webhook_events (
  id text primary key,
  event_type text not null,
  transaction_id text,
  signature text,
  payload_json text not null,
  processing_status text not null,
  error_message text,
  created_at timestamp not null default now(),
  updated_at timestamp not null default now()
);

-- Payment entitlements
create table if not exists payment_entitlements (
  id text primary key,
  app_user_id text not null references users(id),
  product_id text not null,
  entitlement_status text not null,
  access_label text not null,
  source text not null,
  last_transaction_id text,
  created_at timestamp not null default now(),
  updated_at timestamp not null default now()
);

-- Payment fulfillment records
create table if not exists payment_fulfillments (
  id text primary key,
  app_user_id text not null references users(id),
  product_id text not null,
  transaction_id text not null,
  business_entity text not null,
  business_record_id text not null,
  fulfillment_status text not null,
  fulfillment_source text not null,
  summary_label text not null,
  created_at timestamp not null default now(),
  updated_at timestamp not null default now()
);

-- Workspaces
create table if not exists assistant_workspaces (
  id text primary key,
  owner_user_id text not null references users(id),
  name text not null,
  plan_name text not null,
  status text not null,
  seat_summary text not null,
  created_at timestamp not null default now(),
  updated_at timestamp not null default now()
);

-- Threads
create table if not exists assistant_threads (
  id text primary key,
  workspace_id text not null,
  subject text not null,
  channel text not null,
  queue_state text not null,
  owner_label text not null,
  created_at timestamp not null default now(),
  updated_at timestamp not null default now()
);

-- Credit ledger
create table if not exists credit_ledger_entries (
  id text primary key,
  workspace_id text not null,
  entry_type text not null,
  balance_label text not null,
  note text not null,
  created_at timestamp not null default now(),
  updated_at timestamp not null default now()
);

-- Sign in with d1v: idempotent so it also upgrades databases created before this column existed
alter table users add column if not exists d1v_sub text;
create unique index if not exists users_d1v_sub_idx on users(d1v_sub);

-- Test-mode orders: livemode = false when the Payment Hub routed the payment to Stripe test mode
alter table payment_entitlements add column if not exists livemode boolean not null default true;

alter table payment_fulfillments add column if not exists livemode boolean not null default true;
