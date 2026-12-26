-- Twiggy Genie Core Persistent Schema for Supabase / PostgreSQL
-- Apply via Supabase SQL Editor or `supabase db push`
-- Extends existing `public.profiles` created in 0000_profile_signup_setup.sql

-- 1. Extend profiles with delivery address & coordinates
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS delivery_address text,
  ADD COLUMN IF NOT EXISTS delivery_lat double precision,
  ADD COLUMN IF NOT EXISTS delivery_lng double precision;

-- 2. Persistent user-owned carts
CREATE TABLE IF NOT EXISTS public.carts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  delivery_address text,
  delivery_lat double precision,
  delivery_lng double precision,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL,
  dish_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, dish_id)
);

-- 3. Single-use, expiring, user-bound order previews
CREATE TABLE IF NOT EXISTS public.order_previews (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  items_json jsonb NOT NULL,
  restaurant_ids jsonb NOT NULL,
  restaurant_names jsonb NOT NULL,
  subtotal_rupees integer NOT NULL CHECK (subtotal_rupees >= 0),
  delivery_fee_rupees integer NOT NULL CHECK (delivery_fee_rupees >= 0),
  taxes_rupees integer NOT NULL CHECK (taxes_rupees >= 0),
  total_rupees integer NOT NULL CHECK (total_rupees >= 0),
  eta_minutes integer NOT NULL CHECK (eta_minutes > 0),
  prep_minutes integer NOT NULL CHECK (prep_minutes >= 0),
  travel_minutes integer NOT NULL CHECK (travel_minutes >= 0),
  distance_km double precision NOT NULL CHECK (distance_km >= 0),
  dietary_warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  requires_renewed_confirmation boolean NOT NULL DEFAULT false,
  delivery_address text NOT NULL,
  delivery_lat double precision NOT NULL,
  delivery_lng double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

-- 4. Persistent orders
CREATE TABLE IF NOT EXISTS public.orders (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  preview_id text NOT NULL UNIQUE REFERENCES public.order_previews(id),
  status text NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  items_json jsonb NOT NULL,
  restaurant_ids jsonb NOT NULL,
  restaurant_names jsonb NOT NULL,
  subtotal_rupees integer NOT NULL,
  delivery_fee_rupees integer NOT NULL,
  taxes_rupees integer NOT NULL,
  total_rupees integer NOT NULL,
  eta_minutes integer NOT NULL,
  prep_minutes integer NOT NULL,
  travel_minutes integer NOT NULL,
  distance_km double precision NOT NULL,
  delivery_address text NOT NULL,
  delivery_lat double precision NOT NULL,
  delivery_lng double precision NOT NULL,
  dietary_warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  cancel_reason text,
  group_id text
);

-- 5. Separate persistent AI conversations per user
CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  previous_interaction_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.conversation_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  tool_calls_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  preview_json jsonb,
  order_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 6. Revocable hashed MCP OAuth personal tokens
CREATE TABLE IF NOT EXISTS public.oauth_tokens (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label text NOT NULL,
  scopes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

-- Row Level Security (strict user isolation)
ALTER TABLE public.carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_tokens ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own cart" ON public.carts
  FOR ALL TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Users manage own cart items" ON public.cart_items
  FOR ALL TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Users read own previews" ON public.order_previews
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

CREATE POLICY "Users insert own previews" ON public.order_previews
  FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Users read own orders" ON public.orders
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

CREATE POLICY "Users manage own conversations" ON public.conversations
  FOR ALL TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Users manage own conversation messages" ON public.conversation_messages
  FOR ALL TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Users manage own oauth tokens" ON public.oauth_tokens
  FOR ALL TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.carts, public.cart_items, public.conversations, public.conversation_messages, public.oauth_tokens TO authenticated;
GRANT SELECT, INSERT ON public.order_previews TO authenticated;
GRANT SELECT ON public.orders TO authenticated;
GRANT ALL ON public.carts, public.cart_items, public.order_previews, public.orders, public.conversations, public.conversation_messages, public.oauth_tokens TO service_role;
