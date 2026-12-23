import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidPin, verifyMemberPin, sanitizePinDigits, can, kurangiStok, kembalikanStok } from '../src/domain/sharedFoundation.js';
import {
    buildStatePayload,
    applyCloudStateExtras,
    mergeConcurrentCloudState,
    pruneOldCancelledTransactions,
    toTransaksiRows,
    toWargaRow
} from '../src/services/cloudMapping.js';

test('B2 PIN 4-6 digit angka; teks; nol di depan aman', () => {
    for (const ok of ['1234', '12345', '123456', '0123', '001234']) assert.equal(isValidPin(ok), true, ok);
    for (const bad of ['123', '1234567', 'abcd', '12 4', '', '12.4']) assert.equal(isValidPin(bad), false, bad);
    assert.equal(sanitizePinDigits('12ab-34567890'), '123456');

    const m = (pin) => ({ sid: 'S', pinCode: pin, rawNik: '1872011009810006' });
    assert.equal(verifyMemberPin(m('0123'), '0123'), true);
    assert.equal(verifyMemberPin(m('001234'), '001234'), true);
    assert.equal(verifyMemberPin(m('123'), '123'), false);
    assert.equal(verifyMemberPin(m('1234'), '1234567'), false);
    assert.equal(verifyMemberPin(m('1234'), 'abcd'), false);
    // PIN lama 4 digit tetap bisa login; PIN default 1234 bila belum ada
    assert.equal(verifyMemberPin({ sid: 'X' }, '1234'), true);
    // 4 angka akhir NIK TIDAK bisa dipakai login (hanya PIN tersimpan yang berlaku)
    assert.equal(verifyMemberPin(m('1234'), '0006'), false);
    assert.equal(verifyMemberPin(m('12345'), '12345'), true);
    assert.equal(verifyMemberPin(m('123456'), '123456'), true);
    assert.equal(verifyMemberPin(m('1234'), '9999'), false);
    // Angka di data (number) tidak merusak: disimpan teks
    assert.equal(toWargaRow({ sid: 'S', name: 'N', pinCode: '0123' }).pin_code, '0123');
    assert.equal(typeof toWargaRow({ sid: 'S', name: 'N' }).pin_code, 'string');

    // Admin reset PIN ke 6 digit angka
    const memberUpdated = { sid: 'SID-RT13-006', name: 'Pak Joko', rawNik: '1872011009810006', pinCode: '654321' };
    assert.equal(verifyMemberPin(memberUpdated, '654321'), true);
    assert.equal(verifyMemberPin(memberUpdated, '1234'), false);
    assert.equal(toWargaRow(memberUpdated).pin_code, '654321');
});

test('Tugas 5: Hak akses editMemberPin hanya untuk Admin; Produsen dan Konsumen ditolak', () => {
    const adminState = { isAdminLoggedIn: true, activeRole: 'ADMIN', activeUserSid: 'ADMIN-RT13' };
    const konsumenState = { isAdminLoggedIn: false, activeRole: 'KONSUMEN', activeUserSid: 'SID-RT13-011' };
    const produsenState = { isAdminLoggedIn: false, activeRole: 'PRODUSEN', activeUserSid: 'SID-RT13-001' };

    assert.equal(can(adminState, 'EDIT_KK_DATA', null, adminState), true);
    assert.equal(can(konsumenState, 'EDIT_KK_DATA', null, konsumenState), false);
    assert.equal(can(produsenState, 'EDIT_KK_DATA', null, produsenState), false);
});

