import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidPin, verifyMemberPin, sanitizePinDigits, can } from '../src/domain/sharedFoundation.js';
import {
    buildStatePayload,
    applyCloudStateExtras,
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
