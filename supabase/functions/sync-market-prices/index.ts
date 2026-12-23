// Supabase Edge Function: sync-market-prices
// Mengambil harga pangan harian wilayah Lampung (Bapanas / impor JSON) dan menyimpannya ke public.harga_pasar_harian.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'
};

const COMMODITY_MAP: Array<[RegExp, string]> = [
    [/beras\s*(premium|medium)?/i, 'Beras Premium Lokal (Ciherang/IR64)'],
    [/cabai\s*rawit/i, 'Cabai Rawit Merah (Pekarangan KWT)'],
    [/telur\s*ayam/i, 'Telur Ayam Pekarangan (Ternak Warga RT 13)'],
    [/ikan\s*lele/i, 'Ikan Lele Segar (Bioflok Kolam RT 13)'],
    [/ikan\s*nila/i, 'Ikan Nila Air Tawar (Kolam Pekarangan RT 13)'],
    [/kangkung/i, 'Sayur Kangkung (KWT Pekarangan)'],
    [/bayam/i, 'Sayur Bayam Hijau (KWT Pekarangan)'],
    [/sawi|caisim/i, 'Sawi Hijau / Caisim (KWT Pekarangan)'],
    [/daun\s*bawang/i, 'Daun Bawang Segar (KWT Pekarangan)']
];

function mapCommodityKey(rawName: string): string | null {
    const s = String(rawName || '').trim();
    for (const [re, key] of COMMODITY_MAP) {
        if (re.test(s)) return key;
    }
    return null;
}

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
        const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
        if (!supabaseUrl || !serviceRoleKey) {
            return new Response(JSON.stringify({ ok: false, error: 'Missing Supabase server env' }), {
                status: 500,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        const admin = createClient(supabaseUrl, serviceRoleKey);
        const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
        const todayIso = new Date().toISOString().slice(0, 10);
        const rowsToUpsert: Array<Record<string, unknown>> = [];

        // Mode 1: Impor langsung array harga resmi (mis. dari CSV/JSON PIHPS atau Bapanas)
        if (Array.isArray(body?.rows) && body.rows.length > 0) {
            for (const item of body.rows) {
                const key = item.commodity_key || mapCommodityKey(item.commodity || item.name || '');
                const price = Number(item.market_price ?? item.price ?? 0);
                if (!key || !Number.isFinite(price) || price <= 0) continue;
                rowsToUpsert.push({
                    commodity_key: key,
                    price_date: String(item.price_date || item.date || todayIso).slice(0, 10),
                    market_price: Math.round(price),
                    pengepul_price: Math.round(Number(item.pengepul_price || 0)),
                    region: String(item.region || 'Kota Metro, Lampung'),
                    source: String(item.source || 'PIHPS / Bapanas Import'),
                    updated_at: new Date().toISOString()
                });
            }
        } else {
            // Mode 2: Coba tarik otomatis dari endpoint publik Panel Harga Bapanas (Lampung province_id=18)
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 10000);
            try {
                const resp = await fetch(
                    'https://api-panelhargav2.badanpangan.go.id/api/front/harga-pangan-informasi?province_id=18&level_harga_id=3',
                    {
                        signal: controller.signal,
                        headers: {
                            'Accept': 'application/json',
                            'User-Agent': 'SI-PANGAN-ID/1.0'
                        }
                    }
                );
                if (resp.ok) {
                    const json = await resp.json();
                    const list = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
                    for (const entry of list) {
                        const key = mapCommodityKey(entry?.name || entry?.nama_komoditas || '');
                        const price = Number(entry?.today || entry?.harga || entry?.price || 0);
                        if (!key || !Number.isFinite(price) || price <= 0) continue;
                        rowsToUpsert.push({
                            commodity_key: key,
                            price_date: todayIso,
                            market_price: Math.round(price),
                            region: 'Provinsi Lampung (Bapanas)',
                            source: 'Panel Harga Bapanas Live',
                            updated_at: new Date().toISOString()
                        });
                    }
                }
            } catch (_fetchErr) {
                // Endpoint Bapanas timeout/tidak merespons: kembalikan status informatif tanpa crash
            } finally {
                clearTimeout(timer);
            }
        }

        if (rowsToUpsert.length > 0) {
            const { error } = await admin
                .from('harga_pasar_harian')
                .upsert(rowsToUpsert, { onConflict: 'commodity_key,price_date' });
            if (error) throw error;
        }

        return new Response(JSON.stringify({
            ok: true,
            upserted: rowsToUpsert.length,
            message: rowsToUpsert.length > 0
                ? `${rowsToUpsert.length} harga pasar harian berhasil disimpan.`
                : 'Sumber live Bapanas tidak merespons (timeout); cache harga terakhir di database tetap aman.'
        }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unexpected error';
        return new Response(JSON.stringify({ ok: false, error: msg }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
    }
});