test('B1.3 payload cloud lengkap + mock cloud round trip + data cloud lama tidak error', () => {
    const mockCloud = new Map(); // meniru sipangan_cloud_state {state_key, payload}
    const state = {
        members: [{ sid: 'A' }], listings: [{ id: 'list-005', isModerated: true }],
        transactions: [{ id: 'T1', orderStatus: 'DIBATALKAN', isInvalidSelfBuying: true, channel: 'koperasi_mbg' }],
        demands: [{ id: 'dem-005', votes: 10, voters: ['SID-RT13-011'] }],
        pendingNewKks: [], pendingKkUpdates: [{ sid: 'A' }], danaSosialInklusi: 1300000,
        activePeriod: '2026-11', closedPeriods: ['2026-10'], lastClosedPeriod: '2026-10', lastClosedAt: 'x',
        moderationLogs: [{ id: 'MOD-1' }], b2bSurplusHistory: [{ id: 'B2B-1' }], inventoryAuditLogs: [{ id: 'AUD-1' }]
    };
    mockCloud.set('RT13', JSON.parse(JSON.stringify({ payload: buildStatePayload(state) })));

    const fresh = { activePeriod: '2026-10', closedPeriods: [] }; // setelah localStorage.clear()
    applyCloudStateExtras(fresh, mockCloud.get('RT13').payload);
    assert.equal(fresh.activePeriod, '2026-11');
    assert.deepEqual(fresh.closedPeriods, ['2026-10']);
    assert.equal(fresh.lastClosedPeriod, '2026-10');
    assert.equal(fresh.moderationLogs.length, 1);
    assert.equal(fresh.b2bSurplusHistory.length, 1);
    assert.equal(fresh.danaSosialInklusi, 1300000);
    assert.equal(fresh.pendingKkUpdates.length, 1);

    // data cloud LAMA (tanpa field baru)
    const legacy = {};
    assert.doesNotThrow(() => applyCloudStateExtras(legacy, { members: [], listings: [] }));
    assert.equal(legacy.activePeriod, '2026-10');
    assert.deepEqual(legacy.closedPeriods, []);
    assert.deepEqual(legacy.moderationLogs, []);
    assert.deepEqual(legacy.b2bSurplusHistory, []);
    assert.doesNotThrow(() => applyCloudStateExtras(legacy, null));
});

test('baris transaksi cloud: ID ganda dikirim sekali, state asli tidak dihapus', () => {
    const txs = [{ id: 'TX-1', totalPaid: 1 }, { id: 'TX-1', totalPaid: 1 }, { id: 'TX-2' }];
    assert.equal(toTransaksiRows(txs).length, 2);
    assert.equal(txs.length, 3);
});

