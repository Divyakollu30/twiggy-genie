-- Twiggy Genie v2 Migration for Supabase / PostgreSQL
-- Upgrades order lifecycle to PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED (+ CANCELLED)
-- Adds order_events, user_preference_memory, and group ordering tables with RLS.

-- 1. Migrate existing order statuses and check constraint
UPDATE public.orders SET status = 'PLACED' WHERE lower(status) = 'confirmed';
UPDATE public.orders SET status = 'ACCEPTED' WHERE lower(status) = 'accepted';
UPDATE public.orders SET status = 'PREPARING' WHERE lower(status) = 'preparing';
UPDATE public.orders SET status = 'OUT_FOR_DELIVERY' WHERE lower(status) = 'out_for_delivery';
UPDATE public.orders SET status = 'DELIVERED' WHERE lower(status) = 'delivered';
UPDATE public.orders SET status = 'CANCELLED' WHERE lower(status) = 'cancelled';

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_status_check
  CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED'));

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS group_id text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_unique_group
  ON public.orders(group_id)
  WHERE group_id IS NOT NULL;

ALTER TABLE public.order_previews
  ADD COLUMN IF NOT EXISTS group_id text,
  ADD COLUMN IF NOT EXISTS snapshot_hash text,
  ADD COLUMN IF NOT EXISTS snapshot_json jsonb;

CREATE INDEX IF NOT EXISTS idx_previews_group ON public.order_previews(group_id);

-- 2. Real-time order status event log
CREATE TABLE IF NOT EXISTS public.order_events (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON public.order_events(order_id, created_at ASC);

-- 3. Persistent user preference memory
CREATE TABLE IF NOT EXISTS public.user_preference_memory (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  order_count integer NOT NULL DEFAULT 0,
  memory_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  user_overrides_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  cleared_before_ts timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_pref_memory_updated ON public.user_preference_memory(updated_at DESC);

-- 4. Group ordering tables
CREATE TABLE IF NOT EXISTS public.group_orders (
  id text PRIMARY KEY,
  name text NOT NULL,
  invite_code text NOT NULL UNIQUE,
  invite_expires_at timestamptz DEFAULT (now() + interval '24 hours'),
  organizer_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  city text NOT NULL,
  delivery_address text NOT NULL,
  delivery_lat double precision NOT NULL,
  delivery_lng double precision NOT NULL,
  budget_rupees integer,
  status text NOT NULL CHECK (status IN ('OPEN','LOCKED','ORDERED','CANCELLED')) DEFAULT 'OPEN',
  linked_order_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_group_orders_code ON public.group_orders(invite_code);
CREATE INDEX IF NOT EXISTS idx_group_orders_organizer ON public.group_orders(organizer_user_id);

CREATE TABLE IF NOT EXISTS public.group_order_members (
  group_id text NOT NULL REFERENCES public.group_orders(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('organizer','participant')) DEFAULT 'participant',
  diet_snapshot text,
  allergens_snapshot_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_group_order_members_user ON public.group_order_members(user_id);

CREATE TABLE IF NOT EXISTS public.group_order_items (
  id text PRIMARY KEY,
  group_id text NOT NULL REFERENCES public.group_orders(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL,
  dish_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, user_id, dish_id)
);
CREATE INDEX IF NOT EXISTS idx_group_order_items_group ON public.group_order_items(group_id);

-- 5. Row Level Security
ALTER TABLE public.order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preference_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_order_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_order_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own order events" ON public.order_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_events.order_id
        AND o.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY "Users manage own preference memory" ON public.user_preference_memory
  FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "Members read group orders" ON public.group_orders
  FOR SELECT TO authenticated
  USING (
    organizer_user_id = (SELECT auth.uid()) OR
    EXISTS (
      SELECT 1 FROM public.group_order_members m
      WHERE m.group_id = group_orders.id
        AND m.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY "Organizers manage own group orders" ON public.group_orders
  FOR ALL TO authenticated
  USING (organizer_user_id = (SELECT auth.uid()))
  WITH CHECK (organizer_user_id = (SELECT auth.uid()));

CREATE POLICY "Members read group membership" ON public.group_order_members
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.group_order_members m
      WHERE m.group_id = group_order_members.group_id
        AND m.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY "Users manage own group items" ON public.group_order_items
  FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

GRANT SELECT ON public.order_events TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_preference_memory, public.group_order_items TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.group_orders TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.group_order_members TO authenticated;
GRANT ALL ON public.order_events, public.user_preference_memory, public.group_orders, public.group_order_members, public.group_order_items TO service_role;
