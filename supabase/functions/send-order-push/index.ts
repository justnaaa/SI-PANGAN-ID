// Supabase Edge Function: send-order-push
// Mengirim Web Push Notification (muncul sebagai notifikasi bubble di layar kunci HP)
// Secrets yang wajib diset di Supabase:
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mis. mailto:admin@si-panganid.vercel.app)
//   (SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY otomatis tersedia di Edge Function)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY') || '';
        const vapidPrivate = Deno.env.get('VAPID_PRIVATE_KEY') || '';
        const vapidSubject = Deno.env.get('VAPID_SUBJECT') || 'mailto:sipangan.rt13@yosomulyo.id';
        const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
        const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

        if (!vapidPublic || !vapidPrivate || !supabaseUrl || !serviceRoleKey) {
            return new Response(JSON.stringify({ ok: false, error: 'Missing VAPID or Supabase server env secrets' }), {
                status: 500,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);

        const body = await req.json();
        const targetSid = String(body?.targetSid || '').trim();
        const title = String(body?.title || 'SI-PANGAN ID').slice(0, 120);
        const message = String(body?.body || 'Ada pembaruan pesanan pangan warga.').slice(0, 240);
        const url = String(body?.url || '/#tab-orders');
        const tag = String(body?.tag || 'sipangan-order');

        if (!targetSid) {
            return new Response(JSON.stringify({ ok: false, error: 'targetSid is required' }), {
                status: 400,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        const admin = createClient(supabaseUrl, serviceRoleKey);
        const { data: subs, error: qErr } = await admin
            .from('push_subscriptions')
            .select('endpoint, subscription')
            .eq('sid', targetSid);

        if (qErr) {
            return new Response(JSON.stringify({ ok: false, error: qErr.message }), {
                status: 500,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        const payload = JSON.stringify({ title, body: message, url, tag });
        const expiredEndpoints: string[] = [];
        let sentCount = 0;

        await Promise.all((subs || []).map(async (row) => {
            try {
                await webpush.sendNotification(row.subscription, payload, { TTL: 86400, urgency: 'high' });
                sentCount++;
            } catch (err: any) {
                const code = err?.statusCode;
                if (code === 404 || code === 410) {
                    expiredEndpoints.push(row.endpoint);
                } else {
                    console.warn('[WebPush] Gagal kirim ke endpoint:', code || err?.message);
                }
            }
        }));

        if (expiredEndpoints.length > 0) {
            await admin.from('push_subscriptions').delete().in('endpoint', expiredEndpoints);
        }

        return new Response(JSON.stringify({
            ok: true,
            targetSid,
            sent: sentCount,
            cleaned: expiredEndpoints.length
        }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
    } catch (err: any) {
        return new Response(JSON.stringify({ ok: false, error: err?.message || 'Unexpected error' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
    }
});