test('Auto-sync Supabase: pull hanya merender ulang saat payload berubah & Realtime memicu pembaruan tanpa refresh', async () => {
    const origWindow = globalThis.window;
    const origDoc = globalThis.document;
    const origStorage = globalThis.localStorage;
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;

    const timerIds = [];
    globalThis.setInterval = () => { const id = { unref() {} }; timerIds.push(id); return id; };
    globalThis.clearInterval = () => {};
    globalThis.window = globalThis;
    globalThis.document = { visibilityState: 'visible', getElementById: () => null, addEventListener() {} };
    const memStorage = new Map();
    globalThis.localStorage = {
        getItem: (k) => memStorage.get(k) ?? null,
        setItem: (k, v) => memStorage.set(k, v),
        removeItem: (k) => memStorage.delete(k)
    };
    globalThis.window.addEventListener = () => {};

    try {
        const { initAppStateData } = await import('../src/data/initialState.js');
        const { initSupabaseAndStorageService } = await import('../src/services/supabaseAndStorage.js');
        initAppStateData();
        initSupabaseAndStorageService();
        window.initFiftyTransactionsAndDualRoles();
        window.SIPANGAN_OFFLINE_MODE = false;

        let renderCount = 0;
        const toasts = [];
        window.renderAll = () => { renderCount++; };
        window.showToast = (title, msg, type) => { toasts.push({ title, msg, type }); };
        window.appState.activeUserSid = 'SID-RT13-006';
        window.appState.activeRole = 'PRODUSEN';
        window.appState.isAdminLoggedIn = false;

        const cloudRow = {
            state_key: 'RT13_YOSOMULYO_MAIN',
            updated_at: '2026-12-07T05:00:00.000Z',
            payload: buildStatePayload(window.appState)
        };
        let realtimeCb = null;
        let upsertedCount = 0;

        window.supabase = {
            createClient: () => ({
                from: (table) => ({
                    select: (cols) => ({
                        eq: () => ({
                            maybeSingle: async () => ({
                                data: cols === 'updated_at' ? { updated_at: cloudRow.updated_at } : cloudRow,
                                error: null
                            })
                        })
                    }),
                    upsert: async (rows) => {
                        upsertedCount++;
                        if (table === 'sipangan_cloud_state' && rows && rows.payload) {
                            cloudRow.payload = rows.payload;
                            cloudRow.updated_at = rows.updated_at;
                        }
                        return { error: null };
                    }
                }),
                channel: () => ({
                    on: (_evt, _filter, cb) => {
                        realtimeCb = cb;
                        return { subscribe: () => ({}) };
                    }
                })
            })
        };

        await window.initSupabaseConnection();
        assert.equal(renderCount, 1); // Render pertama saat data cloud ditarik
        assert.equal(typeof realtimeCb, 'function'); // Channel realtime terpasang
        assert.equal(timerIds.length, 1); // Auto-poll ringan terdaftar

        // Pull ulang dengan payload identik -> tidak memicu render ulang sia-sia
        await window.pullDataFromSupabaseNow(false);
        assert.equal(renderCount, 1);

        // Simulasikan user lain (konsumen) memesan ke Pak Joko (SID-RT13-006) lalu event Realtime masuk
        const remotePayload = JSON.parse(JSON.stringify(cloudRow.payload));
        remotePayload.transactions.unshift({
            id: 'TX-REMOTE-999',
            producerSid: 'SID-RT13-006',
            consumerSid: 'SID-RT13-011',
            consumerName: 'Ibu Siti Aminah',
            commodity: 'Ikan Lele Segar (Bioflok Kolam RT 13)',
            quantityKg: 2,
            subtotal: 44000,
            orderStatus: 'MENUNGGU_KONFIRMASI',
            status: 'TERVERIFIKASI_SINGLE_ID'
        });
        cloudRow.payload = remotePayload;
        cloudRow.updated_at = '2026-12-07T05:01:00.000Z';

        realtimeCb({ new: { updated_at: cloudRow.updated_at } });
        await new Promise(r => setTimeout(r, 20));
        assert.equal(renderCount, 2); // UI otomatis ter-render ulang tanpa refresh halaman
        assert.equal(window.appState.transactions[0].id, 'TX-REMOTE-999');
        assert.equal(toasts.some(t => t.title === 'Pesanan Baru Masuk!'), true); // Toast notifikasi muncul otomatis untuk Produsen

        // Push perubahan lokal kembali ke Supabase
        await window.syncAllDataToSupabaseNow(false);
        assert.equal(upsertedCount >= 3, true);
    } finally {
        globalThis.setInterval = origSetInterval;
        globalThis.clearInterval = origClearInterval;
        globalThis.window = origWindow;
        globalThis.document = origDoc;
        globalThis.localStorage = origStorage;
    }
});

