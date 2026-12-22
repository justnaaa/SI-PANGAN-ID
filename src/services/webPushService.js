/**
 * @file src/services/webPushService.js
 * @description Layanan Web Push Notification (Notifikasi Bubble saat layar HP mati / aplikasi ditutup).
 *              Mengelola izin notifikasi browser, langganan PushManager (VAPID), penyimpanan endpoint ke
 *              tabel Supabase `push_subscriptions`, dan pemanggilan Edge Function `send-order-push`.
 */

export const VAPID_PUBLIC_KEY = 'BA0fmc1vCT2PBCVjQu-nR8YmkQMNTudE0W3K_lzlxIVs9lk28tEJEcaVwTbru60xhR6-smTweWrNjYJHOxWMmuk';

export function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

export function isWebPushSupported() {
    return (
        typeof window !== 'undefined' &&
        typeof navigator !== 'undefined' &&
        'Notification' in window &&
        'serviceWorker' in navigator &&
        'PushManager' in window
    );
}

export function initWebPushService() {
    async function saveSubscriptionToCloud(sub) {
        const client = window.supabaseClient;
        const sid = window.appState?.activeUserSid;
        if (!client || !sid || !sub || window.SIPANGAN_OFFLINE_MODE) return false;
        const subJson = typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
        if (!subJson || !subJson.endpoint) return false;
        try {
            const { error } = await client
                .from('push_subscriptions')
                .upsert({
                    endpoint: subJson.endpoint,
                    sid: sid,
                    role: window.appState?.activeRole || 'KONSUMEN',
                    subscription: subJson,
                    user_agent: (typeof navigator !== 'undefined' ? navigator.userAgent : '').slice(0, 220),
                    updated_at: new Date().toISOString()
                }, { onConflict: 'endpoint' });
            return !error;
        } catch (err) {
            console.warn('[WebPush] Gagal menyimpan langganan push:', err);
            return false;
        }
    }

    window.updateWebPushUiButton = function updateWebPushUiButton() {
        const btn = document.getElementById('headerPushNotifBtn');
        const label = document.getElementById('headerPushNotifLabel');
        const icon = document.getElementById('headerPushNotifIcon');
        if (!btn) return;

        if (!isWebPushSupported()) {
            btn.classList.add('hidden');
            return;
        }
        const perm = window.Notification.permission;
        if (perm === 'granted') {
            btn.className = 'hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold transition-all cursor-pointer shrink-0';
            if (icon) icon.className = 'fa-solid fa-bell text-emerald-600 text-xs';
            if (label) label.textContent = 'Notif Aktif';
            btn.title = 'Notifikasi HP (Layar Terkunci) Aktif';
        } else if (perm === 'denied') {
            btn.className = 'hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-stone-200 bg-stone-100 text-stone-500 text-xs font-bold transition-all cursor-pointer shrink-0';
            if (icon) icon.className = 'fa-solid fa-bell-slash text-stone-400 text-xs';
            if (label) label.textContent = 'Notif Diblokir';
            btn.title = 'Izin notifikasi diblokir di pengaturan browser HP Anda';
        } else {
            btn.className = 'hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold transition-all cursor-pointer shrink-0';
            if (icon) icon.className = 'fa-regular fa-bell text-amber-600 text-xs animate-pulse';
            if (label) label.textContent = 'Aktifkan Notif';
            btn.title = 'Klik untuk mengaktifkan notifikasi bubble HP meski layar mati/aplikasi ditutup';
        }
    };

    window.syncExistingPushSubscription = async function syncExistingPushSubscription() {
        if (!isWebPushSupported() || window.SIPANGAN_OFFLINE_MODE) return;
        if (!window.appState?.activeUserSid || window.Notification.permission !== 'granted') return;
        try {
            const reg = await navigator.serviceWorker.ready;
            let sub = await reg.pushManager.getSubscription();
            if (!sub) {
                sub = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
                });
            }
            await saveSubscriptionToCloud(sub);
            window.updateWebPushUiButton();
        } catch (err) {
            console.warn('[WebPush] Gagal sinkron langganan push:', err);
        }
    };

    window.enableWebPushForCurrentUser = async function enableWebPushForCurrentUser() {
        const showToast = typeof window.showToast === 'function' ? window.showToast : () => {};
        if (!isWebPushSupported()) {
            showToast('Perangkat Belum Mendukung', 'Pastikan memakai Chrome Android atau Safari iOS (sudah diinstal ke Layar Utama).', 'warning');
            return false;
        }
        if (window.Notification.permission === 'denied') {
            showToast('Izin Notifikasi Diblokir', 'Silakan buka Pengaturan Browser/Aplikasi di HP lalu izinkan Notifikasi untuk SI-PANGAN ID.', 'warning');
            window.updateWebPushUiButton();
            return false;
        }
        try {
            const perm = await window.Notification.requestPermission();
            window.updateWebPushUiButton();
            if (perm !== 'granted') {
                showToast('Notifikasi Belum Diizinkan', 'Aktifkan izin notifikasi agar pesanan tetap masuk saat layar HP terkunci.', 'info');
                return false;
            }
            const reg = await navigator.serviceWorker.ready;
            let sub = await reg.pushManager.getSubscription();
            if (!sub) {
                sub = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
                });
            }
            await saveSubscriptionToCloud(sub);
            showToast('Notifikasi HP Aktif!', 'Notifikasi bubble kini akan muncul otomatis meski aplikasi ditutup atau layar terkunci.', 'success');
            return true;
        } catch (err) {
            console.warn('[WebPush] Gagal aktivasi push:', err);
            showToast('Notifikasi Aktif di Halaman', 'Izin push latar belakang tertunda; pastikan memakai HTTPS dan Service Worker aktif.', 'info');
            return false;
        }
    };

    window.sendPushNotificationToSid = async function sendPushNotificationToSid({ targetSid, title, body, url = '/#tab-orders', tag = 'sipangan-order' }) {
        if (!targetSid || window.SIPANGAN_OFFLINE_MODE) return { ok: false, skipped: true };
        const supabaseUrl = window.SUPABASE_URL;
        const anonKey = window.SUPABASE_ANON_KEY;
        if (!supabaseUrl || !anonKey || typeof fetch !== 'function') return { ok: false, skipped: true };
        try {
            const resp = await fetch(`${supabaseUrl}/functions/v1/send-order-push`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${anonKey}`,
                    'apikey': anonKey
                },
                body: JSON.stringify({ targetSid, title, body, url, tag })
            });
            if (!resp.ok) return { ok: false, status: resp.status };
            return await resp.json();
        } catch (_) {
            return { ok: false };
        }
    };

    if (typeof navigator !== 'undefined' && navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === 'function') {
        navigator.serviceWorker.addEventListener('message', (evt) => {
            if (evt?.data?.type === 'OPEN_TAB' && typeof window.switchTab === 'function') {
                window.switchTab(evt.data.tabId || 'tab-orders');
            }
        });
    }
}
