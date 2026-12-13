import type { SupabaseClient } from '@supabase/supabase-js'
import type { Sql } from './db'
import type { Env } from './env'
import type { Limiter } from './ratelimit'
import type { Vault } from './services/aadhaar'
import type { ConfigStore } from './services/config'
import type { Notifier } from './services/notifications'
import type { Razorpay } from './services/razorpay'

/** Everything a route needs, built once in app.ts. */
export interface Deps {
  env: Env
  sql: Sql
  supabase: SupabaseClient
  razorpay: Razorpay
  notifier: Notifier
  vault: Vault
  config: ConfigStore
  limit: Limiter
}
