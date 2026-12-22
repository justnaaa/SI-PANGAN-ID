-- =========================================================================
-- SI-PANGAN ID: MIGRASI WEB PUSH NOTIFICATION (Notifikasi Bubble HP Terkunci)
-- Jalankan file ini di Supabase SQL Editor (aman dijalankan ulang, tidak menghapus data lama).
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
    endpoint    text PRIMARY KEY,
    sid         text NOT NULL,
    role        text DEFAULT 'KONSUMEN',
    subscription jsonb NOT NULL,
    user_agent  text DEFAULT '',
    updated_at  timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_sid
    ON public.push_subscriptions (sid);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "app_full_access_push_subscriptions" ON public.push_subscriptions;
CREATE POLICY "app_full_access_push_subscriptions" ON public.push_subscriptions
    FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