test('Multi-user concurrent login & transaksi bersamaan: sesi per perangkat terpisah & pesanan/voting simultan tergabung tanpa menimpa', () => {
    // Perangkat 1 (Ibu Siti - SID-RT13-011) dan Perangkat 2 (Ibu Fitri - SID-RT13-020) login di waktu bersamaan
    const baseListings = [
        {
            id: 'list-006',
            producerSid: 'SID-RT13-006',
            producerName: 'Pak Joko Susilo',
            commodity: 'Ikan Lele Segar (Bioflok Kolam RT 13)',
            availableStockKg: 25,
            localAbsorbedKg: 10
        }
    ];
    const baseDemands = [
        { id: 'dem-005', commodity: 'Bawang Merah', votes: 8, targetVotes: 10, status: 'VOTING', voters: ['SID-RT13-001'] }
    ];

    // Perangkat 1 sudah lebih dulu checkout TX-RT13-951 (2 Kg Lele -> stok jadi 23 Kg) & memberi vote
    const remoteCloudPayload = buildStatePayload({
        activeUserSid: 'SID-RT13-011',
        activeRole: 'KONSUMEN',
        members: [{ sid: 'SID-RT13-011', rawNik: '1872010000000011' }, { sid: 'SID-RT13-041', rawNik: '1872010000000041', name: 'Warga Baru A' }],
        listings: [{ ...baseListings[0], availableStockKg: 23, localAbsorbedKg: 12 }],
        transactions: [
            {
                id: 'TX-RT13-951',
                producerSid: 'SID-RT13-006',
                consumerSid: 'SID-RT13-011',
                consumerName: 'Ibu Siti Aminah',
                listingId: 'list-006',
                commodity: 'Ikan Lele Segar (Bioflok Kolam RT 13)',
                quantityKg: 2,
                orderStatus: 'MENUNGGU_KONFIRMASI',
                stockDeducted: true
            }
        ],
        demands: [
            { id: 'dem-005', commodity: 'Bawang Merah', votes: 9, targetVotes: 10, status: 'VOTING', voters: ['SID-RT13-001', 'SID-RT13-011'] }
        ]
    });

    // Sesi login tidak pernah bocor ke payload cloud bersama
    assert.equal('activeUserSid' in remoteCloudPayload, false);

    // Perangkat 2 (Ibu Fitri - SID-RT13-020) di detik yang sama checkout 3 Kg Lele (sempat mendapat ID TX-RT13-951 sebelum Realtime masuk) & vote
    const device2LocalState = {
        activeUserSid: 'SID-RT13-020',
        activeRole: 'KONSUMEN',
        members: [{ sid: 'SID-RT13-011', rawNik: '1872010000000011' }, { sid: 'SID-RT13-041', rawNik: '1872010000000099', name: 'Warga Baru B' }],
        listings: [{ ...baseListings[0], availableStockKg: 22, localAbsorbedKg: 13 }], // lokal baru memotong 3 Kg miliknya sendiri (25 -> 22)
        transactions: [
            {
                id: 'TX-RT13-951',
                producerSid: 'SID-RT13-006',
                consumerSid: 'SID-RT13-020',
                consumerName: 'Ibu Fitri Handayani',
                listingId: 'list-006',
                commodity: 'Ikan Lele Segar (Bioflok Kolam RT 13)',
                quantityKg: 3,
                orderStatus: 'MENUNGGU_KONFIRMASI',
                stockDeducted: true
            }
        ],
        demands: [
            { id: 'dem-005', commodity: 'Bawang Merah', votes: 9, targetVotes: 10, status: 'VOTING', voters: ['SID-RT13-001', 'SID-RT13-020'] }
        ]
    };

    mergeConcurrentCloudState(device2LocalState, remoteCloudPayload);

    // 1. Sesi login Perangkat 2 tetap Ibu Fitri (SID-RT13-020)
    assert.equal(device2LocalState.activeUserSid, 'SID-RT13-020');
    // 2. Kedua pesanan selamat dengan ID unik (TX-RT13-951 & TX-RT13-952) dan stok terpotong total 2 + 3 = 5 Kg (25 -> 20 Kg)
    assert.equal(device2LocalState.transactions.length, 2);
    const txIds = device2LocalState.transactions.map(t => t.id).sort();
    assert.deepEqual(txIds, ['TX-RT13-951', 'TX-RT13-952']);
    assert.equal(device2LocalState.listings[0].availableStockKg, 20);
    assert.equal(device2LocalState.listings[0].localAbsorbedKg, 15);
    // 3. Kedua warga baru selamat tanpa tabrakan SID (SID-RT13-041 & SID-RT13-042)
    assert.equal(device2LocalState.members.length, 3);
    assert.equal(new Set(device2LocalState.members.map(m => m.sid)).size, 3);
    // 4. Kedua suara voting warga tergabung (tembus kuorum 10 -> MENUNGGU_PEMASOK)
    const mergedDem = device2LocalState.demands[0];
    assert.equal(mergedDem.voters.includes('SID-RT13-011') && mergedDem.voters.includes('SID-RT13-020'), true);
    assert.equal(mergedDem.votes, 10);
    assert.equal(mergedDem.status, 'MENUNGGU_PEMASOK');
});

