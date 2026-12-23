/**
 * @file src/services/supabaseAndStorage.js
 * @description Layanan Sinkronisasi Cloud Database Supabase, LocalStorage Persistence,
 *              Inisialisasi 40 KK Dual-Role, & Profil Warga.
 */

import { toWargaRow, toTransaksiRows, buildStatePayload, applyCloudStateExtras, mergeConcurrentCloudState, CLOUD_STATE_KEY } from './cloudMapping.js';

export function initSupabaseAndStorageService() {
        const SUPABASE_URL = 'https://kspiocqtljlsdrxkxbtt.supabase.co';
        const SUPABASE_ANON_KEY = 'sb_publishable_UGIrOb7sBe9lW4EakOm7ew_w-FtoA8g';
        const LOCAL_STORAGE_KEY = 'SI_PANGAN_PRODUCTION_DB_V2';
        window.SUPABASE_URL = SUPABASE_URL;
        window.SUPABASE_ANON_KEY = SUPABASE_ANON_KEY;
        window.LOCAL_STORAGE_KEY = LOCAL_STORAGE_KEY;
        let supabaseClient = null;
        window.supabaseClient = null;
        let lastCloudUpdatedAt = null;
        let lastSyncedSignature = null;
        let isCloudSyncInFlight = false;
        let pendingSyncAfterFlight = false;
        let isCloudPullInFlight = false;
        let hasPendingCloudSync = false;
        let liveSyncStarted = false;
        let liveRealtimeChannel = null;
        let livePollTimer = null;
        let hasCompletedInitialPull = false;
        let deferredPullAfterTypingBound = false;

        function isUserActivelyTyping() {
            if (typeof document === 'undefined' || !document.activeElement) return false;
            const el = document.activeElement;
            const tag = (el.tagName || '').toUpperCase();
            if (el.disabled || el.readOnly) return false;
            if (tag === 'TEXTAREA') return true;
            if (tag === 'INPUT') {
                const t = String(el.type || 'text').toLowerCase();
                return !['hidden', 'checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'range', 'color'].includes(t);
            }
            return false;
        }

        function schedulePullAfterTyping() {
            if (deferredPullAfterTypingBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
            deferredPullAfterTypingBound = true;
            const onFocusOut = () => {
                setTimeout(() => {
                    if (!isUserActivelyTyping()) {
                        deferredPullAfterTypingBound = false;
                        if (typeof document.removeEventListener === 'function') {
                            document.removeEventListener('focusout', onFocusOut);
                        }
                        window.pullDataFromSupabaseNow(false);
                    }
                }, 120);
            };
            document.addEventListener('focusout', onFocusOut);
        }

        // Standar Konsumsi Pangan Bapanas (Badan Pangan Nasional) per Jiwa per Bulan
        const BAPANAS_STANDARDS_PER_CAPITA_MONTH = {
            beras: 7.5,   // 0.25 Kg / jiwa / hari
            sayur: 3.0,   // 0.10 Kg / jiwa / hari
            telur: 1.5,   // 0.05 Kg / jiwa / hari
            ikan: 1.5,    // 0.05 Kg / jiwa / hari
            ayam: 1.0,    // 0.033 Kg / jiwa / hari
            tempe: 1.5    // 0.05 Kg / jiwa / hari
        };
        window.BAPANAS_STANDARDS_PER_CAPITA_MONTH = BAPANAS_STANDARDS_PER_CAPITA_MONTH;

        // Siklus Panen Mingguan per Produsen KWT / Warga RT 13
        const PRODUCER_WEEKLY_CYCLES = {
            'SID-RT13-001': 'Panen Setiap Senin & Kamis (Siklus 21 Hari)',
            'SID-RT13-002': 'Panen Setiap Selasa & Jumat (Siklus 18 Hari)',
            'SID-RT13-003': 'Panen Raya & Giling Mingguan (Setiap Rabu)',
            'SID-RT13-004': 'Petik Mingguan Setiap Jumat Pagi',
            'SID-RT13-005': 'Panen Kolam Setiap Sabtu Pagi',
            'SID-RT13-006': 'Panen Bioflok Mingguan (Setiap Kamis)',
            'SID-RT13-007': 'Panen Sayur Pekarangan Setiap Rabu',
            'SID-RT13-008': 'Panen Kolam Nila Setiap Minggu Pagi',
            'SID-RT13-009': 'Panen Telur Harian (Rekap Setiap Jumat)',
            'SID-RT13-010': 'Panen Telur Bebek Mingguan (Setiap Sabtu)'
        };
        window.PRODUCER_WEEKLY_CYCLES = PRODUCER_WEEKLY_CYCLES;

        function formatRupiah(n) {
            return typeof window.formatRupiah === 'function' ? window.formatRupiah(n) : 'Rp ' + Number(n).toLocaleString('id-ID');
        }
        function saveStateToLocal() {
            if (typeof window.saveStateToLocal === 'function') window.saveStateToLocal();
        }
        function renderAll() {
            if (typeof window.renderAll === 'function') window.renderAll();
        }
        function setActiveRole(role) {
            if (typeof window.setActiveRole === 'function') window.setActiveRole(role);
        }
        function switchTab(tabId) {
            if (typeof window.switchTab === 'function') window.switchTab(tabId);
        }
        function showToast(title, msg, type) {
            if (typeof window.showToast === 'function') window.showToast(title, msg, type);
        }

        // 9.1 Inisialisasi 40 KK Dual-Role & Generator 50 Transaksi Riil
        window.initFiftyTransactionsAndDualRoles = function initFiftyTransactionsAndDualRoles() {
            const members = window.appState.members || [];

            // Universal 2-Role Configuration: Hanya 10 produsen awal (SID-RT13-001 s.d. 010) yang memiliki 2 peran (Konsumen <-> Produsen)
            members.forEach((m, idx) => {
                const num = m.sid ? parseInt(m.sid.split('-')[2] || '0', 10) : (idx + 1);
                const isBaseProd = num >= 1 && num <= 10;
                if (isBaseProd) {
                    m.role = 'PRODUSEN';
                    m.isDualRole = true;
                    m.harvestCycleWeekly = PRODUCER_WEEKLY_CYCLES[m.sid] || m.harvestCycleWeekly || 'Panen Rutin Setiap Minggu';
                } else if (num <= 40) {
                    m.role = 'KONSUMEN';
                    m.isDualRole = false;
                    m.producerCommodity = '-';
                    m.capacityKg = 0;
                    m.harvestCycleWeekly = '-';
                }
                if (!m.phone) {
                    m.phone = '08127123' + String(num).padStart(4, '0');
                }
                if (!m.pinCode) m.pinCode = '1234';
                if (m.surplusNotified === undefined) m.surplusNotified = false;
                if (m.surplusConfirmedByProducer === undefined) m.surplusConfirmedByProducer = false;
            });

            const joko = members.find(m => m.sid === 'SID-RT13-006');
            if (joko) {
                joko.name = 'Pak Joko Susilo';
                joko.role = 'PRODUSEN';
                joko.isDualRole = true;
                joko.pinCode = '1234';
                if (!joko.producerCommodity || joko.producerCommodity === '-') {
                    joko.producerCommodity = 'Ikan Lele Segar (Bioflok Kolam RT 13)';
                }
                joko.capacityKg = Math.max(80, Number(joko.capacityKg) || 80);
            }

            // Bersihkan data sampah uji coba (misal komoditas 'tes' atau 'test') dari seluruh produsen & listings
            members.forEach(m => {
                if (Array.isArray(m.registeredCommodities)) {
                    m.registeredCommodities = m.registeredCommodities.filter(c => {
                        const cName = typeof c === 'string' ? c : c.name;
                        return cName.trim().toLowerCase() !== 'tes' && cName.trim().toLowerCase() !== 'test';
                    });
                }
                if (m.producerCommodity && m.producerCommodity !== '-') {
                    const parts = m.producerCommodity.split(',')
                        .map(p => p.trim())
                        .filter(p => p.toLowerCase() !== 'tes' && p.toLowerCase() !== 'test');
                    m.producerCommodity = parts.length > 0 ? parts.join(', ') : '-';
                }
            });
            if (Array.isArray(window.appState.listings)) {
                window.appState.listings = window.appState.listings.filter(l => 
                    (typeof window.isProducerMember === 'function' ? window.isProducerMember(l.producerSid) : true) &&
                    (l.commodity || '').trim().toLowerCase() !== 'tes' && (l.commodity || '').trim().toLowerCase() !== 'test'
                );
            }

            const preConfirmedListingIds = ['list-001', 'list-002', 'list-003'];
            // Pastikan 10 produsen awal termasuk Ibu Nurhayati (SID-RT13-005, Sawi Hijau 12 Kg) & Ibu Endang (SID-RT13-007, Daun Bawang 8 Kg) memiliki listing riil di etalase
            const ensureBaseProducerListings = [
                {
                    id: 'list-009',
                    producerSid: 'SID-RT13-005',
                    producerName: 'Ibu Nurhayati',
                    commodity: 'Sawi Hijau / Caisim (KWT Pekarangan)',
                    category: 'Sayur Pekarangan',
                    unit: 'Kg',
                    harvestDate: '27 Okt 2026',
                    plantDate: '06 Okt 2026',
                    initialHarvestKg: 35,
                    localAbsorbedKg: 23,
                    availableStockKg: 12,
                    pengepulPrice: 4000,
                    tengkulakPrice: 4000,
                    marketPrice: 8000,
                    marketLampungPrice: 8000,
                    fairPrice: 6000,
                    freshnessWindow: '2 Hari',
                    freshnessDaysRemaining: 2,
                    location: 'Pekarangan KWT Blok B No. 08 RT 13',
                    distanceKm: 0.18,
                    isSpecialCase: false,
                    caseTag: 'Sawi Hijau KWT (Ibu Nurhayati)',
                    description: 'Sawi hijau caisim segar pekarangan KWT, daun renyah bebas pestisida kimia.',
                    icon: 'fa-seedling'
                },
                {
                    id: 'list-010',
                    producerSid: 'SID-RT13-007',
                    producerName: 'Ibu Endang Sulastri',
                    commodity: 'Daun Bawang Segar (KWT Pekarangan)',
                    category: 'Sayur Pekarangan',
                    unit: 'Kg',
                    harvestDate: '27 Okt 2026',
                    plantDate: '05 Okt 2026',
                    initialHarvestKg: 25,
                    localAbsorbedKg: 17,
                    availableStockKg: 8,
                    pengepulPrice: 9000,
                    tengkulakPrice: 9000,
                    marketPrice: 15000,
                    marketLampungPrice: 15000,
                    fairPrice: 12000,
                    freshnessWindow: '3 Hari',
                    freshnessDaysRemaining: 3,
                    location: 'Kebun KWT Blok B No. 15 RT 13',
                    distanceKm: 0.22,
                    isSpecialCase: false,
                    caseTag: 'Daun Bawang (Ibu Endang)',
                    description: 'Daun bawang segar aromatik hasil budidaya polibag pekarangan warga RT 13.',
                    icon: 'fa-leaf'
                }
            ];
            window.appState.listings = window.appState.listings || [];
            ensureBaseProducerListings.forEach(defItem => {
                if (!window.appState.listings.some(l => l.producerSid === defItem.producerSid)) {
                    window.appState.listings.push(defItem);
                }
            });

            (window.appState.listings || []).forEach(l => {
                l.isSpecialCase = false;
                if (l.caseTag && (l.caseTag.includes('Surplus') || l.caseTag.includes('Kasus Bapak A') || l.caseTag.includes('Defisit'))) {
                    l.caseTag = '';
                }
                if (l.surplusNotified === undefined) l.surplusNotified = false;
                if (l.surplusConfirmedByProducer === undefined) {
                    l.surplusConfirmedByProducer = preConfirmedListingIds.includes(l.id);
                }
            });

            // Buat genap 50 Transaksi Terverifikasi jika jumlah transaksi masih < 50 (ID unik terjamin tanpa duplikasi)
            const txs = window.appState.transactions || [];
            const D = window.SiPanganDomain;
            if (txs.length < 50) {
                const sampleItems = [
                    { prodSid: 'SID-RT13-001', prodName: 'Ibu Sartika Sari Dewi', comm: 'Sayur Kangkung (KWT Pekarangan)', price: 4500, qtyList: [2, 3, 4, 2, 5] },
                    { prodSid: 'SID-RT13-002', prodName: 'Ibu Sri Wahyuni', comm: 'Sayur Bayam Hijau (KWT Pekarangan)', price: 5000, qtyList: [2, 3, 2, 4, 3] },
                    { prodSid: 'SID-RT13-003', prodName: 'Pak Hendra Wijaya', comm: 'Beras Premium Ciherang (Poktan RT 13)', price: 13500, qtyList: [5, 10, 10, 5, 15] },
                    { prodSid: 'SID-RT13-004', prodName: 'Ibu Ratna Kumala', comm: 'Cabai Rawit Merah (Pekarangan KWT)', price: 45000, qtyList: [1, 2, 1, 1, 2] },
                    { prodSid: 'SID-RT13-006', prodName: 'Pak Joko Susilo', comm: 'Ikan Lele Segar (Bioflok Kolam RT 13)', price: 22000, qtyList: [2, 3, 2, 4, 2] },
                    { prodSid: 'SID-RT13-008', prodName: 'Pak Slamet Riadi', comm: 'Ikan Nila Air Tawar (Kolam Pekarangan RT 13)', price: 29000, qtyList: [2, 2, 3, 2, 3] },
                    { prodSid: 'SID-RT13-009', prodName: 'Ibu Dewi Lestari', comm: 'Telur Ayam Pekarangan (Ternak Warga RT 13)', price: 26000, qtyList: [2, 3, 2, 1, 3] },
                    { prodSid: 'SID-RT13-010', prodName: 'Ibu Anisa Rahmawati', comm: 'Telur Bebek Segar (Ternak Pekarangan RT 13)', price: 28000, qtyList: [2, 1, 2, 3, 2] }
                ];
                const deliveries = [
                    { label: 'Ambil Sendiri (Rp 0)', fee: 0 },
                    { label: 'Diantar Produsen (+Rp 2.000)', fee: 2000 },
                    { label: 'Kurir Komunitas RT (+Rp 5.000)', fee: 5000 }
                ];
                const usedIds = new Set(txs.map(x => x && x.id).filter(Boolean));

                for (let i = txs.length + 1; i <= 50; i++) {
                    const item = sampleItems[i % sampleItems.length];
                    const consumerIdx = 10 + (i % Math.max(1, members.length - 10));
                    const consMember = members[consumerIdx] || members[i % members.length];
                    const qty = item.qtyList[i % item.qtyList.length];
                    const deliv = deliveries[i % deliveries.length];
                    const subtotal = qty * item.price;
                    const dayNum = Math.max(1, 27 - Math.floor(i / 3));
                    const hourNum = String(7 + (i % 10)).padStart(2, '0');
                    const minNum = String((i * 7) % 60).padStart(2, '0');
                    let candidateId = `TX-RT13-${String(900 + i).padStart(3, '0')}`;
                    if (usedIds.has(candidateId)) {
                        candidateId = D ? D.generateUniqueTxId(txs) : `TX-RT13-${950 + i}`;
                    }
                    usedIds.add(candidateId);

                    txs.push({
                        id: candidateId,
                        timestamp: `${dayNum} Okt 2026, ${hourNum}:${minNum}`,
                        period: '2026-10',
                        channel: 'eceran_warga',
                        type: 'JUAL_BELI_PASAR',
                        orderStatus: 'SELESAI_LUNAS',
                        producerSid: item.prodSid,
                        producerName: item.prodName,
                        consumerSid: consMember ? consMember.sid : 'SID-RT13-020',
                        consumerName: consMember ? consMember.name : 'Ibu Fitri Handayani',
                        commodity: item.comm,
                        quantityKg: qty,
                        unitPrice: item.price,
                        subtotal: subtotal,
                        producerNet: subtotal,
                        deliveryMethod: deliv.label,
                        deliveryFee: deliv.fee,
                        totalPaid: subtotal + deliv.fee,
                        status: 'TERVERIFIKASI_SINGLE_ID'
                    });
                }
                window.appState.transactions = txs;
            }
            if (D) D.auditAndFlagAppState(window.appState);

            if (!window.appState.pendingNewKks) {
                window.appState.pendingNewKks = [
                    {
                        id: 'pend-kk-01',
                        name: 'Bpk. Bambang Sutrisno',
                        nik: '1872011408790041',
                        address: 'Blok C No. 12 RT 13',
                        role: 'KONSUMEN',
                        familySize: 4,
                        monthlyFoodNeedKg: 64,
                        needs: { beras: 30, sayur: 12, telur: 6, ikan: 6, ayam: 4, tempe: 6 },
                        commodity: '-',
                        capacityKg: 0
                    }
                ];
            }
            if (!window.appState.pendingKkUpdates) {
                window.appState.pendingKkUpdates = [
                    {
                        id: 'upd-kk-01',
                        sid: 'SID-RT13-002',
                        name: 'Ibu Sri Wahyuni',
                        oldFamilySize: 3,
                        newFamilySize: 4,
                        oldFoodNeedKg: 48,
                        newFoodNeedKg: 64,
                        newAddress: 'Blok B No. 04 RT 13',
                        newRole: 'PRODUSEN',
                        newCommodity: 'Sayur Bayam Hijau (KWT Pekarangan)',
                        newCapacityKg: 45,
                        newNeeds: { beras: 30, sayur: 12, telur: 6, ikan: 6, ayam: 4, tempe: 6 },
                        reason: 'Penambahan anggota keluarga & penyesuaian kebutuhan pangan bulanan',
                        requestedAt: 'Hari ini'
                    }
                ];
            }
            if (!window.appState.activeUserSid) {
                window.appState.activeUserSid = null; // Default: Belum ada warga yang login (Guest State)
            }
        }

        // 9.2 Koneksi & Sinkronisasi Cloud Supabase + LocalStorage
        window.loadSavedLocalState = function loadSavedLocalState(options = {}) {
            try {
                const preserveSession = Boolean(options && options.preserveSession);
                const prevActiveSid = window.appState?.activeUserSid ?? null;
                const prevActiveRole = window.appState?.activeRole ?? 'KONSUMEN';
                const prevIsAdmin = Boolean(window.appState?.isAdminLoggedIn);

                const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
                if (!raw) return;
                const parsed = JSON.parse(raw);
                if (parsed && Array.isArray(parsed.members) && parsed.members.length >= 40) {
                    window.appState.members = parsed.members;
                    window.membersData = parsed.members;
                    window.appState.members.forEach((m, idx) => {
                        const num = m.sid ? parseInt(m.sid.split('-')[2] || '0', 10) : (idx + 1);
                        const isBaseProd = num >= 1 && num <= 10;
                        if (isBaseProd) {
                            m.role = 'PRODUSEN';
                            m.isDualRole = true;
                        } else if (num <= 40 && !m.verifiedProducerByAdmin) {
                            m.role = 'KONSUMEN';
                            m.isDualRole = false;
                            m.producerCommodity = '-';
                            m.capacityKg = 0;
                            m.harvestCycleWeekly = '-';
                            m.registeredCommodities = [];
                        }
                        if (!m.phone) {
                            m.phone = '08127123' + String(num).padStart(4, '0');
                        }
                        if (!m.pinCode) m.pinCode = '1234';
                    });
                }
                if (parsed && Array.isArray(parsed.listings) && parsed.listings.length > 0) {
                    window.appState.listings = parsed.listings.filter(l => 
                        typeof window.isProducerMember === 'function' ? window.isProducerMember(l.producerSid) : true
                    );
                }
                if (parsed && Array.isArray(parsed.transactions) && parsed.transactions.length >= 50) {
                    window.appState.transactions = parsed.transactions;
                }
                if (parsed && Array.isArray(parsed.demands) && parsed.demands.length > 0) {
                    window.appState.demands = parsed.demands;
                }
                if (parsed && Array.isArray(parsed.pendingNewKks)) {
                    window.appState.pendingNewKks = parsed.pendingNewKks;
                }
                if (parsed && Array.isArray(parsed.pendingKkUpdates)) {
                    window.appState.pendingKkUpdates = parsed.pendingKkUpdates;
                }
                if (preserveSession) {
                    window.appState.activeUserSid = prevActiveSid;
                    window.appState.activeRole = prevActiveRole;
                    window.appState.isAdminLoggedIn = prevIsAdmin;
                } else if (parsed && parsed.activeUserSid) {
                    window.appState.activeUserSid = parsed.activeUserSid;
                } else {
                    window.appState.activeUserSid = null;
                }
                if (parsed && typeof parsed.activePeriod === 'string') {
                    window.appState.activePeriod = parsed.activePeriod;
                }
                if (parsed && Array.isArray(parsed.closedPeriods)) {
                    window.appState.closedPeriods = parsed.closedPeriods;
                }
                if (parsed && parsed.lastClosedPeriod) {
                    window.appState.lastClosedPeriod = parsed.lastClosedPeriod;
                    window.appState.lastClosedAt = parsed.lastClosedAt || '';
                }
                if (parsed && Array.isArray(parsed.moderationLogs)) {
                    window.appState.moderationLogs = parsed.moderationLogs;
                }
                if (parsed && Array.isArray(parsed.b2bSurplusHistory)) {
                    window.appState.b2bSurplusHistory = parsed.b2bSurplusHistory;
                }
                if (parsed && Array.isArray(parsed.inventoryAuditLogs)) {
                    window.appState.inventoryAuditLogs = parsed.inventoryAuditLogs;
                }
                if (parsed && Number.isFinite(Number(parsed.danaSosialInklusi)) && parsed.danaSosialInklusi !== null) {
                    window.appState.danaSosialInklusi = Number(parsed.danaSosialInklusi);
                }
                if (window.SiPanganDomain) {
                    window.SiPanganDomain.auditAndFlagAppState(window.appState);
                }
            } catch (err) {
                console.warn('[Storage] Gagal memuat cache lokal:', err);
            }
        }

        window.saveStateToLocal = function saveStateToLocal() {
            try {
                // Pastikan integritas 100%: Jangan simpan listing dari akun yang bukan produsen sah
                if (Array.isArray(window.appState.listings)) {
                    window.appState.listings = window.appState.listings.filter(l => 
                        typeof window.isProducerMember === 'function' ? window.isProducerMember(l.producerSid) : true
                    );
                }
                const payload = {
                    members: window.appState.members,
                    listings: window.appState.listings,
                    transactions: window.appState.transactions,
                    demands: window.appState.demands,
                    pendingNewKks: window.appState.pendingNewKks,
                    pendingKkUpdates: window.appState.pendingKkUpdates,
                    activeUserSid: window.appState.activeUserSid,
                    danaSosialInklusi: window.appState.danaSosialInklusi,
                    activePeriod: window.appState.activePeriod || '2026-10',
                    closedPeriods: window.appState.closedPeriods || [],
                    lastClosedPeriod: window.appState.lastClosedPeriod || null,
                    lastClosedAt: window.appState.lastClosedAt || '',
                    moderationLogs: window.appState.moderationLogs || [],
                    b2bSurplusHistory: window.appState.b2bSurplusHistory || [],
                    inventoryAuditLogs: window.appState.inventoryAuditLogs || [],
                    updatedAt: new Date().toISOString()
                };
                localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
            } catch (err) {
                console.warn('[Storage] Gagal menyimpan cache lokal:', err);
            }
        }

        function playOrderNotificationChime() {
            try {
                const AudioCtx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
                if (!AudioCtx) return;
                const ctx = new AudioCtx();
                const now = ctx.currentTime;
                [587.33, 880].forEach((freq, idx) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(freq, now + idx * 0.11);
                    gain.gain.setValueAtTime(0.08, now + idx * 0.11);
                    gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.22);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + idx * 0.11);
                    osc.stop(now + idx * 0.11 + 0.23);
                });
            } catch (e) {
                // Abaikan jika browser memblokir autoplay audio sebelum interaksi pengguna
            }
        }

        function captureLiveDiffSnapshot() {
            const txs = Array.isArray(window.appState?.transactions) ? window.appState.transactions : [];
            const members = Array.isArray(window.appState?.members) ? window.appState.members : [];
            return {
                txStatusMap: new Map(txs.filter(t => t && t.id).map(t => [t.id, t.orderStatus || ''])),
                memberSurplusMap: new Map(members.filter(m => m && m.sid).map(m => [m.sid, Boolean(m.surplusNotified)]))
            };
        }

        function notifyLiveOrderChanges(snapshot) {
            if (!hasCompletedInitialPull || !snapshot) return;
            const activeSid = window.appState?.activeUserSid;
            const activeRole = window.appState?.activeRole;
            if (!activeSid || window.appState?.isAdminLoggedIn) return;

            const txs = Array.isArray(window.appState?.transactions) ? window.appState.transactions : [];
            const members = Array.isArray(window.appState?.members) ? window.appState.members : [];

            if (activeRole === 'PRODUSEN') {
                const newIncoming = txs.filter(t =>
                    t && t.id && !t.isInvalidSelfBuying &&
                    t.producerSid === activeSid &&
                    t.orderStatus === 'MENUNGGU_KONFIRMASI' &&
                    !snapshot.txStatusMap.has(t.id)
                );
                if (newIncoming.length > 0) {
                    playOrderNotificationChime();
                    try { if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate([180, 80, 180]); } catch (e) {}
                    if (typeof showToast === 'function') {
                        const first = newIncoming[0];
                        showToast(
                            'Pesanan Baru Masuk!',
                            newIncoming.length === 1
                                ? `${first.consumerName || 'Warga'} memesan ${first.quantityKg} Kg ${first.commodity}. Buka tab Lapak atau Pesanan untuk menyiapkan panen.`
                                : `${newIncoming.length} pesanan baru masuk menunggu disiapkan di kebun Anda.`,
                            'warning'
                        );
                    }
                }
                const me = members.find(m => m.sid === activeSid);
                if (me && me.surplusNotified && !snapshot.memberSurplusMap.get(activeSid) && typeof showToast === 'function') {
                    showToast('Notifikasi Surplus Panen!', me.surplusNotifiedMsg || 'Admin RT 13 mengirim sinyal surplus panen untuk kebun Anda.', 'info');
                }
            } else if (activeRole === 'KONSUMEN') {
                const newlyReady = txs.filter(t =>
                    t && t.id && !t.isInvalidSelfBuying &&
                    t.consumerSid === activeSid &&
                    t.orderStatus === 'SIAP_DIAMBIL' &&
                    snapshot.txStatusMap.get(t.id) !== 'SIAP_DIAMBIL'
                );
                if (newlyReady.length > 0) {
                    playOrderNotificationChime();
                    try { if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate([120, 60, 120]); } catch (e) {}
                    if (typeof showToast === 'function') {
                        const first = newlyReady[0];
                        showToast('Pesanan Siap Diambil!', `${first.commodity} (${first.quantityKg} Kg) dari ${first.producerName} siap diambil atau diantar.`, 'success');
                    }
                    return;
                }
                const newlyDone = txs.filter(t =>
                    t && t.id && !t.isInvalidSelfBuying &&
                    t.consumerSid === activeSid &&
                    t.orderStatus === 'SELESAI_LUNAS' &&
                    snapshot.txStatusMap.has(t.id) &&
                    snapshot.txStatusMap.get(t.id) !== 'SELESAI_LUNAS'
                );
                if (newlyDone.length > 0 && typeof showToast === 'function') {
                    showToast('Pesanan Selesai & Lunas', `Pesanan ${newlyDone[0].commodity} (${newlyDone[0].id}) telah selesai diproses.`, 'success');
                }
            }
        }

        function updateSupabaseStatusUi(isConnected) {
            const statusDot = document.getElementById('supabaseStatusDot');
            const statusText = document.getElementById('supabaseStatusText');
            const modalConnText = document.getElementById('modalSupabaseConnText');
            if (isConnected) {
                if (statusDot) statusDot.className = 'w-2 h-2 rounded-full bg-emerald-500 animate-pulse';
                if (statusText) statusText.textContent = 'Supabase Tersinkron';
                if (modalConnText) modalConnText.textContent = 'Tersinkron Cloud Supabase ✓';
            } else {
                if (modalConnText) modalConnText.textContent = 'Aktif (Hybrid Local + Cloud Ready)';
            }
        }

        async function checkForCloudUpdates() {
            if (!supabaseClient || isCloudSyncInFlight || isCloudPullInFlight) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            if (isUserActivelyTyping()) {
                schedulePullAfterTyping();
                return;
            }
            try {
                if (hasPendingCloudSync) {
                    await window.syncAllDataToSupabaseNow(false);
                    return;
                }
                const { data, error } = await supabaseClient
                    .from('sipangan_cloud_state')
                    .select('updated_at')
                    .eq('state_key', CLOUD_STATE_KEY)
                    .maybeSingle();
                if (!error && data && data.updated_at && data.updated_at !== lastCloudUpdatedAt) {
                    await window.pullDataFromSupabaseNow(false);
                }
            } catch (err) {
                // Diamkan gangguan jaringan sementara saat polling ringan di latar
            }
        }

        function startLiveCloudAutoSync() {
            if (liveSyncStarted || !supabaseClient || window.SIPANGAN_OFFLINE_MODE) return;
            liveSyncStarted = true;

            // 1. Supabase Realtime (WebSocket): menerima perubahan instan dari pengguna/perangkat lain
            try {
                if (typeof supabaseClient.channel === 'function') {
                    liveRealtimeChannel = supabaseClient
                        .channel('sipangan-cloud-state-live')
                        .on(
                            'postgres_changes',
                            {
                                event: '*',
                                schema: 'public',
                                table: 'sipangan_cloud_state',
                                filter: `state_key=eq.${CLOUD_STATE_KEY}`
                            },
                            (payloadEvt) => {
                                const nextUpdatedAt = payloadEvt?.new?.updated_at;
                                if (isCloudSyncInFlight) return;
                                if (nextUpdatedAt && nextUpdatedAt === lastCloudUpdatedAt) return;
                                window.pullDataFromSupabaseNow(false);
                            }
                        )
                        .subscribe();
                }
            } catch (err) {
                console.warn('[Supabase Realtime] Menggunakan fallback polling otomatis:', err);
            }

            // 2. Auto-poll ringan (4 detik) hanya mengecek kolom updated_at saat tab aktif
            if (typeof setInterval === 'function') {
                livePollTimer = setInterval(() => {
                    checkForCloudUpdates();
                }, 4000);
                if (livePollTimer && typeof livePollTimer.unref === 'function') livePollTimer.unref();
            }

            // 3. Sinkronisasi seketika saat tab kembali fokus / perangkat kembali online / tab lain di browser yang sama berubah
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                window.addEventListener('focus', () => { checkForCloudUpdates(); });
                window.addEventListener('online', () => { checkForCloudUpdates(); });
                window.addEventListener('storage', (evt) => {
                    if (evt && evt.key === LOCAL_STORAGE_KEY && evt.newValue) {
                        const snapshot = captureLiveDiffSnapshot();
                        loadSavedLocalState({ preserveSession: true });
                        if (typeof window.renderAll === 'function') window.renderAll();
                        notifyLiveOrderChanges(snapshot);
                    }
                });
            }
            if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                document.addEventListener('visibilitychange', () => {
                    if (document.visibilityState === 'visible') checkForCloudUpdates();
                });
            }
        }

        window.initSupabaseConnection = async function initSupabaseConnection() {
            // Mode tes tanpa cloud: hanya aktif pada environment dev/test lokal (import.meta.env.DEV, localhost, 127.0.0.1, atau window.SIPANGAN_OFFLINE_MODE)
            // Di lingkungan produksi publik, parameter URL ?nocloud=1 diabaikan.
            const isDevOrTest = Boolean(
                (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.DEV) ||
                (typeof location !== 'undefined' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')) ||
                window.SIPANGAN_OFFLINE_MODE
            );
            if (window.SIPANGAN_OFFLINE_MODE || (isDevOrTest && typeof location !== 'undefined' && new URLSearchParams(location.search).get('nocloud') === '1')) {
                window.SIPANGAN_OFFLINE_MODE = true;
                console.info('[Supabase] Mode tanpa cloud aktif (pengembangan/uji, penyimpanan lokal saja).');
                return;
            }
            try {
                if (window.supabase && typeof window.supabase.createClient === 'function') {
                    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
                    window.supabaseClient = supabaseClient;
                    await pullDataFromSupabaseNow(false);
                    startLiveCloudAutoSync();
                }
            } catch (err) {
                console.warn('[Supabase] Berjalan dalam mode Hybrid Cloud-Local:', err);
            }
        }

        window.syncAllDataToSupabaseNow = async function syncAllDataToSupabaseNow(showNotification = false) {
            saveStateToLocal();
            if (!supabaseClient) return;
            if (isCloudSyncInFlight) {
                pendingSyncAfterFlight = true;
                return;
            }

            isCloudSyncInFlight = true;
            try {
                // Jika ada pengguna lain yang baru menulis ke Supabase bersamaan sebelum event Realtime tiba,
                // tarik & gabungkan lebih dulu agar pesanan/suara/pendaftaran antar-pengguna tidak saling menimpa.
                if (lastCloudUpdatedAt) {
                    try {
                        const { data: latestRemote, error: checkErr } = await supabaseClient
                            .from('sipangan_cloud_state')
                            .select('payload, updated_at')
                            .eq('state_key', CLOUD_STATE_KEY)
                            .maybeSingle();
                        if (!checkErr && latestRemote && latestRemote.payload && latestRemote.updated_at && latestRemote.updated_at !== lastCloudUpdatedAt) {
                            mergeConcurrentCloudState(window.appState, latestRemote.payload);
                            if (window.SiPanganDomain) {
                                window.SiPanganDomain.auditAndFlagAppState(window.appState);
                            }
                            saveStateToLocal();
                        }
                    } catch (_) {
                        // Lanjutkan push bila pembacaan awal terganggu jaringan
                    }
                }

                const statePayload = buildStatePayload(window.appState);
                const syncTimestamp = new Date().toISOString();
                const payloadSig = JSON.stringify(statePayload);

                const { error: stateErr } = await supabaseClient
                    .from('sipangan_cloud_state')
                    .upsert({
                        state_key: CLOUD_STATE_KEY,
                        payload: statePayload,
                        updated_at: syncTimestamp
                    }, { onConflict: 'state_key' });

                const wargaRows = (window.appState.members || []).map(toWargaRow);
                const { error: wargaErr } = await supabaseClient.from('warga_kk').upsert(wargaRows, { onConflict: 'sid' });
                const txRows = toTransaksiRows(window.appState.transactions);
                const { error: txErr } = await supabaseClient.from('transaksi_pangan').upsert(txRows, { onConflict: 'id' });
                if (wargaErr || txErr) {
                    console.warn('[Supabase] Sinkron tabel belum berhasil (data tetap aman di penyimpanan lokal):', (wargaErr || txErr).message);
                }

                if (!stateErr && !wargaErr && !txErr) {
                    lastCloudUpdatedAt = syncTimestamp;
                    lastSyncedSignature = payloadSig;
                    hasPendingCloudSync = false;
                    updateSupabaseStatusUi(true);
                    if (showNotification) {
                        showToast('Sinkronisasi Supabase Berhasil!', `${wargaRows.length} KK & ${txRows.length} Transaksi berhasil di-push ke database Supabase.`, 'success');
                    }
                } else {
                    hasPendingCloudSync = true;
                    updateSupabaseStatusUi(false);
                    if (showNotification) {
                        showToast('Data Tersimpan Aman', `${wargaRows.length} KK & ${txRows.length} Transaksi tersimpan. Tabel cloud belum tersedia atau belum lengkap; data tetap aman di perangkat ini.`, 'info');
                    }
                }
            } catch (e) {
                hasPendingCloudSync = true;
                if (showNotification) {
                    showToast('Data Tersimpan', 'Data tersimpan di perangkat & siap disinkronkan ke Supabase.', 'info');
                }
            } finally {
                isCloudSyncInFlight = false;
                if (pendingSyncAfterFlight) {
                    pendingSyncAfterFlight = false;
                    setTimeout(() => { window.syncAllDataToSupabaseNow(false); }, 0);
                }
            }
        }

        window.pullDataFromSupabaseNow = async function pullDataFromSupabaseNow(showNotification = false, options = {}) {
            if (!supabaseClient || isCloudPullInFlight) return;
            if (isCloudSyncInFlight && !options.force) return;
            if (hasCompletedInitialPull && !showNotification && !options.force && isUserActivelyTyping()) {
                schedulePullAfterTyping();
                return;
            }
            isCloudPullInFlight = true;
            try {
                const { data, error } = await supabaseClient
                    .from('sipangan_cloud_state')
                    .select('payload, updated_at')
                    .eq('state_key', CLOUD_STATE_KEY)
                    .maybeSingle();

                if (!error && data && data.payload) {
                    if (data.updated_at) lastCloudUpdatedAt = data.updated_at;
                    updateSupabaseStatusUi(true);

                    const incomingSignature = JSON.stringify(data.payload);
                    if (!options.force && !showNotification && lastSyncedSignature && incomingSignature === lastSyncedSignature) {
                        hasCompletedInitialPull = true;
                        return;
                    }
                    lastSyncedSignature = incomingSignature;

                    const diffSnapshot = captureLiveDiffSnapshot();
                    const p = data.payload;
                    if (Array.isArray(p.members) && p.members.length >= 40) {
                        p.members.forEach((m, idx) => {
                            const num = m.sid ? parseInt(m.sid.split('-')[2] || '0', 10) : (idx + 1);
                            const isBaseProd = num >= 1 && num <= 10;
                            if (isBaseProd) {
                                m.role = 'PRODUSEN';
                                m.isDualRole = true;
                            } else if (num <= 40 && !m.verifiedProducerByAdmin) {
                                m.role = 'KONSUMEN';
                                m.isDualRole = false;
                                m.producerCommodity = '-';
                                m.capacityKg = 0;
                                m.harvestCycleWeekly = '-';
                            }
                            if (!m.phone) {
                                m.phone = '08127123' + String(num).padStart(4, '0');
                            }
                            if (!m.pinCode) m.pinCode = '1234';
                        });
                        window.appState.members = p.members;
                        window.membersData = p.members;
                    }
                    if (Array.isArray(p.listings) && p.listings.length > 0) {
                        window.appState.listings = p.listings;
                    }
                    if (Array.isArray(p.transactions) && p.transactions.length >= 50) {
                        window.appState.transactions = p.transactions;
                    }
                    if (Array.isArray(p.demands) && p.demands.length > 0) {
                        window.appState.demands = p.demands;
                    }
                    if (Array.isArray(p.pendingNewKks)) {
                        window.appState.pendingNewKks = p.pendingNewKks;
                    }
                    applyCloudStateExtras(window.appState, p);
                    if (window.SiPanganDomain) {
                        window.SiPanganDomain.auditAndFlagAppState(window.appState);
                    }
                    saveStateToLocal();
                    renderAll();
                    notifyLiveOrderChanges(diffSnapshot);
                    hasCompletedInitialPull = true;
                    if (showNotification) {
                        showToast('Data Ditarik dari Supabase!', `Berhasil memuat ${window.appState.members.length} KK dan ${window.appState.transactions.length} Transaksi dari Cloud Supabase.`, 'success');
                    }
                } else if (!error) {
                    hasCompletedInitialPull = true;
                    await syncAllDataToSupabaseNow(showNotification);
                }
            } catch (err) {
                console.warn('[Supabase Pull]', err);
            } finally {
                hasCompletedInitialPull = true;
                isCloudPullInFlight = false;
            }
        }

        // 9.3 Sistem Login Sederhana Warga & Saklar 1 SID 2 Peran (Dual-Role)
        window.populateCitizenDatalist = function populateCitizenDatalist() {
            const datalist = document.getElementById('registeredCitizenList');
            if (!datalist) return;
            const members = window.appState.members || [];
            // Hanya tampilkan 1 opsi Nama per kepala keluarga agar saran input rapi dan tidak ada opsi teknis SID ganda
            datalist.innerHTML = members.map(m => `<option value="${m.name}"></option>`).join('');
        }

        window.executeSecureCitizenLogin = function() {
            const identInput = document.getElementById('loginCitizenIdentifier');
            const pinInput = document.getElementById('loginPinSimple');
            const query = String(identInput?.value || '').trim();
            const pin = String(pinInput?.value || '').trim();

            if (!query) {
                showToast('Nama / NIK Belum Diisi', 'Silakan ketik nama kepala keluarga Anda atau NIK.', 'warning');
                identInput?.focus();
                return;
            }

            const members = window.appState.members || [];
            const qLower = query.toLowerCase();

            // Cari warga berdasarkan Nama persis, NIK, SID, atau substring nama
            let member = members.find(m => 
                m.name.toLowerCase() === qLower || 
                m.sid.toLowerCase() === qLower ||
                (m.rawNik && m.rawNik === query) ||
                (m.rawNik && m.rawNik.slice(-4) === query)
            );

            if (!member) {
                member = members.find(m => m.name.toLowerCase().includes(qLower));
            }

            if (!member) {
                showToast('Warga Tidak Ditemukan', `Nama atau identitas "${query}" tidak terdaftar di buku 40 KK RT 13.`, 'error');
                return;
            }

            // Validasi PIN Pribadi Warga: hanya PIN tersimpan yang berlaku (4-6 digit).
            // NIK tidak boleh dipakai sebagai PIN. Warga lupa PIN → direset Admin via #editMemberPin.
            const storedPin = member.pin ? String(member.pin).trim() : '1234';
            const isPinValid = isValidPin(pin) && (pin === storedPin);

            if (!pin) {
                showToast('PIN Belum Dimasukkan', `Masukkan 4-6 digit PIN keluarga untuk akun ${member.name}.`, 'warning');
                pinInput?.focus();
                return;
            }

            if (!isPinValid) {
                showToast('PIN Tidak Sesuai!', `PIN yang Anda masukkan salah untuk akun ${member.name}. Silakan coba lagi.`, 'error');
                pinInput?.focus();
                return;
            }

            // Login Berhasil & Kunci Identitas ke Sesi Aktif
            window.appState.activeUserSid = member.sid;
            const isDual = Boolean(member.isDualRole && member.role === 'PRODUSEN');

            if (!window.appState.isAdminLoggedIn) {
                setActiveRole(isDual ? 'PRODUSEN' : 'KONSUMEN');
            }

            if (isDual) {
                musyawarahTransparencyState.currentProducer = {
                    name: member.name,
                    sid: member.sid
                };
            }

            if (pinInput) pinInput.value = '';
            if (identInput) identInput.value = member.name;

            window.aiForecastScope = 'MINE';
            const btnMine = document.getElementById('btnAiFilterMyProd');
            const btnAll = document.getElementById('btnAiFilterAllProd');
            if (btnMine && btnAll) {
                btnMine.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer bg-forest-800 text-white';
                btnAll.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer text-stone-600 hover:bg-stone-100';
            }

            saveStateToLocal();
            renderAll();
            renderMyOwnKkSummaryCard();
            renderActiveUserProfileCard();
            if (typeof renderPerProducerAiForecast === 'function') renderPerProducerAiForecast();
            if (typeof syncLiveSurplusData === 'function') syncLiveSurplusData();

            showToast('Login Berhasil!', `Selamat datang, ${member.name} (${member.sid}). Akun keluarga Anda telah aktif secara aman.`, 'success');
        };

        window.logoutCitizenAccount = function() {
            window.appState.activeUserSid = null;
            window.appState.activeRole = 'KONSUMEN';
            saveStateToLocal();

            const identInput = document.getElementById('loginCitizenIdentifier');
            const pinInput = document.getElementById('loginPinSimple');
            if (identInput) identInput.value = '';
            if (pinInput) pinInput.value = '';

            renderActiveUserProfileCard();
            renderAll();

            showToast('Sesi Berakhir', 'Anda telah keluar dari akun. Silakan masukkan nama dan PIN keluarga Anda untuk masuk kembali.', 'info');
            switchTab('tab-konsep');
            identInput?.focus();
        };

        // Legacy compatibility shims
        window.populateLoginMemberDropdown = window.populateCitizenDatalist;
        window.executeSimpleMemberLogin = window.executeSecureCitizenLogin;

        window.toggleDualRoleSidMode = function toggleDualRoleSidMode() {
            const member = (window.appState.members || []).find(m => m.sid === window.appState.activeUserSid);
            if (!member || !(member.isDualRole || member.role === 'PRODUSEN')) {
                showToast('Khusus Akun 2 Peran', 'Akun Anda saat ini terdaftar sebagai Konsumen.', 'info');
                return;
            }
            const nextRole = window.appState.activeRole === 'PRODUSEN' ? 'KONSUMEN' : 'PRODUSEN';
            setActiveRole(nextRole);
        }

        window.renderActiveUserProfileCard = function renderActiveUserProfileCard() {
            const members = window.appState.members || [];
            const activeSid = window.appState.activeUserSid;
            const member = activeSid ? members.find(m => m.sid === activeSid) : null;

            const elAvatar = document.getElementById('activeProfileAvatar');
            const elName = document.getElementById('activeProfileName');
            const elSid = document.getElementById('activeProfileSid');
            const elBadge = document.getElementById('activeProfileRoleBadge');
            const elFamily = document.getElementById('activeProfileFamily');
            const elNeed = document.getElementById('activeProfileNeed');
            const elTxCount = document.getElementById('activeProfileTxCount');
            const elHeaderLabel = document.getElementById('headerActiveUserLabel');
            const elHeaderDualBtn = document.getElementById('headerDualRoleBtn');
            const elDualCard = document.getElementById('dualRoleSwitchCard');
            const logoutBtn = document.querySelector('#tab-konsep button[onclick="logoutCitizenAccount()"]');

            // 0. KONDISI LOGIN ADMIN RT 13
            if (window.appState.isAdminLoggedIn || window.appState.activeRole === 'ADMIN' || activeSid === 'ADMIN-RT13') {
                if (elAvatar) elAvatar.innerHTML = '<i class="fa-solid fa-user-shield text-amber-300 text-lg"></i>';
                if (elName) elName.textContent = 'Pengurus RT 13 (Admin)';
                if (elSid) elSid.textContent = 'ADMIN-RT13 • Pengurus RT 13 & PKK Kelurahan Yosomulyo';
                if (elBadge) {
                    elBadge.textContent = 'Admin Pengurus RT';
                    elBadge.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-forest-800 text-white border border-forest-700';
                }
                if (logoutBtn) logoutBtn.classList.remove('hidden');
                if (elDualCard) elDualCard.classList.add('hidden');
                if (elHeaderDualBtn) {
                    elHeaderDualBtn.classList.add('hidden');
                    elHeaderDualBtn.classList.remove('flex');
                }
                const realCount = (window.appState.members || []).filter(m => !m.isDemoAccount).length;
                if (elFamily) elFamily.textContent = `${realCount} KK Warga`;
                if (elNeed) elNeed.textContent = 'Monev Terpadu';
                if (elTxCount) elTxCount.textContent = `${window.appState.transactions?.length || 50} Pesanan`;
                if (elHeaderLabel) elHeaderLabel.textContent = 'Admin RT 13';
                return;
            }

            // 1. KONDISI GUEST: BELUM ADA AKUN LOGIN
            if (!member) {
                if (elAvatar) elAvatar.innerHTML = '<i class="fa-solid fa-user-lock text-emerald-300 text-lg"></i>';
                if (elName) elName.textContent = 'Belum Ada Akun Masuk';
                if (elSid) elSid.textContent = 'Ketik Nama & PIN pada formulir di sebelah kiri untuk masuk';
                if (elBadge) {
                    elBadge.textContent = 'Tamu / Belum Masuk';
                    elBadge.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-stone-100 text-stone-600 border border-stone-200';
                }
                if (logoutBtn) logoutBtn.classList.add('hidden');
                if (elDualCard) elDualCard.classList.add('hidden');
                if (elHeaderDualBtn) {
                    elHeaderDualBtn.classList.add('hidden');
                    elHeaderDualBtn.classList.remove('flex');
                }
                if (elFamily) elFamily.textContent = '-';
                if (elNeed) elNeed.textContent = '-';
                if (elTxCount) elTxCount.textContent = '0 Transaksi';
                if (elHeaderLabel) elHeaderLabel.textContent = 'Belum Masuk';
                return;
            }

            // 2. KONDISI SUDAH LOGIN DENGAN NAMA + PIN
            if (logoutBtn) logoutBtn.classList.remove('hidden');

            const isDual = Boolean(member.isDualRole && member.role === 'PRODUSEN');
            const initials = member.name.replace(/^(Ibu|Pak|Bpk\.)\s+/i, '').substring(0, 2).toUpperCase();

            const elHeaderDualLabel = document.getElementById('headerDualRoleLabel');
            const elDualComm = document.getElementById('dualRoleCommodityText');
            const elDualBtnKons = document.getElementById('dualBtnKonsumen');
            const elDualBtnProd = document.getElementById('dualBtnProdusen');

            if (elAvatar) elAvatar.textContent = initials;
            if (elName) elName.textContent = member.name;
            if (elSid) elSid.textContent = `${member.sid} • ${member.address || 'RT 13 Yosomulyo'}`;
            if (elHeaderLabel) {
                const modeRoleStr = window.appState.isAdminLoggedIn ? 'Admin' : (window.appState.activeRole === 'PRODUSEN' ? 'Produsen' : 'Konsumen');
                elHeaderLabel.textContent = `${member.name} (${modeRoleStr})`;
            }
            if (elFamily) elFamily.textContent = `${member.familySize || 4} Jiwa`;
            const consistentNeed = window.SiPanganDomain ? window.SiPanganDomain.getMemberConsistentMonthlyNeedKg(member) : (member.monthlyFoodNeedKg || 35);
            if (elNeed) elNeed.textContent = `${consistentNeed} Kg/bln`;

            const myTxs = (window.appState.transactions || []).filter(
                t => t.consumerSid === member.sid || t.producerSid === member.sid
            );
            if (elTxCount) elTxCount.textContent = `${myTxs.length} Transaksi`;

            const topProdBtn = document.getElementById('topRoleBtnProdusen');
            const sideProdBtn = document.getElementById('sideRoleBtnProdusen');

            if (isDual) {
                if (elBadge) {
                    elBadge.textContent = 'Produsen & Konsumen';
                    elBadge.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300';
                }
                if (elDualCard) elDualCard.classList.remove('hidden');
                if (elDualComm) elDualComm.textContent = member.producerCommodity || 'Pangan Pekarangan KWT';
                if (elHeaderDualBtn) {
                    elHeaderDualBtn.classList.remove('hidden');
                    elHeaderDualBtn.classList.add('flex');
                }
                if (elHeaderDualLabel) {
                    elHeaderDualLabel.textContent = window.appState.activeRole === 'PRODUSEN'
                        ? 'Ke Mode Konsumen'
                        : 'Ke Mode Produsen';
                }
                if (topProdBtn) topProdBtn.classList.remove('hidden');
                if (sideProdBtn) sideProdBtn.classList.remove('hidden');

                if (elDualBtnKons && elDualBtnProd) {
                    if (window.appState.activeRole === 'PRODUSEN') {
                        elDualBtnProd.className = 'py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer bg-amber-600 text-white shadow-xs';
                        elDualBtnKons.className = 'py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer bg-white text-stone-800 border border-stone-300 hover:bg-emerald-50';
                    } else {
                        elDualBtnKons.className = 'py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer bg-emerald-600 text-white shadow-xs';
                        elDualBtnProd.className = 'py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer bg-white text-stone-800 border border-amber-300 hover:bg-amber-100';
                    }
                }
            } else {
                if (elBadge) {
                    elBadge.textContent = 'Konsumen RT 13';
                    elBadge.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300';
                }
                if (elDualCard) elDualCard.classList.add('hidden');
                if (elHeaderDualBtn) {
                    elHeaderDualBtn.classList.add('hidden');
                    elHeaderDualBtn.classList.remove('flex');
                }
                if (!window.appState.isAdminLoggedIn) {
                    if (topProdBtn) topProdBtn.classList.add('hidden');
                    if (sideProdBtn) sideProdBtn.classList.add('hidden');
                }
            }

            const alertBanner = document.getElementById('producerSurplusAlertBanner');
            const alertTitle = document.getElementById('producerSurplusAlertTitle');
            const alertMsg = document.getElementById('producerSurplusAlertMessage');
            if (alertBanner) {
                const isAdminRole = Boolean(window.appState.isAdminLoggedIn || window.appState.activeRole === 'ADMIN');
                if (!isAdminRole && isDual && member.surplusNotified && !member.surplusConfirmedByProducer) {
                    alertBanner.classList.remove('hidden');
                    if (alertTitle) alertTitle.textContent = `Pemberitahuan Admin RT 13: Produk Panen Anda (${member.producerCommodity}) Mengalami Surplus!`;
                    if (alertMsg && member.surplusNotifiedMsg) {
                        alertMsg.textContent = member.surplusNotifiedMsg;
                    }
                } else {
                    alertBanner.classList.add('hidden');
                }
            }
        }

        window.acknowledgeProducerSurplusAlert = function acknowledgeProducerSurplusAlert(specificListingId) {
            const activeSid = window.appState.activeUserSid;
            const member = (window.appState.members || []).find(m => m.sid === activeSid);
            if (member) {
                member.surplusNotified = false;
                member.surplusConfirmedByProducer = true;
            }
            (window.appState.listings || []).forEach(l => {
                if (l.producerSid === activeSid && (!specificListingId || l.id === specificListingId)) {
                    l.surplusNotified = false;
                    l.surplusConfirmedByProducer = true;
                }
            });
            const alertBanner = document.getElementById('producerSurplusAlertBanner');
            if (alertBanner) alertBanner.classList.add('hidden');
            saveStateToLocal();
            renderAll();
            if (typeof syncAllDataToSupabaseNow === 'function') syncAllDataToSupabaseNow(false);
            showToast(
                'Surplus Dikonfirmasi & Notifikasi Ditutup',
                'Terima kasih! Komoditas surplus Anda kini resmi tampil di Pusat Penarikan Resume Surplus (Dashboard Monev Admin) untuk disalurkan ke Koperasi / Program MBG.',
                'success'
            );
        };

        // Fungsi Admin di Tab Analisis AI & Pasar: Tarik Data Surplus & Beritahu Produsen untuk Menyiapkan (Point 7)
        window.adminPullAndNotifySurplus = function (producerSid, listingId, surplusKg) {
            const members = window.appState.members || [];
            const listings = window.appState.listings || [];
            const prod = members.find(m => m.sid === producerSid);
            if (!prod || (typeof window.isProducerMember === 'function' && !window.isProducerMember(prod))) {
                showToast("Bukan Produsen", "Warga yang dipilih adalah Konsumen Murni dan tidak memiliki izin/stok produsen.", "warning");
                return;
            }
            if (window.SiPanganDomain && !window.SiPanganDomain.can(window.appState, 'PULL_SURPLUS', null, window.appState)) {
                showToast("Akses Ditolak", "Hanya Pengurus RT (Admin) yang dapat menarik data surplus.", "error");
                return;
            }
            let listing = listingId ? listings.find(l => l.id === listingId) : listings.find(l => l.producerSid === producerSid);

            if (!listing) {
                showToast("Komoditas Belum Terdaftar", "Produsen belum memiliki produk di lapak, surplus tidak dapat ditarik.", "warning");
                return;
            }

            const commName = listing.commodity;
            // Snapshot jumlah saat klik; stok TIDAK diubah sampai produsen konfirmasi dan Admin menyalurkan (Task 2.5)
            const qty = Math.max(1, Math.round(Number(surplusKg) || 0));

            listing.surplusNotified = true;
            listing.surplusConfirmedByProducer = false;
            listing.pendingSurplusKg = qty;
            if (prod) {
                prod.surplusNotified = true;
                prod.surplusConfirmedByProducer = false;
                prod.pendingSurplusKg = qty;
                prod.surplusNotifiedMsg = `Pemberitahuan Admin RT 13: Komoditas ${commName} Anda terdeteksi mengalami Surplus +${qty} Kg di Analisis AI & Pasar. Mohon siapkan hasil panen tersebut dan klik "Konfirmasi Siap Salurkan" agar masuk ke Pusat Penarikan Resume Surplus (Koperasi / Program MBG).`;
            }

            saveStateToLocal();
            renderAll();
            if (typeof syncAllDataToSupabaseNow === 'function') syncAllDataToSupabaseNow(false);

            showToast(
                'Notifikasi Dikirim ke Produsen!',
                `Admin telah menarik data surplus +${qty} Kg ${commName} dan mengirim notifikasi ke ${prod ? prod.name : producerSid}. Setelah produsen mengonfirmasi, data otomatis tampil di Pusat Penarikan Resume Surplus.`,
                'success'
            );
        };

        // 9.4 Auto-Fill Kebutuhan Pangan Bulanan (Standar Bapanas) & Alur Verifikasi Admin
        window.autoFillBapanasNeedsFromFamilySize = function autoFillBapanasNeedsFromFamilySize(jiwaVal) {
            const jiwa = Math.max(1, Number(jiwaVal) || 4);
            const beras = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.beras);
            const sayur = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.sayur);
            const telur = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.telur);
            const ikan = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.ikan);
            const ayam = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.ayam);
            const tempe = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.tempe);
            const total = beras + sayur + telur + ikan + ayam + tempe;

            const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
            setVal('regNeedBeras', beras);
            setVal('regNeedSayur', sayur);
            setVal('regNeedTelur', telur);
            setVal('regNeedIkan', ikan);
            setVal('regNeedAyam', ayam);
            setVal('regNeedTempe', tempe);
            setVal('regFoodNeedKg', total);
        }

        window.handleRegisterMember = function(e) {
            if (e && e.preventDefault) e.preventDefault();
            const D = window.SiPanganDomain;
            const nikEl = document.getElementById('regNik');
            const nik = D ? D.sanitizeNikDigits(nikEl?.value) : String(nikEl?.value || '').replace(/[^0-9]/g, '').slice(0, 16);
            if (nikEl) nikEl.value = nik;

            if (!(D ? D.isValidNik16(nik) : /^[0-9]{16}$/.test(nik))) {
                const errEl = document.getElementById('regNikError');
                if (errEl) {
                    errEl.classList.remove('hidden');
                    errEl.textContent = 'NIK wajib tepat 16 digit angka sesuai KTP/KK.';
                }
                showToast('NIK Tidak Valid', 'Harap isi NIK tepat 16 digit angka sebelum mengirim pendaftaran.', 'error');
                return;
            }
            if (!checkNikDeduplicationLive(nik, nikEl)) {
                showToast('Registrasi Ditolak', 'NIK telah terdaftar di sistem Single Identity.', 'error');
                return;
            }

            const name = (document.getElementById('regName')?.value || '').trim();
            const address = (document.getElementById('regAddress')?.value || '').trim();
            const role = document.getElementById('regRole')?.value || 'KONSUMEN';
            const familySize = Math.max(1, Number(document.getElementById('regFamilySize')?.value || 4));

            const berasNeed = Math.max(0, Number(document.getElementById('regNeedBeras')?.value || 0));
            const sayurNeed = Math.max(0, Number(document.getElementById('regNeedSayur')?.value || 0));
            const telurNeed = Math.max(0, Number(document.getElementById('regNeedTelur')?.value || 0));
            const ikanNeed = Math.max(0, Number(document.getElementById('regNeedIkan')?.value || 0));
            const ayamNeed = Math.max(0, Number(document.getElementById('regNeedAyam')?.value || 0));
            const tempeNeed = Math.max(0, Number(document.getElementById('regNeedTempe')?.value || 0));
            const sumNeeds = berasNeed + sayurNeed + telurNeed + ikanNeed + ayamNeed + tempeNeed;
            const monthlyFoodNeedKg = sumNeeds > 0 ? sumNeeds : Math.round(familySize * 16);

            const pendingItem = {
                id: `pend-kk-${Date.now()}`,
                name: name,
                nik: nik,
                address: address,
                role: role,
                familySize: familySize,
                monthlyFoodNeedKg: monthlyFoodNeedKg,
                needs: {
                    beras: berasNeed,
                    sayur: sayurNeed,
                    telur: telurNeed,
                    ikan: ikanNeed,
                    ayam: ayamNeed,
                    tempe: tempeNeed
                },
                commodity: role === 'PRODUSEN' ? (document.getElementById('regCommodity')?.value || 'Sayur Pekarangan') : '-',
                capacityKg: role === 'PRODUSEN' ? Number(document.getElementById('regCapacityKg')?.value || 30) : 0,
                distanceKm: Number(document.getElementById('regDistanceKm')?.value || 0.25)
            };

            window.appState.pendingNewKks = window.appState.pendingNewKks || [];
            window.appState.pendingNewKks.unshift(pendingItem);

            document.getElementById('formRegisterMember')?.reset();
            autoFillBapanasNeedsFromFamilySize(4);
            document.getElementById('dedupAlertBanner')?.classList.add('hidden');

            renderPendingVerificationCards();
            syncAllDataToSupabaseNow(false);

            showToast(
                'Pendaftaran Dikirim ke Admin RT 13!',
                `Data ${name} (${familySize} Jiwa • Estimasi ${monthlyFoodNeedKg} Kg/bln) telah masuk ke antrean verifikasi Admin RT 13.`,
                'success'
            );
        };
        window.handleAddMember = window.handleRegisterMember;

        window.handleSubmitSelfRegister = function(e) {
            if (e && e.preventDefault) e.preventDefault();
            const D = window.SiPanganDomain;
            const name = (document.getElementById('selfRegName')?.value || '').trim();
            const nikEl = document.getElementById('selfRegNik');
            const nik = D ? D.sanitizeNikDigits(nikEl?.value) : String(nikEl?.value || '').replace(/[^0-9]/g, '').slice(0, 16);
            if (nikEl) nikEl.value = nik;

            if (!(D ? D.isValidNik16(nik) : /^[0-9]{16}$/.test(nik))) {
                const errEl = document.getElementById('selfRegNikError');
                if (errEl) {
                    errEl.classList.remove('hidden');
                    errEl.textContent = 'NIK wajib tepat 16 digit angka.';
                }
                showToast('NIK Tidak Valid', 'Harap isi NIK tepat 16 digit angka.', 'error');
                return;
            }
            if ((window.appState.members || []).some(m => m.rawNik === nik)) {
                showToast('NIK Sudah Terdaftar', 'NIK ini sudah terdaftar pada buku warga RT 13.', 'error');
                return;
            }
            const address = (document.getElementById('selfRegAddress')?.value || '').trim();
            const familySize = Math.max(1, parseInt(document.getElementById('selfRegFamilySize')?.value) || 4);
            const totalFoodKg = Math.round(familySize * 16);
            const role = document.getElementById('selfRegRole')?.value || 'KONSUMEN';

            const pendingItem = {
                id: `pend-kk-${Date.now()}`,
                name: name,
                nik: nik,
                address: address,
                role: role,
                familySize: familySize,
                monthlyFoodNeedKg: totalFoodKg,
                needs: {
                    beras: Math.round(totalFoodKg * 0.46),
                    sayur: Math.round(totalFoodKg * 0.20),
                    telur: Math.round(totalFoodKg * 0.10),
                    ikan: Math.round(totalFoodKg * 0.10),
                    ayam: Math.round(totalFoodKg * 0.06),
                    tempe: Math.max(1, totalFoodKg - Math.round(totalFoodKg * 0.92))
                },
                commodity: role === 'PRODUSEN' ? 'Sayur Pekarangan KWT' : '-',
                capacityKg: role === 'PRODUSEN' ? 30 : 0,
                distanceKm: 0.25
            };

            window.appState.pendingNewKks = window.appState.pendingNewKks || [];
            window.appState.pendingNewKks.unshift(pendingItem);

            closeModal('modalSelfRegister');
            renderPendingVerificationCards();
            syncAllDataToSupabaseNow(false);
            showToast('Pendaftaran Diterima!', `Data ${name} (${totalFoodKg} Kg/bln) menunggu konfirmasi Admin RT 13.`, 'success');
        };

        window.renderPendingVerificationCards = function renderPendingVerificationCards() {
            const queue = window.appState.pendingNewKks || [];
            const badge = document.getElementById('pendingKkBadge');
            const card = document.getElementById('pendingKkCard');
            if (!badge || !card) return;

            if (queue.length === 0) {
                badge.textContent = '0 Menunggu Validasi';
                badge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
                card.innerHTML = `
                    <div class="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs">
                        <i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i> Seluruh pengajuan KK baru telah diverifikasi (<span class="font-bold">${window.appState.members.length} KK</span> aktif di database).
                    </div>
                `;
                return;
            }

            const item = queue[0];
            const D = window.SiPanganDomain;
            const nextSid = D ? D.generateNextSid(window.appState.members) : `SID-RT13-${String((window.appState.members || []).length + 1).padStart(3, '0')}`;

            badge.textContent = `${queue.length} Menunggu Validasi`;
            badge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200';

            card.innerHTML = `
                <div class="flex items-center justify-between">
                    <strong class="text-stone-900">${item.name}</strong>
                    <span class="font-mono text-[10px] text-stone-500">Calon: ${nextSid}</span>
                </div>
                <div class="text-[11px] text-stone-600 space-y-0.5">
                    <p>Alamat: ${item.address} • Anggota: <strong>${item.familySize} Jiwa</strong></p>
                    <p>Perkiraan Kebutuhan Pangan: <strong class="text-emerald-800 font-mono">${item.monthlyFoodNeedKg} Kg/bln</strong> (Peran: ${item.role})</p>
                </div>
                <div class="flex items-center gap-2 pt-1.5 border-t border-stone-100">
                    <button type="button" onclick="approveNewKk('${item.id}')" class="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] transition flex items-center justify-center gap-1 cursor-pointer">
                        <i class="fa-solid fa-check"></i> Verifikasi &amp; Terbitkan ${nextSid}
                    </button>
                    <button type="button" onclick="rejectNewKk('${item.id}')" class="py-1.5 px-2.5 rounded-lg border border-stone-300 text-stone-600 hover:bg-stone-100 text-[11px] font-semibold transition cursor-pointer">
                        Tolak
                    </button>
                </div>
            `;
        }

        window.approveNewKk = function(pendingIdOrName) {
            const queue = window.appState.pendingNewKks || [];
            let idx = queue.findIndex(x => x.id === pendingIdOrName || x.name === pendingIdOrName);
            const item = idx !== -1 ? queue.splice(idx, 1)[0] : {
                name: pendingIdOrName || 'Warga Baru RT 13',
                nik: `187201150985${String(window.appState.members.length + 1).padStart(4, '0')}`,
                address: 'Blok C No. 12 RT 13',
                role: 'KONSUMEN',
                familySize: 4,
                monthlyFoodNeedKg: 64,
                needs: { beras: 30, sayur: 12, telur: 6, ikan: 6, ayam: 4, tempe: 6 },
                commodity: '-',
                capacityKg: 0,
                distanceKm: 0.25
            };

            const D = window.SiPanganDomain;
            const newSid = D ? D.generateNextSid(window.appState.members) : `SID-RT13-${String((window.appState.members || []).length + 1).padStart(3, '0')}`;
            const parsedSidNum = parseInt(newSid.split('-')[2] || '41', 10);
            const newSidShort = `SID-${1300 + parsedSidNum}`;
            const cleanNik = (item.nik && item.nik.length >= 10) ? item.nik : `187201150985${String(parsedSidNum).padStart(4, '0')}`;

            const newMember = {
                sid: newSid,
                sidShort: newSidShort,
                name: item.name,
                publicName: `Warga ${newSid} (${item.name.substring(0, 6)}...)`,
                nikHash: Math.random().toString(16).substring(2, 10),
                maskedNik: cleanNik.substring(0, 6) + '********' + cleanNik.slice(-2),
                rawNik: cleanNik,
                pinCode: '1234',
                role: item.role || 'KONSUMEN',
                isDualRole: item.role === 'PRODUSEN',
                verifiedProducerByAdmin: item.role === 'PRODUSEN',
                producerCommodity: item.commodity || '-',
                capacityKg: Number(item.capacityKg || 0),
                harvestCycleWeekly: item.role === 'PRODUSEN' ? 'Panen Rutin Setiap Minggu' : '-',
                familySize: Number(item.familySize || 4),
                monthlyIncome: 3000000,
                monthlyFoodNeedKg: Number(item.monthlyFoodNeedKg || 64),
                needs: item.needs || { beras: 30, sayur: 12, telur: 6, ikan: 6, ayam: 4, tempe: 6 },
                socialTier: 'MANDIRI',
                aiScore: 32,
                aidReceivedThisMonth: false,
                distanceKm: Number(item.distanceKm || 0.25),
                walletEarned: 0,
                subsidyReceivedKg: 0,
                address: item.address || 'RT 13 Yosomulyo'
            };

            window.appState.members.push(newMember);
            window.membersData = window.appState.members;
            if (D) D.auditAndFlagAppState(window.appState);

            if (typeof musyawarahTransparencyState !== 'undefined' && Array.isArray(musyawarahTransparencyState.activities)) {
                musyawarahTransparencyState.activities.unshift({
                    id: `act-newkk-${Date.now()}`,
                    time: 'Baru saja',
                    category: 'Verifikasi SID Baru',
                    description: `Admin RT 13 memverifikasi & menerbitkan identitas ${newSid} atas nama ${newMember.name} (${newMember.familySize} Jiwa • ${newMember.monthlyFoodNeedKg} Kg/bln). Total kini ${window.appState.members.length} KK.`,
                    isNew: true
                });
            }

            renderAll();
            syncAllDataToSupabaseNow(false);
            showToast('Verifikasi Sukses & Database Terupdate!', `${newMember.name} resmi terdaftar sebagai ${newSid}. Total warga kini ${window.appState.members.length} KK!`, 'success');
        };

        window.rejectNewKk = function(pendingId) {
            const queue = window.appState.pendingNewKks || [];
            if (queue.length > 0) queue.shift();
            renderPendingVerificationCards();
            syncAllDataToSupabaseNow(false);
            showToast('Pengajuan Ditolak', 'Data dikembalikan ke pemohon untuk perbaikan berkas.', 'warning');
        };

        // --- 9.4b FITUR WARGA PERBARUI DATA KK SENDIRI (TERKUNCI KE AKUN LOGIN + VERIFIKASI ADMIN) ---
        window.switchProfileRoleMode = function(targetRole) {
            const activeSid = window.appState?.activeUserSid;
            const members = window.appState?.members || [];
            const member = members.find(m => m.sid === activeSid);
            if (!member) return;

            // Hanya akun Produsen sah (dual-role) yang memiliki izin berganti mode antara Produsen dan Konsumen
            const isProd = typeof window.isProducerMember === 'function' ? window.isProducerMember(member) : (member.role === 'PRODUSEN');
            if (!isProd) {
                showToast("Akun Konsumen Murni", "Akun Anda terdaftar sebagai 100% Konsumen Rumah Tangga. Jika mulai memanen pekarangan, ajukan peran Produsen melalui tombol 'Ubah Data Keluarga & Pangan'.", "info");
                return;
            }

            window.appState.activeRole = targetRole;
            if (typeof savePwaAuthSession === 'function') {
                savePwaAuthSession(true);
            }
            saveStateToLocal();
            setActiveRole(targetRole);
            if (typeof renderAll === 'function') {
                renderAll();
            }
            switchTab('tab-sid');

            showToast(
                targetRole === 'PRODUSEN' ? 'Mode Produsen Aktif' : 'Mode Konsumen Aktif',
                targetRole === 'PRODUSEN'
                    ? `Berpindah ke Halaman Kelola Stok & Panen (${member.name}).`
                    : `Berpindah ke Halaman Belanja Komoditas (${member.name}).`,
                'success'
            );
        };

        window.addProducerGardenCommodity = function(e) {
            if (e) e.preventDefault();
            const activeSid = window.appState?.activeUserSid;
            const member = (window.appState?.members || []).find(m => m.sid === activeSid);
            if (!member) return;

            const commName = String(document.getElementById('profileNewCommName')?.value || '').trim();
            const commCategory = document.getElementById('profileNewCommCategory')?.value || 'Sayur Pekarangan';
            const commStock = Math.max(1, Number(document.getElementById('profileNewCommStock')?.value) || 15);

            if (!commName) {
                showToast('Nama Komoditas Kosong', 'Masukkan nama hasil panen pekarangan (contoh: Sayur Kangkung).', 'warning');
                return;
            }

            // Cari patokan harga adil Bapanas
            let fairPrice = 5000;
            const intelKeys = Object.keys(LAMPUNG_MARKET_INTELLIGENCE || {});
            const matchedKey = intelKeys.find(k => k.toLowerCase().includes(commName.toLowerCase()) || commName.toLowerCase().includes(k.toLowerCase()));
            if (matchedKey && LAMPUNG_MARKET_INTELLIGENCE[matchedKey]) {
                const info = LAMPUNG_MARKET_INTELLIGENCE[matchedKey];
                fairPrice = info.recommendedPrice || info.fairPrice || Math.round(((info.pengepulPrice || 3000) + (info.marketLampungPrice || 7000)) / 2);
            }

            member.isDualRole = true;
            if (!member.producerCommodity || member.producerCommodity === '-') {
                member.producerCommodity = commName;
            } else if (!member.producerCommodity.toLowerCase().includes(commName.toLowerCase())) {
                member.producerCommodity = member.producerCommodity + ', ' + commName;
            }
            member.capacityKg = (Number(member.capacityKg) || 0) + commStock;

            // Simpan komoditas terdaftar ke profil produsen
            member.registeredCommodities = Array.isArray(member.registeredCommodities) ? member.registeredCommodities : [];
            if (!member.registeredCommodities.some(c => (typeof c === 'string' ? c : c.name).toLowerCase() === commName.toLowerCase())) {
                member.registeredCommodities.push({
                    name: commName,
                    category: commCategory,
                    stock: commStock
                });
            }

            window.appState.listings.unshift({
                id: 'list-' + Date.now(),
                producerSid: member.sid,
                producerName: member.name,
                commodity: commName,
                category: commCategory,
                unit: 'Kg',
                initialHarvestKg: commStock,
                availableStockKg: commStock,
                localAbsorbedKg: 0,
                unabsorbedSurplusKg: 0,
                fairPrice: fairPrice,
                marketPrice: Math.round((fairPrice * 1.3) / 500) * 500,
                tengkulakPrice: Math.round((fairPrice * 0.75) / 500) * 500,
                harvestDate: 'Hari Ini',
                freshnessWindow: 'Segar Panen Pagi',
                freshnessDaysRemaining: 4,
                location: member.address || 'RT 13 Yosomulyo',
                distanceKm: member.distanceKm || 0.12,
                icon: commCategory.includes('Lauk') ? 'fa-fish' : commCategory.includes('Beras') ? 'fa-wheat-awn' : 'fa-seedling',
                description: `Hasil panen segar ${commName} dari pekarangan ${member.name} (${member.address || 'RT 13'}). (Harga adil otomatis Bapanas).`,
                isDemoListing: Boolean(member.isDemoAccount)
            });

            saveStateToLocal();
            if (typeof syncAllDataToSupabaseNow === 'function') syncAllDataToSupabaseNow(false);
            renderAll();
            if (typeof populateProducerDropdown === 'function') populateProducerDropdown();
            if (typeof handleProducerSelectionChange === 'function') handleProducerSelectionChange();
            if (typeof renderPerProducerAiForecast === 'function') renderPerProducerAiForecast();
            showToast('Komoditas Ditambahkan', `${commName} (${commStock} Kg) berhasil didaftarkan ke kebun Anda. Harga adil dihitung otomatis dari data Bapanas saat dipasarkan.`, 'success');
        };

        window.isMyNikRevealed = false;
        window.toggleMyNik = function() {
            window.isMyNikRevealed = !window.isMyNikRevealed;
            const el = document.getElementById('myMaskedNikDisplay');
            const eye = document.getElementById('myMaskedNikEyeIcon');
            const activeSid = window.appState?.activeUserSid;
            const member = (window.appState?.members || []).find(m => m.sid === activeSid);
            if (!el || !member) return;

            const raw = member.rawNik || member.nik || '1872011509850011';
            const masked = member.maskedNik || (String(raw).substring(0, 6) + '******' + String(raw).slice(-4));

            if (window.isMyNikRevealed) {
                el.textContent = raw;
                if (eye) eye.className = 'fa-solid fa-eye-slash text-emerald-700';
            } else {
                el.textContent = masked;
                if (eye) eye.className = 'fa-solid fa-eye text-slate-500';
            }
        };

        window.renderMyOwnKkSummaryCard = function renderMyOwnKkSummaryCard() {
            window.isMyNikRevealed = false;
            const card = document.getElementById('myOwnKkSummaryCard');
            if (!card) return;

            const activeSid = window.appState?.activeUserSid;
            const member = activeSid ? (window.appState?.members || []).find(m => m.sid === activeSid) : null;

            const sidDirCard = document.getElementById('sidDirectoryTableCard');
            const sidTopAdminCard = document.getElementById('sidTopAdminCard');
            const sidRegCard = document.getElementById('sidRegistrationFormCard');

            // Jika login sebagai Admin RT: Sembunyikan kartu pribadi, tampilkan direktori 40 KK (Point 8 & 9)
            if (window.appState.isAdminLoggedIn || window.appState.activeRole === 'ADMIN' || activeSid === 'ADMIN-RT13') {
                card.innerHTML = '';
                card.classList.add('hidden');
                if (sidTopAdminCard) sidTopAdminCard.classList.remove('hidden');
                if (sidDirCard) sidDirCard.classList.remove('hidden');
                if (sidRegCard) sidRegCard.classList.add('hidden');
                if (typeof renderMembersTable === 'function') renderMembersTable();
                return;
            }

            // Untuk Konsumen & Produsen (baik di Laptop maupun Mobile): SEMBUNYIKAN Tabel 40 KK Admin agar tampilan konsisten! (Point 9)
            if (sidTopAdminCard) sidTopAdminCard.classList.add('hidden');
            if (sidDirCard) sidDirCard.classList.add('hidden');
            if (sidRegCard) sidRegCard.classList.add('hidden');

            if (!member) {
                card.innerHTML = '';
                card.classList.add('hidden');
                return;
            }
            card.classList.remove('hidden');

            const isProducerUser = Boolean(member.isDualRole && member.role === 'PRODUSEN');
            const isCurrentlyProducer = isProducerUser && window.appState.activeRole === 'PRODUSEN';
            const roleLabel = isProducerUser
                ? (isCurrentlyProducer ? 'Penjual Hasil Kebun (Produsen)' : 'Pembeli Pangan (Konsumen)')
                : 'Konsumen Rumah Tangga';
            const nextRoleTarget = isCurrentlyProducer ? 'KONSUMEN' : 'PRODUSEN';
            const switchBtnLabel = isCurrentlyProducer
                ? 'Buka Pasar Warga (Mode Pembeli)'
                : 'Buka Lapak Kebun (Mode Penjual)';

            const D = window.SiPanganDomain;
            const pendingUpd = (window.appState?.pendingKkUpdates || []).find(u => u.sid === activeSid);
            const n = D ? D.getEffectiveMemberNeeds(member) : {
                beras: member.needs?.beras ?? 30,
                sayur: member.needs?.sayur ?? 12,
                telur: member.needs?.telur ?? 6,
                ikan: member.needs?.ikan ?? 6,
                ayam: member.needs?.ayam ?? 4,
                tempe: member.needs?.tempe ?? 6,
                total: member.monthlyFoodNeedKg || 64
            };
            const calculatedTotalNeedKg = D ? D.getMemberConsistentMonthlyNeedKg(member) : n.total;

            const myGardenListings = (window.appState.listings || []).filter(l => l.producerSid === member.sid);

            // Sembunyikan Komoditas Pekarangan & Form Tambah Komoditas saat Mode Konsumen aktif (Task 4.1)
            const producerGardenSectionHtml = isCurrentlyProducer ? `
                <!-- KOMODITAS PEKARANGAN YANG DIHASILKAN (KHUSUS MODE PRODUSEN - TASK 4.1) -->
                <div class="bg-white p-4 sm:p-5 rounded-2xl border-2 border-emerald-200 space-y-4">
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-stone-100 pb-3">
                        <div>
                            <h4 class="font-bold text-sm sm:text-base text-stone-900 flex items-center gap-2">
                                <i class="fa-solid fa-seedling text-emerald-600"></i>
                                Komoditas Pekarangan yang Dihasilkan
                            </h4>
                            <p class="text-xs text-stone-500">Daftar tanaman/ternak pekarangan Anda yang tampil di Pasar Warga.</p>
                        </div>
                        <span class="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold self-start sm:self-center">
                            ${myGardenListings.filter(x => !x.isModerated).length} Komoditas Aktif
                        </span>
                    </div>

                    <!-- Daftar Komoditas Kebun Saat Ini -->
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        ${myGardenListings.length > 0 ? myGardenListings.map(item => `
                            <div class="p-3 rounded-xl ${item.isModerated ? 'bg-rose-50/70 border-rose-300' : 'bg-stone-50 border-stone-200'} border flex flex-col gap-2">
                                <div class="flex items-center justify-between gap-2">
                                    <div class="min-w-0">
                                        <strong class="text-xs sm:text-sm text-stone-900 block truncate">${item.commodity}</strong>
                                        <span class="text-[11px] font-mono text-forest-800 font-semibold">Stok: ${item.availableStockKg} Kg • ${formatRupiah(item.fairPrice)}/Kg</span>
                                    </div>
                                    <div class="flex items-center gap-1.5 shrink-0">
                                        <button type="button" onclick="openEditListingModal('${item.id}')"
                                            class="px-2.5 py-1.5 rounded-lg bg-white hover:bg-amber-50 border border-stone-300 text-stone-700 font-bold text-xs cursor-pointer">
                                            <i class="fa-solid fa-pen text-amber-600 mr-1"></i>Ubah
                                        </button>
                                        <button type="button" onclick="deleteListing('${item.id}')"
                                            class="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-bold text-xs cursor-pointer"
                                            title="Hapus Komoditas">
                                            <i class="fa-solid fa-trash-can text-rose-600"></i>
                                        </button>
                                    </div>
                                </div>
                                ${item.isModerated ? `
                                    <div class="px-2.5 py-1.5 rounded-lg bg-rose-100 border border-rose-200 text-[11px] text-rose-900">
                                        <strong class="font-bold"><i class="fa-solid fa-eye-slash mr-1"></i>Dinonaktifkan Sementara oleh Pengurus RT:</strong> ${item.moderationReason || 'Sedang ditinjau pengurus'}
                                    </div>
                                ` : ''}
                            </div>
                        `).join('') : `
                            <div class="col-span-full p-3 rounded-xl bg-stone-50 border border-stone-200 text-xs text-stone-500 text-center">
                                Belum ada komoditas yang ditambahkan. Silakan tambahkan komoditas di bawah ini.
                            </div>
                        `}
                    </div>

                    <!-- Form Mudah Tambah Komoditas Pekarangan Baru -->
                    <form onsubmit="addProducerGardenCommodity(event)" class="p-3.5 rounded-xl bg-emerald-50/50 border border-emerald-200 space-y-3">
                        <span class="text-xs font-bold text-emerald-950 block">
                            <i class="fa-solid fa-circle-plus text-emerald-700 mr-1"></i>Tambah Komoditas Pekarangan Baru:
                        </span>
                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                                <label class="block text-[11px] font-semibold text-stone-600 mb-1">Nama Komoditas Kebun *</label>
                                <input type="text" id="profileNewCommName" required placeholder="Cth: Sayur Kangkung / Bayam / Lele"
                                    class="w-full h-11 px-3 rounded-xl border border-stone-300 bg-white text-stone-900 font-semibold focus:outline-none focus:border-forest-700">
                            </div>
                            <div>
                                <label class="block text-[11px] font-semibold text-stone-600 mb-1">Kategori</label>
                                <select id="profileNewCommCategory"
                                    class="w-full h-11 px-2.5 rounded-xl border border-stone-300 bg-white text-stone-900 font-semibold focus:outline-none focus:border-forest-700">
                                    <option value="Sayur Pekarangan">Sayur Pekarangan</option>
                                    <option value="Lauk & Protein">Lauk / Ikan / Telur</option>
                                    <option value="Beras & Padi">Beras &amp; Padi</option>
                                    <option value="Olahan Pangan">Olahan Pangan</option>
                                </select>
                            </div>
                            <div>
                                <label class="block text-[11px] font-semibold text-stone-600 mb-1">Estimasi Stok Panen (Kg) *</label>
                                <input type="number" id="profileNewCommStock" min="1" value="20" required
                                    class="w-full h-11 px-3 rounded-xl border border-stone-300 bg-white font-mono font-bold text-stone-900 focus:outline-none focus:border-forest-700">
                            </div>
                        </div>
                        <p class="text-[11px] text-emerald-800">
                            <i class="fa-solid fa-circle-info mr-1"></i>Harga adil tidak perlu diisi manual di profil. Sistem otomatis memuat patokan <strong>Harga Adil Bapanas</strong> (antara harga tengkulak dan pasar induk) saat komoditas diposting di pasar.
                        </p>
                        <button type="submit"
                            class="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer">
                            <i class="fa-solid fa-plus"></i>
                            <span>Simpan Komoditas ke Kebun Saya</span>
                        </button>
                    </form>
                </div>
            ` : '';

            const rawNikVal = member.rawNik || member.nik || '1872011509850011';
            const maskedNikVal = member.maskedNik || (String(rawNikVal).substring(0, 6) + '******' + String(rawNikVal).slice(-4));
            const phoneVal = member.phone || ('08127123' + String(member.sid.replace(/[^0-9]/g, '')).padStart(4, '0'));

            card.innerHTML = `
                <div class="space-y-4">
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-emerald-200/70 pb-4">
                        <div class="space-y-1">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${isCurrentlyProducer ? 'bg-[#9A3412] text-white' : 'bg-forest-800 text-white'} flex items-center gap-1">
                                    <i class="fa-solid fa-user"></i> ${isCurrentlyProducer ? 'Profil Produsen KWT' : 'Profile Saya'}
                                </span>
                                ${pendingUpd ? `
                                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                        <i class="fa-solid fa-clock mr-1"></i> Menunggu Validasi Admin (${pendingUpd.newFamilySize} Jiwa • ${pendingUpd.newFoodNeedKg} Kg/bln)
                                    </span>
                                ` : `
                                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#E8F5E9] text-[#0F5132] border border-emerald-200">
                                        <i class="fa-solid fa-circle-check mr-1"></i> Akun Terverifikasi
                                    </span>
                                `}
                            </div>
                            <h3 class="serif-heading text-xl font-bold text-stone-900">
                                ${member.name}
                            </h3>
                        </div>

                        <div class="flex flex-wrap items-center gap-2 shrink-0">
                            <button type="button" onclick="openCitizenSelfUpdateModal()"
                                class="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-forest-800 hover:bg-forest-900 text-white font-bold text-xs shadow-sm transition flex items-center justify-center gap-2 cursor-pointer">
                                <i class="fa-solid fa-pen-to-square text-emerald-300"></i>
                                <span>Ubah Data Keluarga &amp; Pangan</span>
                            </button>
                        </div>
                    </div>

                    <!-- KOTAK IDENTITAS KEAMANAN TINGGI (SID -> NIK MASKED DENGAN TOGGLE MATA -> ALAMAT -> NOMOR WHATSAPP) -->
                    <div class="space-y-2 bg-[#F7FAF8] p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 text-xs">
                        <div class="flex justify-between items-center">
                            <span class="text-slate-500 font-semibold">ID Keluarga (SID):</span>
                            <span class="font-mono font-extrabold text-[#0F5132] bg-[#E8F5E9] px-2.5 py-0.5 rounded-lg border border-emerald-200">
                                ${member.sid}
                            </span>
                        </div>
                        <div class="flex justify-between items-center">
                            <span class="text-slate-500 font-semibold">NIK Kepala Keluarga:</span>
                            <div class="flex items-center gap-2">
                                <span id="myMaskedNikDisplay" class="font-mono font-bold text-slate-800 text-xs tracking-wider">
                                    ${maskedNikVal}
                                </span>
                                <button type="button" onclick="toggleMyNik()" title="Tampilkan / Sembunyikan NIK Lengkap"
                                    class="p-1 px-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 text-xs transition cursor-pointer shadow-2xs flex items-center gap-1">
                                    <i id="myMaskedNikEyeIcon" class="fa-solid fa-eye text-slate-500"></i>
                                </button>
                            </div>
                        </div>
                        <div class="pt-1.5 border-t border-slate-200/60 flex justify-between items-center flex-wrap gap-1 text-slate-700">
                            <span class="text-slate-500 font-semibold">Alamat Domisili:</span>
                            <span class="font-bold text-slate-800">📍 ${member.address || 'RT 13 Yosomulyo, Kota Metro'}</span>
                        </div>
                        <div class="pt-1 border-t border-slate-200/60 flex justify-between items-center flex-wrap gap-1 text-slate-700">
                            <span class="text-slate-500 font-semibold">Nomor WhatsApp:</span>
                            <span class="font-mono font-bold text-emerald-800">📱 ${phoneVal}</span>
                        </div>
                    </div>

                    <!-- KOTAK PINDAH PERAN (HANYA MUNCUL PADA AKUN PRODUSEN YANG MEMILIKI DUAL-ROLE) -->
                    ${isProducerUser ? `
                        <div class="p-3 sm:p-4 rounded-2xl bg-gradient-to-r from-amber-50 via-white to-emerald-50 border-2 border-amber-300 shadow-2xs">
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                <button type="button" onclick="switchProfileRoleMode('KONSUMEN')"
                                    class="py-3 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer ${!isCurrentlyProducer ? 'bg-emerald-700 text-white shadow-sm ring-2 ring-emerald-300' : 'bg-white hover:bg-emerald-50 text-stone-700 border border-stone-300'}">
                                    <i class="fa-solid fa-basket-shopping"></i>
                                    <span>Mode Konsumen (Belanja Pasar) ${!isCurrentlyProducer ? '• AKTIF' : ''}</span>
                                </button>
                                <button type="button" onclick="switchProfileRoleMode('PRODUSEN')"
                                    class="py-3 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer ${isCurrentlyProducer ? 'bg-[#9A3412] text-white shadow-sm ring-2 ring-amber-400' : 'bg-white hover:bg-amber-50 text-stone-700 border border-stone-300'}">
                                    <i class="fa-solid fa-seedling"></i>
                                    <span>Mode Produsen (Kelola Kebun &amp; AI) ${isCurrentlyProducer ? '• AKTIF' : ''}</span>
                                </button>
                            </div>
                        </div>
                    ` : ''}

                    ${producerGardenSectionHtml}

                    ${!isCurrentlyProducer ? `
                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-center">
                            <div class="p-3.5 rounded-xl bg-white border border-stone-200 shadow-2xs">
                                <span class="text-xs text-stone-500 block">Tampilan Saat Ini</span>
                                <strong class="text-sm font-bold text-emerald-800">${roleLabel}</strong>
                            </div>
                            <div class="p-3.5 rounded-xl bg-white border border-stone-200 shadow-2xs">
                                <span class="text-xs text-stone-500 block">Jumlah Anggota KK</span>
                                <strong class="font-mono text-base font-extrabold text-stone-900">Jumlah Anggota KK: ${member.familySize || 4} Jiwa</strong>
                            </div>
                            <div class="p-3.5 rounded-xl bg-white border border-stone-200 shadow-2xs">
                                <span class="text-xs text-stone-500 block">Kebutuhan Pangan Keluarga</span>
                                <strong class="font-mono text-base font-extrabold text-forest-800">Kebutuhan Pangan: ${calculatedTotalNeedKg} Kg/Bulan</strong>
                            </div>
                        </div>

                        <div class="bg-white p-4 rounded-xl border border-stone-200 space-y-2.5">
                            <span class="text-xs font-bold text-stone-800 block">Rincian Kebutuhan Pangan Keluarga (Per Bulan — Total ${calculatedTotalNeedKg} Kg):</span>
                            <div class="grid grid-cols-2 sm:grid-cols-6 gap-2 text-center text-xs">
                                <div class="p-2.5 rounded-lg bg-stone-50 border border-stone-200">
                                    <span class="text-stone-500 block">🍚 Beras</span>
                                    <strong class="font-mono font-bold text-stone-900">${n.beras} Kg</strong>
                                </div>
                                <div class="p-2.5 rounded-lg bg-stone-50 border border-stone-200">
                                    <span class="text-stone-500 block">🥬 Sayur</span>
                                    <strong class="font-mono font-bold text-stone-900">${n.sayur} Kg</strong>
                                </div>
                                <div class="p-2.5 rounded-lg bg-stone-50 border border-stone-200">
                                    <span class="text-stone-500 block">🥚 Telur</span>
                                    <strong class="font-mono font-bold text-stone-900">${n.telur} Kg</strong>
                                </div>
                                <div class="p-2.5 rounded-lg bg-stone-50 border border-stone-200">
                                    <span class="text-stone-500 block">🐟 Ikan</span>
                                    <strong class="font-mono font-bold text-stone-900">${n.ikan} Kg</strong>
                                </div>
                                <div class="p-2.5 rounded-lg bg-stone-50 border border-stone-200">
                                    <span class="text-stone-500 block">🍗 Ayam</span>
                                    <strong class="font-mono font-bold text-stone-900">${n.ayam} Kg</strong>
                                </div>
                                <div class="p-2.5 rounded-lg bg-stone-50 border border-stone-200">
                                    <span class="text-stone-500 block">🫘 Tempe</span>
                                    <strong class="font-mono font-bold text-stone-900">${n.tempe} Kg</strong>
                                </div>
                            </div>
                        </div>
                    ` : ''}
                </div>
            `;
        }

        window.openCitizenSelfUpdateModal = function() {
            const activeSid = window.appState?.activeUserSid || 'SID-RT13-002';
            const member = (window.appState?.members || []).find(m => m.sid === activeSid);
            if (!member) {
                showToast('Silakan Login Terlebih Dahulu', 'Pilih identitas keluarga Anda untuk memperbarui data KK.', 'warning');
                switchTab('tab-konsep');
                return;
            }

            const D = window.SiPanganDomain;
            const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
            const hdrSid = document.getElementById('selfUpdateLockedHeaderSid');
            if (hdrSid) hdrSid.textContent = `${member.name} (${member.sid})`;

            setVal('selfUpdateSid', member.sid);
            setVal('selfUpdateMaskedNik', member.maskedNik || '187201********02');
            setVal('selfUpdateName', member.name);
            setVal('selfUpdateAddress', member.address || 'RT 13 Yosomulyo');
            setVal('selfUpdateFamilySize', member.familySize || 4);

            // Hitung ulang total dari 6 rincian tanpa memutasi state tersimpan sampai klik Simpan (Task 2.1 / 3.2)
            const eff = D ? D.getEffectiveMemberNeeds(member) : {
                beras: member.needs?.beras ?? 30,
                sayur: member.needs?.sayur ?? 12,
                telur: member.needs?.telur ?? 6,
                ikan: member.needs?.ikan ?? 6,
                ayam: member.needs?.ayam ?? 4,
                tempe: member.needs?.tempe ?? 6
            };
            setVal('selfUpdateNeedBeras', eff.beras);
            setVal('selfUpdateNeedSayur', eff.sayur);
            setVal('selfUpdateNeedTelur', eff.telur);
            setVal('selfUpdateNeedIkan', eff.ikan);
            setVal('selfUpdateNeedAyam', eff.ayam);
            setVal('selfUpdateNeedTempe', eff.tempe);
            window.syncSelfUpdateNeedsTotal();

            const roleVal = (member.role === 'PRODUSEN' && member.isDualRole) ? 'PRODUSEN' : 'KONSUMEN';
            setVal('selfUpdateRole', roleVal);
            setVal('selfUpdateCommodity', member.producerCommodity && member.producerCommodity !== '-' ? member.producerCommodity : 'Sayur Pekarangan KWT');
            setVal('selfUpdateCapacityKg', member.capacityKg || 30);
            setVal('selfUpdatePhone', member.phone || ('08127123' + String(member.sid.replace(/[^0-9]/g, '')).padStart(4, '0')));
            setVal('selfUpdateReason', 'Pembaruan jumlah anggota keluarga & kebutuhan konsumsi pangan bulanan');

            const prodBox = document.getElementById('selfUpdateProdBox');
            if (prodBox) prodBox.classList.toggle('hidden', roleVal !== 'PRODUSEN');

            openModal('modalCitizenSelfUpdateKk');
        };

        window.autoFillSelfUpdateNeeds = function(jiwaVal) {
            const jiwa = Math.max(1, Number(jiwaVal) || 4);
            const beras = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.beras);
            const sayur = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.sayur);
            const telur = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.telur);
            const ikan = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.ikan);
            const ayam = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.ayam);
            const tempe = Math.round(jiwa * BAPANAS_STANDARDS_PER_CAPITA_MONTH.tempe);

            const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
            setVal('selfUpdateNeedBeras', beras);
            setVal('selfUpdateNeedSayur', sayur);
            setVal('selfUpdateNeedTelur', telur);
            setVal('selfUpdateNeedIkan', ikan);
            setVal('selfUpdateNeedAyam', ayam);
            setVal('selfUpdateNeedTempe', tempe);
            window.syncSelfUpdateNeedsTotal();
        };

        window.syncSelfUpdateNeedsTotal = function() {
            const D = window.SiPanganDomain;
            const rawNeeds = {
                beras: document.getElementById('selfUpdateNeedBeras')?.value,
                sayur: document.getElementById('selfUpdateNeedSayur')?.value,
                telur: document.getElementById('selfUpdateNeedTelur')?.value,
                ikan: document.getElementById('selfUpdateNeedIkan')?.value,
                ayam: document.getElementById('selfUpdateNeedAyam')?.value,
                tempe: document.getElementById('selfUpdateNeedTempe')?.value
            };
            const total = D
                ? D.calcFamilyNeedsTotal(rawNeeds)
                : Object.values(rawNeeds).reduce((s, v) => { const num = Number(v); return s + (Number.isFinite(num) && num > 0 ? num : 0); }, 0);
            const totalEl = document.getElementById('selfUpdateTotalNeedKg');
            if (totalEl) totalEl.value = total;
            return total;
        };

        window.handleSubmitCitizenSelfUpdate = function(e) {
            if (e && e.preventDefault) e.preventDefault();
            const activeSid = window.appState?.activeUserSid || 'SID-RT13-002';
            const submittedSid = document.getElementById('selfUpdateSid')?.value;

            // Proteksi Ketat: Warga HANYA boleh mengubah data milik akun loginnya sendiri!
            if (submittedSid !== activeSid) {
                showToast('Akses Ditolak!', 'Anda hanya diizinkan memperbarui data KK milik akun Anda sendiri.', 'error');
                return;
            }

            const member = (window.appState?.members || []).find(m => m.sid === activeSid);
            if (!member) return;

            const D = window.SiPanganDomain;
            const parseZeroSafe = id => {
                const v = Number(document.getElementById(id)?.value);
                return Number.isFinite(v) && v > 0 ? Math.round(v * 10) / 10 : 0;
            };
            const newNeeds = {
                beras: parseZeroSafe('selfUpdateNeedBeras'),
                sayur: parseZeroSafe('selfUpdateNeedSayur'),
                telur: parseZeroSafe('selfUpdateNeedTelur'),
                ikan: parseZeroSafe('selfUpdateNeedIkan'),
                ayam: parseZeroSafe('selfUpdateNeedAyam'),
                tempe: parseZeroSafe('selfUpdateNeedTempe')
            };
            const newTotalKg = D ? D.calcFamilyNeedsTotal(newNeeds) : (newNeeds.beras + newNeeds.sayur + newNeeds.telur + newNeeds.ikan + newNeeds.ayam + newNeeds.tempe);
            const newFamilySize = Math.max(1, Number(document.getElementById('selfUpdateFamilySize')?.value || 4));
            const newName = (document.getElementById('selfUpdateName')?.value || member.name).trim();
            const newAddress = (document.getElementById('selfUpdateAddress')?.value || member.address).trim();
            const newPhone = (document.getElementById('selfUpdatePhone')?.value || member.phone || '').trim();

            const updateRequest = {
                id: `upd-kk-${Date.now()}`,
                sid: member.sid,
                name: newName,
                oldFamilySize: member.familySize || 4,
                newFamilySize,
                oldFoodNeedKg: D ? D.getMemberConsistentMonthlyNeedKg(member) : (member.monthlyFoodNeedKg || 64),
                newFoodNeedKg: newTotalKg,
                newAddress,
                newRole: document.getElementById('selfUpdateRole')?.value || member.role,
                newCommodity: (document.getElementById('selfUpdateCommodity')?.value || member.producerCommodity || 'Sayur Pekarangan').trim(),
                newCapacityKg: Math.max(0, Number(document.getElementById('selfUpdateCapacityKg')?.value || member.capacityKg || 30)),
                newPhone,
                newNeeds,
                reason: (document.getElementById('selfUpdateReason')?.value || 'Pembaruan data keluarga').trim(),
                requestedAt: 'Baru saja'
            };

            // Simpan perubahan kebutuhan pangan keluarga milik sendiri secara konsisten + catat antrean verifikasi Admin (Task 2.1 / 3.2)
            member.name = newName;
            member.address = newAddress;
            member.familySize = newFamilySize;
            member.needs = { ...newNeeds };
            member.monthlyFoodNeedKg = newTotalKg;
            if (newPhone) member.phone = newPhone;

            window.appState.pendingKkUpdates = (window.appState.pendingKkUpdates || []).filter(u => u.sid !== member.sid);
            window.appState.pendingKkUpdates.unshift(updateRequest);

            closeModal('modalCitizenSelfUpdateKk');
            saveStateToLocal();
            renderAll();
            renderMyOwnKkSummaryCard();
            renderPendingUpdateVerificationCards();
            syncAllDataToSupabaseNow(false);

            showToast(
                'Data Keluarga Tersimpan!',
                `Rincian kebutuhan pangan ${updateRequest.name} (${newFamilySize} Jiwa • ${newTotalKg} Kg/Bulan) berhasil disimpan dan tercatat untuk verifikasi Pengurus RT 13.`,
                'success'
            );
        };

        window.renderPendingUpdateVerificationCards = function renderPendingUpdateVerificationCards() {
            const queue = window.appState.pendingKkUpdates || [];
            const badge = document.getElementById('pendingUpdateBadge');
            const card = document.getElementById('pendingUpdateCard');
            if (!badge || !card) return;

            if (queue.length === 0) {
                badge.textContent = '0 Pengajuan Update';
                badge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
                card.innerHTML = `
                    <div class="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs">
                        <i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i> Seluruh pengajuan pembaruan data KK warga telah diverifikasi dan dimutakhirkan di sistem.
                    </div>
                `;
                return;
            }

            const item = queue[0];
            badge.textContent = `${queue.length} Pengajuan Update`;
            badge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200';

            card.innerHTML = `
                <div class="flex items-center justify-between gap-2">
                    <strong class="text-stone-900">${item.name} (${item.sid})</strong>
                    <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">${item.requestedAt || 'Menunggu'}</span>
                </div>
                <div class="text-[11px] text-stone-600 space-y-1 pt-0.5">
                    <p><strong>Alasan Warga:</strong> ${item.reason}</p>
                    <p><strong>Perubahan Data:</strong> Anggota KK <span class="font-mono font-bold text-stone-900">${item.oldFamilySize} &rarr; ${item.newFamilySize} Jiwa</span> • Kebutuhan Pangan <span class="font-mono font-bold text-emerald-800">${item.oldFoodNeedKg} &rarr; ${item.newFoodNeedKg} Kg/bln</span></p>
                    ${item.newRole === 'PRODUSEN' ? `<p class="text-amber-800 font-semibold"><i class="fa-solid fa-seedling mr-1"></i>Peran Produsen: ${item.newCommodity} (${item.newCapacityKg} Kg/bln)</p>` : ''}
                </div>
                <div class="flex items-center gap-2 pt-1.5 border-t border-stone-100">
                    <button type="button" onclick="approveMemberUpdate('${item.sid}')" class="flex-1 py-1.5 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold text-[11px] transition flex items-center justify-center gap-1 cursor-pointer">
                        <i class="fa-solid fa-check"></i> Setujui &amp; Perbarui SID
                    </button>
                    <button type="button" onclick="rejectMemberUpdate('${item.sid}')" class="py-1.5 px-2.5 rounded-lg border border-stone-300 text-stone-600 hover:bg-stone-100 text-[11px] font-semibold transition cursor-pointer">
                        Tolak
                    </button>
                </div>
            `;
        }

        window.approveMemberUpdate = function(sidOrId) {
            const queue = window.appState.pendingKkUpdates || [];
            let idx = queue.findIndex(u => u.sid === sidOrId || u.id === sidOrId);
            const item = idx !== -1 ? queue.splice(idx, 1)[0] : queue.shift();

            if (!item) {
                renderPendingUpdateVerificationCards();
                return;
            }

            const m = (window.appState.members || []).find(x => x.sid === item.sid);
            if (m) {
                m.name = item.name || m.name;
                m.address = item.newAddress || m.address;
                m.familySize = Number(item.newFamilySize || m.familySize);
                m.monthlyFoodNeedKg = Number(item.newFoodNeedKg || m.monthlyFoodNeedKg);
                if (item.newPhone) m.phone = item.newPhone;
                if (item.newNeeds) {
                    m.needs = item.newNeeds;
                }
                if (item.newRole === 'PRODUSEN') {
                    m.role = 'PRODUSEN';
                    m.isDualRole = true;
                    m.producerCommodity = item.newCommodity || m.producerCommodity || 'Sayur Pekarangan KWT';
                    m.capacityKg = Number(item.newCapacityKg || m.capacityKg || 30);
                }
            }

            renderAll();
            syncAllDataToSupabaseNow(false);
            showToast('Pembaruan KK Disetujui Admin!', `Data KK ${item.name} (${item.sid}) resmi diperbarui menjadi ${item.newFamilySize} Jiwa (${item.newFoodNeedKg} Kg/bln).`, 'success');
        };

        window.rejectMemberUpdate = function(sidOrId) {
            const queue = window.appState.pendingKkUpdates || [];
            const idx = queue.findIndex(u => u.sid === sidOrId || u.id === sidOrId);
            if (idx !== -1) queue.splice(idx, 1);
            else if (queue.length > 0) queue.shift();

            renderMyOwnKkSummaryCard();
            renderPendingUpdateVerificationCards();
            syncAllDataToSupabaseNow(false);
            showToast('Pengajuan Pembaruan Ditolak', 'Pengajuan perubahan data KK telah ditolak oleh Admin RT 13.', 'warning');
        };

        // 9.5 Privasi Detail SID (Tidak menampilkan gaji per bulan & tidak menampilkan status kerentanan untuk umum)
        window.viewMemberDetail = function(sid) {
            const m = (window.appState.members || []).find(x => x.sid === sid);
            if (!m) return;

            const isDetailAdmin = Boolean(window.appState.isAdminLoggedIn || window.appState.activeRole === 'ADMIN');
            document.getElementById('modalDetailAvatar').textContent = m.name.substring(0, 2).toUpperCase();
            document.getElementById('modalDetailName').textContent = isDetailAdmin ? m.name : getMemberDisplayName(m);
            document.getElementById('modalDetailSid').textContent = m.sid;
            document.getElementById('modalDetailNik').textContent = isDetailAdmin ? (m.rawNik || m.maskedNik) : (m.maskedNik || '187201********00');
            document.getElementById('modalDetailHash').textContent = 'Terlindungi';
            document.getElementById('modalDetailRole').textContent = (m.isDualRole && m.role === 'PRODUSEN')
                ? `1 SID 2 Peran: Produsen (${m.producerCommodity}) & Konsumen`
                : 'Konsumen Rumah Tangga';

            const detailTierEl = document.getElementById('modalDetailTier');
            if (detailTierEl) {
                const labelParent = detailTierEl.parentElement?.querySelector('span:first-child');
                if (isDetailAdmin) {
                    if (labelParent) labelParent.textContent = 'Status Kerentanan (Admin Only)';
                    detailTierEl.textContent = m.socialTier === 'RENTAN_PRIORITAS' ? 'Prioritas Bantuan' : m.socialTier === 'WASPADA' ? 'Waspada Pangan' : 'Mandiri Pangan';
                    detailTierEl.className = m.socialTier === 'RENTAN_PRIORITAS' ? 'font-bold text-rose-700' : m.socialTier === 'WASPADA' ? 'font-bold text-amber-700' : 'font-bold text-emerald-700';
                } else {
                    if (labelParent) labelParent.textContent = 'Status Keanggotaan SID';
                    detailTierEl.textContent = 'Warga Aktif Terverifikasi RT 13';
                    detailTierEl.className = 'font-semibold text-emerald-800';
                }
            }

            document.getElementById('modalDetailAddress').textContent = m.address;
            document.getElementById('modalDetailDist').textContent = `${m.familySize || 4} Jiwa • ${m.distanceKm || 0.2} km dari Hub RT 13`;

            const n = m.needs || { beras: 18, sayur: 9, telur: 4, ikan: 4 };
            const extraNeeds = [n.ayam > 0 ? `Daging Ayam ${n.ayam}kg` : '', n.tempe > 0 ? `Tempe/Tahu ${n.tempe}kg` : ''].filter(Boolean).join(', ');
            const needsSummary = ` Perkiraan kebutuhan pangan bulanan: ${m.monthlyFoodNeedKg} Kg (Beras ${n.beras}kg, Sayur ${n.sayur}kg, Telur ${n.telur}kg, Ikan ${n.ikan}kg${extraNeeds ? ', ' + extraNeeds : ''}).`;

            let histText = '';
            if (m.role === 'PRODUSEN') {
                histText = `Terdaftar sebagai Produsen KWT/Pekarangan (${m.harvestCycleWeekly || 'Panen Mingguan'}) sekaligus Konsumen RT 13.` + needsSummary;
            } else {
                histText = `Terverifikasi sebagai Kepala Keluarga warga RT 13 Kelurahan Yosomulyo.` + needsSummary;
            }
            document.getElementById('modalDetailHistory').textContent = histText;

            openModal('modalMemberDetail');
        };

        // 9.6 Banner Status Pesanan Kebun Produsen (Point 5: Muncul sesuai status "Siapkan Pesanan" atau "Selesai dan Lunas")
        window.renderProducerBuyerOrdersPanel = function renderProducerBuyerOrdersPanel() {
            const panel = document.getElementById('producerBuyerOrdersPanel');
            if (!panel) return;

            const activeSid = window.appState.activeUserSid;
            const role = window.appState.activeRole || 'KONSUMEN';
            const isAdmin = Boolean(window.appState.isAdminLoggedIn || role === 'ADMIN' || activeSid === 'ADMIN-RT13');

            // Hanya tampil untuk role PRODUSEN
            if (!activeSid || isAdmin || role !== 'PRODUSEN') {
                panel.classList.add('hidden');
                return;
            }

            const allTxs = (window.appState.transactions || []).filter(t => t.type === 'JUAL_BELI_PASAR' || !t.type || t.type !== 'EKSPANSI_PASAR_LUAR');
            const myOrders = allTxs.filter(t => t.producerSid === activeSid);

            if (myOrders.length === 0) {
                panel.classList.add('hidden');
                return;
            }

            const pendingPrepareOrders = myOrders.filter(t => t.orderStatus === 'MENUNGGU_KONFIRMASI');
            const inDeliveryOrders = myOrders.filter(t => t.orderStatus === 'SIAP_DIAMBIL');
            const completedOrders = myOrders.filter(t => !t.orderStatus || t.orderStatus === 'SELESAI_LUNAS');

            // Jika semua pesanan sudah disiapkan / selesai lunas, sembunyikan banner alert di lapak saya
            if (pendingPrepareOrders.length === 0 && inDeliveryOrders.length === 0) {
                panel.classList.add('hidden');
                panel.innerHTML = '';
                return;
            }

            panel.classList.remove('hidden');

            if (pendingPrepareOrders.length > 0) {
                panel.className = 'p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs shadow-2xs';
                panel.innerHTML = `
                    <div class="flex items-center gap-3">
                        <div class="w-10 h-10 rounded-xl bg-amber-600 text-white flex items-center justify-center font-bold text-base shadow-xs shrink-0">
                            <i class="fa-solid fa-boxes-packing"></i>
                        </div>
                        <div>
                            <strong class="text-sm font-bold text-stone-900 block">
                                Ada Pesanan Masuk dari Tetangga RT 13! (${pendingPrepareOrders.length} Perlu Disiapkan)
                            </strong>
                            <p class="text-stone-700 text-[11px]">
                                Terdapat <strong class="text-amber-900 font-mono">${pendingPrepareOrders.length} pesanan berstatus "Siapkan Pesanan"</strong> (dari total ${myOrders.length} pesanan) di akun kebun Anda.
                            </p>
                        </div>
                    </div>
                    <button type="button" onclick="switchTab('tab-orders')"
                        class="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-xs transition flex items-center justify-center gap-2 shrink-0 cursor-pointer">
                        <i class="fa-solid fa-clipboard-check"></i>
                        <span>Siapkan Pesanan Sekarang</span>
                    </button>
                `;
            } else if (inDeliveryOrders.length > 0) {
                panel.className = 'p-4 rounded-2xl bg-blue-50 border border-blue-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs shadow-2xs';
                panel.innerHTML = `
                    <div class="flex items-center gap-3">
                        <div class="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold text-base shadow-xs shrink-0">
                            <i class="fa-solid fa-box-open"></i>
                        </div>
                        <div>
                            <strong class="text-sm font-bold text-stone-900 block">
                                Pesanan Siap Diambil / Diantar (${inDeliveryOrders.length} Pesanan Aktif)
                            </strong>
                            <p class="text-stone-600 text-[11px]">
                                ${inDeliveryOrders.length} pesanan sudah disiapkan dan menunggu konfirmasi Selesai &amp; Lunas.
                            </p>
                        </div>
                    </div>
                    <button type="button" onclick="switchTab('tab-orders')"
                        class="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-xs transition flex items-center justify-center gap-2 shrink-0 cursor-pointer">
                        <i class="fa-solid fa-clipboard-check"></i>
                        <span>Kelola Status Pesanan</span>
                    </button>
                `;
            }
        }

        // 9.7 Mesin Prediksi AI Akurat: Bapanas + Historis PIHPS Metro + Kapasitas KWT + ML Regresi 50+ Transaksi
        window.syncLiveSurplusData = function() {
            const listings = window.appState.listings || [];
            const members = window.appState.members || [];
            const demands = window.appState.demands || [];
            const transactions = window.appState.transactions || [];

            const totalStockLive = listings.reduce((sum, l) => sum + (Number(l.availableStockKg) || 0), 0);
            const producerCap3Days = Math.round(
                members.filter(m => m.role === 'PRODUSEN').reduce((s, m) => s + (Number(m.capacityKg) || 0), 0) * 0.15
            );
            const totalSupply3Days = totalStockLive + producerCap3Days;

            const totalJiwa = members.reduce((sum, m) => sum + (Number(m.familySize) || 4), 0);
            const bapanas3DaysKg = Math.round(totalJiwa * 0.53 * 3);
            const mlVelocity3DaysKg = Math.round(
                transactions.slice(0, 20).reduce((s, t) => s + (Number(t.quantityKg) || 0), 0) * 0.25
            );
            const threshold = window.VOTE_THRESHOLD || 5;
            const validVotingKg = demands
                .filter(d => (d.votes || 0) >= threshold && d.status !== 'TERPENUHI_LOKAL')
                .reduce((s, d) => s + Math.round((Number(d.totalDemandKg) || 20) * 0.15), 0);

            const totalDemand3Days = Math.max(40, Math.round((bapanas3DaysKg * 0.65) + (mlVelocity3DaysKg * 0.35) + validVotingKg));

            const harvestInput = document.getElementById('surplusHarvestKg');
            const demandInput = document.getElementById('surplusDemandKg');
            if (harvestInput) harvestInput.value = totalSupply3Days;
            if (demandInput) demandInput.value = totalDemand3Days;

            if (typeof window.calculateSurplusPrediction === 'function') window.calculateSurplusPrediction(true);
            if (typeof window.renderPerProducerAiForecast === 'function') window.renderPerProducerAiForecast();
        };

        window.aiForecastScope = 'ALL';
        window.setAiForecastScope = function(scope) {
            window.aiForecastScope = scope;
            const btnMine = document.getElementById('btnAiFilterMyProd');
            const btnAll = document.getElementById('btnAiFilterAllProd');
            if (btnMine && btnAll) {
                if (scope === 'MINE') {
                    btnMine.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer bg-forest-800 text-white';
                    btnAll.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer text-stone-600 hover:bg-stone-100';
                } else {
                    btnAll.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer bg-forest-800 text-white';
                    btnMine.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer text-stone-600 hover:bg-stone-100';
                }
            }
            renderPerProducerAiForecast();
        };

        // --- 9.6a PENGELOLAAN PESANAN KONSUMEN & FILTER SUB-TAB (SIAP DIAMBIL, PROSES, SELESAI) ---
        window.currentConsumerOrdersFilter = 'ALL';

        window.setConsumerOrdersFilter = function(filterStatus) {
            window.currentConsumerOrdersFilter = filterStatus;
            window.renderPersonalConsumerOrders();
        };

        window.confirmReceiveOrder = function(txId) {
            const txs = window.appState.transactions || [];
            const tx = txs.find(t => t.id === txId);
            if (!tx) return;

            if (confirm(`Konfirmasi Penerimaan Barang?\n\nApakah Anda sudah menerima/mengambil komoditas "${tx.commodity}" (${tx.quantityKg} Kg) dari kebun ${tx.producerName}? Pesanan akan ditandai selesai lunas.`)) {
                if (typeof window.updateOrderStatus === 'function') {
                    window.updateOrderStatus(txId, 'SELESAI_LUNAS');
                } else {
                    tx.orderStatus = 'SELESAI_LUNAS';
                    tx.completedAt = new Date().toLocaleString('id-ID');
                    if (typeof saveStateToLocal === 'function') saveStateToLocal();
                    if (typeof renderAll === 'function') renderAll();
                    showToast('Pesanan Selesai', `Pesanan ${tx.id} berhasil ditandai selesai. Terima kasih telah berbelanja pangan lokal!`, 'success');
                }
            }
        };

        window.openCancelOrderDialog = function(txId) {
            const t = (window.appState.transactions || []).find(x => x.id === txId);
            if (!t) return;
            const role = window.appState?.activeRole || 'KONSUMEN';
            const isProducer = role === 'PRODUSEN';
            const el = document.getElementById('cancelOrderTargetTxId');
            const sm = document.getElementById('cancelOrderSummaryText');
            const titleEl = document.getElementById('cancelOrderModalTitle');
            const reasonGroup = document.getElementById('cancelOrderReasonGroup');
            const reasonInput = document.getElementById('cancelOrderReasonInput');
            const reasonErr = document.getElementById('cancelOrderReasonError');

            if (el) el.value = txId;
            if (sm) sm.textContent = `${t.id} • ${t.commodity} (${t.quantityKg} Kg)`;
            if (titleEl) {
                titleEl.textContent = isProducer
                    ? 'Batalkan Pesanan Pembeli (Stok Kebun Habis)?'
                    : 'Apakah Anda yakin ingin membatalkan pesanan ini?';
            }
            if (reasonGroup) reasonGroup.classList.toggle('hidden', !isProducer);
            if (reasonInput) reasonInput.value = '';
            if (reasonErr) reasonErr.classList.add('hidden');
            openModal('modalConfirmCancelOrder');
        };

        window.executeCancelConsumerOrder = function() {
            const D = window.SiPanganDomain;
            const txId = document.getElementById('cancelOrderTargetTxId')?.value;
            const t = (window.appState.transactions || []).find(x => x.id === txId);
            const role = D ? D.resolveEffectiveRole(window.appState) : (window.appState?.activeRole || 'KONSUMEN');
            const isProducer = role === 'PRODUSEN';
            const reasonVal = String(document.getElementById('cancelOrderReasonInput')?.value || '').trim();
            const reasonErr = document.getElementById('cancelOrderReasonError');

            if (isProducer && reasonVal.length < 5) {
                if (reasonErr) reasonErr.classList.remove('hidden');
                showToast('Alasan Wajib Diisi', 'Produsen wajib mengisi alasan pembatalan minimal 5 karakter.', 'warning');
                return;
            }

            closeModal('modalConfirmCancelOrder');
            if (!t) return;
            // Guard race condition: status harus masih Menunggu Konfirmasi, periode terbuka, milik pembeli/produsen sah
            if (!D || !D.can(window.appState, 'CANCEL_ORDER', t, window.appState)) {
                showToast('Tidak Dapat Dibatalkan', D && D.isOrderPeriodClosed(t, window.appState)
                    ? 'Periode sudah ditutup.'
                    : 'Pesanan sudah diproses atau Anda tidak berhak membatalkannya.', 'error');
                renderAll();
                return;
            }
            const listing = (window.appState.listings || []).find(l => l.id === t.listingId)
                || (window.appState.listings || []).find(l => l.producerSid === t.producerSid && l.commodity === t.commodity);
            if (listing) D.kembalikanStok(listing, Number(t.quantityKg) || 0, t);
            t.orderStatus = 'DIBATALKAN';
            t.cancelledAt = D.getJakartaTimestampLabel();
            t.cancelledAtMs = Date.now();
            t.cancelledByRole = role;
            if (reasonVal) t.cancelReason = reasonVal;
            const prod = (window.appState.members || []).find(m => m.sid === t.producerSid);
            if (prod) {
                const amtCancel = D.calcTransactionAmounts(t);
                const isProdDeliv = String(t.deliveryMethod || '').toLowerCase().includes('cod') || String(t.deliveryMethod || '').toLowerCase().includes('diantar');
                const prodReversal = amtCancel.omzetBersihProdusen + (isProdDeliv ? amtCancel.biayaAntar : 0);
                prod.walletEarned = Math.max(0, (prod.walletEarned || 0) - prodReversal);
            }
            saveStateToLocal();
            if (typeof window.syncAllDataToSupabaseNow === 'function') window.syncAllDataToSupabaseNow(false);
            renderAll();
            if (typeof window.renderPersonalConsumerOrders === 'function') window.renderPersonalConsumerOrders();
            if (isProducer && t.consumerSid && typeof window.sendPushNotificationToSid === 'function') {
                window.sendPushNotificationToSid({
                    targetSid: t.consumerSid,
                    title: 'Pesanan Dibatalkan Produsen (SI-PANGAN ID)',
                    body: `${t.commodity} (${t.quantityKg} Kg) dibatalkan: ${reasonVal}`,
                    url: '/#tab-orders',
                    tag: `cancel-${t.id}`
                });
            }
            showToast('Pesanan Dibatalkan', isProducer
                ? `Pesanan ${t.id} dibatalkan dengan alasan tercatat dan pembeli diberi notifikasi.`
                : `Pesanan ${t.id} dibatalkan dan stok dikembalikan.`, 'success');
        };

        window.renderPersonalConsumerOrders = function renderPersonalConsumerOrders() {
            const card = document.getElementById('personalConsumerOrdersCard');
            const listEl = document.getElementById('personalConsumerOrdersList');
            const alertBox = document.getElementById('consumerOrderProcessedAlertBox');
            const filterBar = document.getElementById('consumerOrdersFilterBar');
            const nameEl = document.getElementById('personalConsumerNameLabel');
            const badgeEl = document.getElementById('personalConsumerOrderCountBadge');
            if (!card || !listEl) return;

            const D = window.SiPanganDomain;
            const activeSid = window.appState?.activeUserSid || 'SID-RT13-011';
            const member = (window.appState?.members || []).find(m => m.sid === activeSid);
            if (nameEl && member) nameEl.textContent = `${member.name} • ${member.sid}`;

            const summary = D ? D.getConsumerOrderSummary(window.appState?.transactions || [], activeSid) : null;
            const myOrders = summary ? summary.allOrders : (window.appState?.transactions || []).filter(t => t.consumerSid === activeSid);
            const validCount = summary ? summary.validOrders.length : myOrders.filter(t => t.orderStatus !== 'DIBATALKAN').length;
            if (badgeEl) badgeEl.textContent = `${validCount} Pesanan Saya`;
            const shortcutCountEl = document.getElementById('consumerMarketOrdersCount');
            if (shortcutCountEl) shortcutCountEl.textContent = summary ? summary.activeCount : validCount;

            // Kelompokkan pesanan berdasarkan status ternormalisasi (pesanan DIBATALKAN dipisah ke tab khusus agar daftar utama tetap rapi)
            const validOrders = summary ? summary.validOrders : myOrders.filter(t => t.orderStatus !== 'DIBATALKAN');
            const cancelledOrders = myOrders.filter(t => (D ? D.getNormalizedOrderStatus(t) : t.orderStatus) === 'DIBATALKAN');
            const readyOrders = myOrders.filter(t => (D ? D.getNormalizedOrderStatus(t) : t.orderStatus) === 'SIAP_DIAMBIL');
            const pendingOrders = myOrders.filter(t => (D ? D.getNormalizedOrderStatus(t) : t.orderStatus) === 'MENUNGGU_KONFIRMASI');
            const completedOrders = myOrders.filter(t => (D ? D.getNormalizedOrderStatus(t) : (t.orderStatus || 'SELESAI_LUNAS')) === 'SELESAI_LUNAS');

            // Rekap Belanja Mingguan (7 hari terakhir / pesanan aktif berjalan)
            const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
            const nowMs = Date.now();
            const weeklyOrders = validOrders.filter(t => !t.createdAtMs || (nowMs - Number(t.createdAtMs)) <= sevenDaysMs);
            const weeklyKg = Math.round(weeklyOrders.reduce((s, t) => s + (Number(t.quantityKg) || 0), 0) * 100) / 100;
            const weeklyTotalRp = weeklyOrders.reduce((s, t) => s + (D ? D.calcTransactionAmounts(t).total : (Number(t.totalPaid || t.subtotal) || 0)), 0);

            let weeklyBannerEl = document.getElementById('consumerWeeklyRecapBox');
            if (!weeklyBannerEl && filterBar && filterBar.parentNode) {
                weeklyBannerEl = document.createElement('div');
                weeklyBannerEl.id = 'consumerWeeklyRecapBox';
                filterBar.parentNode.insertBefore(weeklyBannerEl, filterBar);
            }
            if (weeklyBannerEl) {
                weeklyBannerEl.className = 'p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-xs';
                weeklyBannerEl.innerHTML = `
                    <span class="font-bold text-emerald-950 flex items-center gap-1.5">
                        <i class="fa-solid fa-calendar-week text-emerald-600"></i>
                        Rekap Belanja Minggu Ini:
                    </span>
                    <span class="font-mono font-bold text-emerald-900">
                        ${weeklyOrders.length} Pesanan • ${weeklyKg} Kg • ${formatRupiah(weeklyTotalRp)}
                    </span>
                `;
            }

            // Render Sub-Tab Filter Bar Status Pesanan Konsumen
            if (filterBar) {
                const current = window.currentConsumerOrdersFilter || 'ALL';
                const tabs = [
                    { id: 'ALL', label: 'Semua Pesanan', count: validOrders.length, icon: 'fa-list-check' },
                    { id: 'SIAP_DIAMBIL', label: 'Siap Diambil / Diantar', count: readyOrders.length, icon: 'fa-box-open', highlight: readyOrders.length > 0 },
                    { id: 'MENUNGGU_KONFIRMASI', label: 'Sedang Disiapkan', count: pendingOrders.length, icon: 'fa-hourglass-start' },
                    { id: 'SELESAI_LUNAS', label: 'Selesai Lunas', count: completedOrders.length, icon: 'fa-circle-check' },
                    ...(cancelledOrders.length > 0 ? [{ id: 'DIBATALKAN', label: 'Dibatalkan', count: cancelledOrders.length, icon: 'fa-ban' }] : [])
                ];

                filterBar.innerHTML = tabs.map(tab => {
                    const isActive = current === tab.id;
                    const isReadyTab = tab.id === 'SIAP_DIAMBIL';
                    
                    let activeClass = '';
                    if (isActive) {
                        activeClass = isReadyTab 
                            ? 'bg-blue-600 text-white shadow-2xs border border-blue-600 ring-2 ring-blue-300' 
                            : 'bg-forest-800 text-white shadow-2xs border border-forest-800 ring-2 ring-forest-300';
                    } else {
                        activeClass = (tab.highlight && isReadyTab)
                            ? 'bg-blue-50 text-blue-900 border-2 border-blue-400 hover:bg-blue-100 font-extrabold animate-pulse'
                            : 'bg-stone-50 hover:bg-stone-100 text-stone-700 border border-stone-200/90';
                    }

                    return `
                        <button type="button" onclick="setConsumerOrdersFilter('${tab.id}')"
                            class="py-2 px-3 rounded-xl font-bold transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer text-xs ${activeClass}">
                            <i class="fa-solid ${tab.icon}"></i>
                            <span>${tab.label}</span>
                            <span class="text-[10px] py-0.5 px-1.5 rounded-full font-bold ml-0.5 ${
                                isActive ? 'bg-white/20 text-white' : (tab.highlight && isReadyTab ? 'bg-blue-600 text-white font-extrabold' : 'bg-stone-200/80 text-stone-700')
                            }">${tab.count}</span>
                        </button>
                    `;
                }).join('');
            }

            // Banner Notifikasi Khusus Pesanan yang Telah Dikonfirmasi Produsen & Siap Diambil
            if (alertBox) {
                if (readyOrders.length > 0) {
                    alertBox.classList.remove('hidden');
                    alertBox.innerHTML = `
                        <div class="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-blue-50 via-indigo-50/50 to-emerald-50 border-2 border-blue-400 text-blue-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
                            <div class="flex items-start gap-3">
                                <div class="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 text-base font-bold shadow-2xs mt-0.5">
                                    <i class="fa-solid fa-box-open animate-bounce"></i>
                                </div>
                                <div class="text-xs leading-snug space-y-1">
                                    <div class="flex items-center gap-2 flex-wrap">
                                        <strong class="text-sm font-bold text-blue-950">Pesanan Telah Dikonfirmasi &amp; Siap Diambil!</strong>
                                        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-blue-600 text-white shadow-2xs">
                                            ${readyOrders.length} Pesanan Siap Ambil
                                        </span>
                                    </div>
                                    <p class="text-blue-900 font-medium">
                                        Produsen telah memetik dan menyiapkan panen segar Anda. Silakan hubungi produsen untuk janjian waktu ambil, atau langsung menuju kebun warga RT 13.
                                    </p>
                                </div>
                            </div>
                            <button type="button" onclick="setConsumerOrdersFilter('SIAP_DIAMBIL')"
                                class="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shrink-0 transition cursor-pointer shadow-xs flex items-center justify-center gap-1.5">
                                <i class="fa-solid fa-box-open"></i>
                                <span>Lihat Pesanan Siap Ambil (${readyOrders.length})</span>
                            </button>
                        </div>
                    `;
                } else {
                    alertBox.classList.add('hidden');
                    alertBox.innerHTML = '';
                }
            }

            // Tentukan pesanan yang akan ditampilkan sesuai filter aktif
            const currentFilter = window.currentConsumerOrdersFilter || 'ALL';
            let displayedOrders = validOrders;
            if (currentFilter === 'SIAP_DIAMBIL') {
                displayedOrders = readyOrders;
            } else if (currentFilter === 'MENUNGGU_KONFIRMASI') {
                displayedOrders = pendingOrders;
            } else if (currentFilter === 'SELESAI_LUNAS') {
                displayedOrders = completedOrders;
            } else if (currentFilter === 'DIBATALKAN') {
                displayedOrders = cancelledOrders;
            }

            if (myOrders.length === 0) {
                listEl.innerHTML = `
                    <div class="col-span-full p-6 rounded-3xl bg-stone-50 border border-stone-200 text-xs text-stone-500 text-center space-y-2">
                        <div class="w-10 h-10 rounded-2xl bg-stone-200 text-stone-600 flex items-center justify-center mx-auto text-base">
                            <i class="fa-solid fa-basket-shopping"></i>
                        </div>
                        <p class="font-bold text-stone-700">Belum Ada Pesanan Aktif</p>
                        <p>Akun keluarga Anda (${member ? member.name : activeSid}) belum memesan bahan pangan. Silakan buka menu Pasar Warga untuk belanja kebutuhan keluarga.</p>
                        <button type="button" onclick="switchTab('tab-market')" class="mt-2 px-4 py-2 rounded-xl bg-forest-800 hover:bg-forest-900 text-white font-bold text-xs shadow-2xs transition inline-flex items-center gap-1.5 cursor-pointer">
                            <i class="fa-solid fa-store"></i>
                            <span>Buka Pasar Warga</span>
                        </button>
                    </div>
                `;
                return;
            }

            if (displayedOrders.length === 0) {
                let emptyTitle = 'Tidak Ada Pesanan';
                let emptyDesc = 'Belum ada pesanan pada kategori filter ini.';
                if (currentFilter === 'SIAP_DIAMBIL') {
                    emptyTitle = 'Belum Ada Pesanan Siap Diambil';
                    emptyDesc = 'Seluruh pesanan Anda saat ini masih dalam proses penyiapan oleh produsen atau sudah selesai lunas.';
                } else if (currentFilter === 'MENUNGGU_KONFIRMASI') {
                    emptyTitle = 'Tidak Ada Pesanan yang Menunggu';
                    emptyDesc = 'Tidak ada pesanan Anda yang sedang menunggu konfirmasi produsen.';
                } else if (currentFilter === 'SELESAI_LUNAS') {
                    emptyTitle = 'Belum Ada Riwayat Selesai';
                    emptyDesc = 'Belum ada transaksi pesanan yang telah selesai diterima.';
                }

                listEl.innerHTML = `
                    <div class="col-span-full p-6 rounded-3xl bg-stone-50 border border-stone-200 text-xs text-stone-500 text-center space-y-2">
                        <div class="w-10 h-10 rounded-2xl bg-stone-200 text-stone-600 flex items-center justify-center mx-auto text-base">
                            <i class="fa-solid fa-box-archive"></i>
                        </div>
                        <p class="font-bold text-stone-700">${emptyTitle}</p>
                        <p class="max-w-md mx-auto text-stone-500">${emptyDesc}</p>
                        <button type="button" onclick="setConsumerOrdersFilter('ALL')" class="mt-2 px-3.5 py-1.5 rounded-xl bg-stone-200 hover:bg-stone-300 text-stone-700 font-bold text-xs transition inline-flex items-center gap-1 cursor-pointer">
                            <i class="fa-solid fa-list-check"></i>
                            <span>Tampilkan Semua Pesanan</span>
                        </button>
                    </div>
                `;
                return;
            }

            listEl.innerHTML = displayedOrders.map(t => {
                const producer = (window.appState?.members || []).find(m => m.sid === t.producerSid || m.name === t.producerName);
                const producerPhone = producer?.phone || '081271230001';
                const cleanPhone = String(producerPhone).replace(/[^0-9]/g, '').replace(/^0/, '62');
                const activeMember = (window.appState?.members || []).find(m => m.sid === activeSid);
                const buyerName = activeMember ? activeMember.name : activeSid;
                const producerAddress = producer?.address || 'Kebun RT 13 Yosomulyo';
                const distanceText = producer?.distanceKm ? `${Math.round(producer.distanceKm * 1000)}m dari rumah` : 'Di lingkungan RT 13';

                const normSt = D ? D.getNormalizedOrderStatus(t) : (t.orderStatus || 'SELESAI_LUNAS');
                const isCancelled = normSt === 'DIBATALKAN';
                const isReady = normSt === 'SIAP_DIAMBIL';
                const isDone = normSt === 'SELESAI_LUNAS';
                const amt = D ? D.calcTransactionAmounts(t) : { total: t.totalPaid || t.subtotal || 0 };

                const waMsg = isReady
                    ? `Halo ${t.producerName}, saya ${buyerName} (${activeSid}). Pesanan saya ${t.id} (${t.commodity} - ${t.quantityKg} Kg) sudah tercatat Siap Diambil di SI-PANGAN ID. Saya ingin janjian waktu pengambilan ke ${producerAddress}. Terima kasih!`
                    : `Halo ${t.producerName}, saya ${buyerName} (${activeSid}). Ingin konfirmasi pesanan saya ${t.id} di SI-PANGAN ID untuk komoditas ${t.commodity} (${t.quantityKg} Kg). Mohon informasi penyiapannya. Terima kasih!`;
                
                const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(waMsg)}`;

                return `
                    <div class="bg-white p-4 sm:p-5 rounded-3xl border ${isCancelled ? 'border-rose-200 opacity-75' : isReady ? 'border-amber-300 ring-2 ring-amber-300/30 shadow-sm' : 'border-slate-200/90 shadow-xs'} hover:shadow-md transition space-y-3">
                        <!-- 1. Header Pill & Harga (Satu Fungsi Nominal - Task 2.10) -->
                        <div class="flex justify-between items-center">
                            <span class="text-xs font-extrabold text-[#0F5132] bg-[#E8F5E9] px-3 py-1 rounded-xl font-mono">${t.id}</span>
                            <span class="font-extrabold text-base sm:text-lg ${isCancelled ? 'line-through text-slate-400' : 'text-slate-900'} mono-num">${formatRupiah(amt.total)}</span>
                        </div>

                        <!-- 2. Komoditas & Kebun Produsen -->
                        <div>
                            <h4 class="font-extrabold text-sm sm:text-base text-slate-900 leading-snug">
                                ${t.commodity} (${t.quantityKg} Kg)
                            </h4>
                            <p class="text-xs text-slate-500 mt-1 flex items-center gap-1.5 flex-wrap">
                                <span>Kebun: <b class="text-slate-700">${producer ? producer.name : t.producerName}</b></span>
                                <span>•</span>
                                <span class="text-slate-600 font-medium">${t.deliveryMethod || 'Ambil di Kebun'}</span>
                            </p>
                            <p class="text-[11px] text-slate-400 mt-0.5 flex items-center gap-1">
                                <i class="fa-solid fa-location-dot text-rose-500 text-[10px]"></i>
                                <span>${producerAddress} (${distanceText})</span>
                            </p>
                        </div>

                        <!-- 3. Status Badge -->
                        <div class="flex items-center gap-2 text-xs flex-wrap">
                            ${isCancelled ? `
                                <span class="px-2.5 py-1 rounded-xl text-xs font-bold bg-rose-100 text-rose-800 border border-rose-300 flex items-center gap-1.5">
                                    <span>✖</span>
                                    <span>Dibatalkan</span>
                                </span>
                                <span class="text-slate-500 text-xs font-medium">• Stok telah dikembalikan</span>
                            ` : isDone ? `
                                <span class="px-2.5 py-1 rounded-xl text-xs font-bold bg-[#DCFCE7] text-[#15803D] border border-emerald-300 flex items-center gap-1.5">
                                    <span>✅</span>
                                    <span>Selesai</span>
                                </span>
                                <span class="text-slate-500 text-xs font-medium">• Sudah Diambil</span>
                            ` : `
                                <span class="px-2.5 py-1 rounded-xl text-xs font-bold bg-[#FEF3C7] text-[#D97706] border border-amber-300 flex items-center gap-1.5">
                                    <span>⏳</span>
                                    <span>Disiapkan</span>
                                </span>
                                <span class="text-slate-500 text-xs font-medium">• ${t.processedAt || (isReady ? 'Hari ini, 16.00 (Siap Ambil)' : 'Menunggu Konfirmasi')}</span>
                            `}
                        </div>

                        <!-- 4. Tombol Aksi Konfirmasi Ambil Jika Sudah Siap Diambil -->
                        ${isReady ? `
                            <button type="button" onclick="confirmReceiveOrder('${t.id}')"
                                class="w-full py-2.5 px-3 rounded-2xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs transition flex items-center justify-center gap-1.5 shadow-xs cursor-pointer">
                                <i class="fa-solid fa-circle-check"></i>
                                <span>Konfirmasi Panen Sudah Diterima</span>
                            </button>
                        ` : ''}

                        ${(() => {
                            const D = window.SiPanganDomain;
                            if (D && D.getNormalizedOrderStatus(t) === 'DIBATALKAN') {
                                const byProd = t.cancelledByRole === 'PRODUSEN';
                                return `<div class="w-full p-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs text-center space-y-0.5">
                                    <div class="font-bold">✖ Pesanan Dibatalkan ${byProd ? 'oleh Produsen' : ''}</div>
                                    ${t.cancelReason ? `<div class="text-[11px] text-rose-700">Alasan: ${t.cancelReason}</div>` : ''}
                                </div>`;
                            }
                            if (D && D.getNormalizedOrderStatus(t) === 'MENUNGGU_KONFIRMASI') {
                                if (D.isOrderPeriodClosed(t, window.appState)) {
                                    return '<div class="w-full py-2 rounded-2xl bg-stone-100 text-stone-500 text-xs font-bold text-center"><i class="fa-solid fa-lock mr-1"></i>Periode sudah ditutup</div>';
                                }
                                if (D.can(window.appState, 'CANCEL_ORDER', t, window.appState)) {
                                    return `<button type="button" onclick="openCancelOrderDialog('${t.id}')" class="w-full py-2.5 rounded-2xl bg-white border border-rose-300 text-rose-700 hover:bg-rose-50 text-xs font-bold transition cursor-pointer">Batalkan Pesanan</button>`;
                                }
                            }
                            return '';
                        })()}

                        <!-- 5. Dua Tombol Sejajar (💬 Chat WA Produsen & 📄 Lihat Struk) -->
                        <div class="grid grid-cols-2 gap-2.5 pt-1">
                            <a href="${waUrl}" target="_blank" rel="noopener noreferrer"
                               class="bg-[#E8F5E9] hover:bg-emerald-100 text-[#0F5132] font-bold text-xs py-2.5 px-2 rounded-2xl transition flex items-center justify-center gap-1.5 shadow-2xs">
                                <span>💬</span>
                                <span>Chat WA Produsen</span>
                            </a>
                            <button type="button" onclick="viewTransactionReceipt('${t.id}')"
                                    class="bg-[#F8FAFC] hover:bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs py-2.5 px-2 rounded-2xl transition flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs">
                                <span>📄</span>
                                <span>Lihat Struk</span>
                            </button>
                        </div>
                    </div>
                `;
            }).join('');
        };


}