test('Web Push VAPID key decoding & sendPushNotificationToSid payload dispatch', async () => {
    const { VAPID_PUBLIC_KEY, urlBase64ToUint8Array, initWebPushService } = await import('../src/services/webPushService.js');
    const decoded = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
    assert.equal(decoded.length, 65);
    assert.equal(decoded[0], 0x04);

    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;
    globalThis.window = globalThis;
    try {
        initWebPushService();
        globalThis.SIPANGAN_OFFLINE_MODE = true;
        const skipped = await globalThis.sendPushNotificationToSid({ targetSid: 'SID-RT13-006', title: 'Test' });
        assert.equal(skipped.skipped, true);

        globalThis.SIPANGAN_OFFLINE_MODE = false;
        globalThis.SUPABASE_URL = 'https://example.supabase.co';
        globalThis.SUPABASE_ANON_KEY = 'anon-key';
        let captured = null;
        globalThis.fetch = async (url, init) => {
            captured = { url, body: JSON.parse(init.body) };
            return { ok: true, json: async () => ({ ok: true, sent: 1 }) };
        };
        const res = await globalThis.sendPushNotificationToSid({
            targetSid: 'SID-RT13-006',
            title: 'Pesanan Baru Masuk!',
            body: 'Ibu Siti memesan 2 Kg Ikan Lele.'
        });
        assert.equal(res.ok, true);
        assert.equal(captured.url, 'https://example.supabase.co/functions/v1/send-order-push');
        assert.equal(captured.body.targetSid, 'SID-RT13-006');
    } finally {
        globalThis.window = origWindow;
        globalThis.fetch = origFetch;
        delete globalThis.SIPANGAN_OFFLINE_MODE;
    }
});

test('Pembelian desimal (0,5 Kg & 3,5 Kg), pembatalan oleh Produsen, & pembersihan pesanan dibatalkan > 7 hari', () => {
    // 1. Pembelian desimal 0.5 Kg & 3.5 Kg akurat tanpa error floating point
    const listing = { id: 'L1', availableStockKg: 20, localAbsorbedKg: 0 };
    assert.equal(kurangiStok(listing, 0.5).after, 19.5);
    assert.equal(kurangiStok(listing, 3.5).after, 16);
    assert.equal(listing.localAbsorbedKg, 4);
    const tx = { id: 'TX-1', producerSid: 'SID-RT13-006', consumerSid: 'SID-RT13-011', orderStatus: 'MENUNGGU_KONFIRMASI', stockDeducted: true, stockRestored: false };
    assert.equal(kembalikanStok(listing, 3.5, tx).after, 19.5);

    // 2. Hak akses pembatalan oleh Produsen pemilik kebun hanya saat MENUNGGU_KONFIRMASI
    const prodState = { activeRole: 'PRODUSEN', activeUserSid: 'SID-RT13-006', activePeriod: '2026-10', closedPeriods: [] };
    const otherProdState = { activeRole: 'PRODUSEN', activeUserSid: 'SID-RT13-001', activePeriod: '2026-10', closedPeriods: [] };
    assert.equal(can(prodState, 'CANCEL_ORDER', tx, prodState), true);
    assert.equal(can(otherProdState, 'CANCEL_ORDER', tx, otherProdState), false);
    assert.equal(can(prodState, 'CANCEL_ORDER', { ...tx, orderStatus: 'SIAP_DIAMBIL' }, prodState), false);

    // 3. Pembersihan pesanan DIBATALKAN > 7 hari tanpa menghapus pesanan aktif/seed
    const now = Date.now();
    const eightDaysAgo = now - (8 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = now - (2 * 24 * 60 * 60 * 1000);
    const pruned = pruneOldCancelledTransactions([
        { id: 'TX-OLD-CANCEL', orderStatus: 'DIBATALKAN', cancelledAtMs: eightDaysAgo },
        { id: 'TX-NEW-CANCEL', orderStatus: 'DIBATALKAN', cancelledAtMs: twoDaysAgo },
        { id: 'TX-OLD-DONE', orderStatus: 'SELESAI_LUNAS', createdAtMs: eightDaysAgo },
        { id: 'TX-SEED-001', orderStatus: 'SELESAI_LUNAS' }
    ], now);
    assert.deepEqual(pruned.map(x => x.id), ['TX-NEW-CANCEL', 'TX-OLD-DONE', 'TX-SEED-001']);
});
