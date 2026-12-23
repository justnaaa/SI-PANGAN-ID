/**
 * @file src/services/cloudMapping.js
 * @description Pemetaan tunggal state aplikasi <-> baris tabel Supabase.
 *              Dipakai oleh supabaseAndStorage.js (runtime) DAN scripts/generate-seed.mjs (seed SQL),
 *              sehingga skema SQL, seed, dan kode selalu satu sumber.
 */

export const CLOUD_STATE_KEY = 'RT13_YOSOMULYO_MAIN';

export function toWargaRow(m) {
    return {
        sid: m.sid,
        name: m.name,
        public_name: m.publicName || m.name,
        nik_hash: m.nikHash || '',
        masked_nik: m.maskedNik || '',
        raw_nik: m.rawNik || '',
        // PIN selalu disimpan sebagai TEKS agar '0123' / '001234' tidak rusak
        pin_code: String(m.pinCode ?? '1234'),
        role: m.role || 'KONSUMEN',
        is_dual_role: Boolean(m.isDualRole || m.role === 'PRODUSEN'),
        producer_commodity: m.producerCommodity || '-',
        capacity_kg: Number(m.capacityKg || 0),
        harvest_cycle_weekly: m.harvestCycleWeekly || '-',
        family_size: Number(m.familySize || 4),
        monthly_income: Number(m.monthlyIncome || 2500000),
        monthly_food_need_kg: Number(m.monthlyFoodNeedKg || 35),
        needs: m.needs || {},
        social_tier: m.socialTier || 'MANDIRI',
        ai_score: Number(m.aiScore || 30),
        aid_received_this_month: Boolean(m.aidReceivedThisMonth),
        distance_km: Number(m.distanceKm || 0.2),
        wallet_earned: Number(m.walletEarned || 0),
        subsidy_received_kg: Number(m.subsidyReceivedKg || 0),
        address: m.address || 'RT 13 Yosomulyo',
        surplus_notified: Boolean(m.surplusNotified),
        surplus_notified_msg: m.surplusNotifiedMsg || ''
    };
}

export function toTransaksiRow(t) {
    return {
        id: t.id,
        timestamp: t.timestamp,
        type: t.type || 'JUAL_BELI_PASAR',
        producer_sid: t.producerSid || '-',
        producer_name: t.producerName || '-',
        consumer_sid: t.consumerSid || '-',
        consumer_name: t.consumerName || '-',
        commodity: t.commodity || '-',
        quantity_kg: Number(t.quantityKg || 1),
        unit_price: Number(t.unitPrice || 0),
        subtotal: Number(t.subtotal || 0),
        producer_net: Number(t.producerNet || 0),
        delivery_method: t.deliveryMethod || 'Ambil Sendiri',
        delivery_fee: Number(t.deliveryFee || 0),
        total_paid: Number(t.totalPaid || 0),
        status: t.status || 'TERVERIFIKASI_SINGLE_ID',
        period: t.period || null,
        channel: t.channel || 'eceran_warga',
        order_status: t.orderStatus || null,
        listing_id: t.listingId || null,
        is_invalid_self_buying: Boolean(t.isInvalidSelfBuying)
    };
}

/**
 * Baris tabel transaksi: ID ganda hanya dikirim sekali (upsert dengan ID kembar dalam
 * satu batch ditolak Postgres). Data asli di state TIDAK diubah/dihapus.
 */
export function toTransaksiRows(transactions = []) {
    const seen = new Set();
    const rows = [];
    (Array.isArray(transactions) ? transactions : []).forEach(t => {
        if (!t || !t.id || seen.has(t.id)) return;
        seen.add(t.id);
        rows.push(toTransaksiRow(t));
    });
    return rows;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Hapus otomatis pesanan DIBATALKAN yang usianya > 7 hari (berdasarkan createdAtMs/cancelledAtMs)
 * agar penyimpanan database tidak menumpuk tanpa menyentuh transaksi sah maupun seed awal.
 */
export function pruneOldCancelledTransactions(transactions = [], nowMs = Date.now()) {
    if (!Array.isArray(transactions)) return [];
    return transactions.filter(t => {
        if (!t) return false;
        if (t.orderStatus !== 'DIBATALKAN') return true;
        const ts = Number(t.cancelledAtMs || t.createdAtMs || 0);
        if (!ts) return true;
        return (nowMs - ts) < SEVEN_DAYS_MS;
    });
}

export function buildStatePayload(appState = {}) {
    return {
        members: appState.members,
        listings: appState.listings,
        transactions: pruneOldCancelledTransactions(appState.transactions),
        demands: appState.demands,
        pendingNewKks: appState.pendingNewKks,
        pendingKkUpdates: appState.pendingKkUpdates,
        danaSosialInklusi: appState.danaSosialInklusi,
        activePeriod: appState.activePeriod || '2026-10',
        closedPeriods: appState.closedPeriods || [],
        lastClosedPeriod: appState.lastClosedPeriod || null,
        lastClosedAt: appState.lastClosedAt || '',
        moderationLogs: appState.moderationLogs || [],
        b2bSurplusHistory: appState.b2bSurplusHistory || [],
        inventoryAuditLogs: appState.inventoryAuditLogs || []
    };
}

/**
 * Terapkan field tambahan dari payload cloud ke appState.
 * Field yang belum ada (data cloud lama) dibiarkan: tidak error, nilai bawaan aman dipasang.
 * (flag per-transaksi/produk seperti isInvalidSelfBuying, isModerated, orderStatus, suara per SID
 * berada di dalam transactions/listings/demands, sehingga ikut otomatis.)
 */
export function applyCloudStateExtras(appState, p) {
    if (!appState || !p || typeof p !== 'object') return appState;
    if (Array.isArray(p.pendingKkUpdates)) appState.pendingKkUpdates = p.pendingKkUpdates;
    if (Number.isFinite(Number(p.danaSosialInklusi)) && p.danaSosialInklusi !== null && p.danaSosialInklusi !== undefined) {
        appState.danaSosialInklusi = Number(p.danaSosialInklusi);
    }
    if (typeof p.activePeriod === 'string' && /^\d{4}-\d{2}$/.test(p.activePeriod)) appState.activePeriod = p.activePeriod;
    if (Array.isArray(p.closedPeriods)) appState.closedPeriods = p.closedPeriods;
    if (p.lastClosedPeriod) {
        appState.lastClosedPeriod = p.lastClosedPeriod;
        appState.lastClosedAt = p.lastClosedAt || '';
    }
    if (Array.isArray(p.moderationLogs)) appState.moderationLogs = p.moderationLogs;
    if (Array.isArray(p.b2bSurplusHistory)) appState.b2bSurplusHistory = p.b2bSurplusHistory;
    if (Array.isArray(p.inventoryAuditLogs)) appState.inventoryAuditLogs = p.inventoryAuditLogs;
    // Nilai bawaan aman bila data cloud lama belum punya field-nya
    if (!appState.activePeriod) appState.activePeriod = '2026-10';
    if (!Array.isArray(appState.closedPeriods)) appState.closedPeriods = [];
    if (!Array.isArray(appState.moderationLogs)) appState.moderationLogs = [];
    if (!Array.isArray(appState.b2bSurplusHistory)) appState.b2bSurplusHistory = [];
    if (!Array.isArray(appState.inventoryAuditLogs)) appState.inventoryAuditLogs = [];
    return appState;
}

const ORDER_STATUS_RANK = Object.freeze({
    MENUNGGU_KONFIRMASI: 1,
    SIAP_DIAMBIL: 2,
    SELESAI_LUNAS: 3,
    DIBATALKAN: 4
});

function nextFreeTxId(existingIds) {
    let maxNum = 950;
    existingIds.forEach(id => {
        const m = String(id || '').match(/^TX-RT13-(\d+)$/);
        if (m) {
            const n = parseInt(m[1], 10);
            if (!Number.isNaN(n) && n > maxNum) maxNum = n;
        }
    });
    let next = maxNum + 1;
    let candidate = `TX-RT13-${String(next).padStart(3, '0')}`;
    while (existingIds.has(candidate)) {
        next += 1;
        candidate = `TX-RT13-${String(next).padStart(3, '0')}`;
    }
    existingIds.add(candidate);
    return candidate;
}

function nextFreeSid(existingSids) {
    let maxNum = 40;
    existingSids.forEach(sid => {
        const m = String(sid || '').match(/^SID-RT13-(\d+)$/i);
        if (m) {
            const n = parseInt(m[1], 10);
            if (!Number.isNaN(n) && n > maxNum) maxNum = n;
        }
    });
    let next = maxNum + 1;
    let candidate = `SID-RT13-${String(next).padStart(3, '0')}`;
    while (existingSids.has(candidate)) {
        next += 1;
        candidate = `SID-RT13-${String(next).padStart(3, '0')}`;
    }
    existingSids.add(candidate);
    return candidate;
}

/**
 * Menggabungkan perubahan dari pengguna/perangkat lain yang masuk bersamaan (concurrent multi-user writes)
 * sebelum state di-push ke Supabase, sehingga pesanan, pendaftaran warga, stok, dan suara voting
 * dari banyak pengguna yang login bersamaan tidak saling menimpa.
 */
export function mergeConcurrentCloudState(localState, remotePayload) {
    if (!localState || !remotePayload || typeof remotePayload !== 'object') return localState;

    const activeSid = localState.activeUserSid || null;

    // 1. Gabungkan Anggota / Pendaftaran Warga Baru secara aman (anti tabrakan SID)
    if (Array.isArray(remotePayload.members) && Array.isArray(localState.members)) {
        const localMembers = localState.members;
        const usedSids = new Set(localMembers.map(m => m && m.sid).filter(Boolean));
        remotePayload.members.forEach(m => { if (m && m.sid) usedSids.add(m.sid); });

        remotePayload.members.forEach(rMem => {
            if (!rMem || !rMem.sid) return;
            const sameNikLocal = rMem.rawNik ? localMembers.find(l => l && l.rawNik === rMem.rawNik) : null;
            if (sameNikLocal) return; // Orang yang sama sudah ada di state lokal

            const sameSidLocal = localMembers.find(l => l && l.sid === rMem.sid);
            if (sameSidLocal && sameSidLocal.rawNik && rMem.rawNik && sameSidLocal.rawNik !== rMem.rawNik) {
                // Dua warga baru mendaftar di detik yang sama dan mendapat nomor SID urut yang sama
                const reassignedSid = nextFreeSid(usedSids);
                if (localState.activeUserSid === sameSidLocal.sid) {
                    localState.activeUserSid = reassignedSid;
                }
                sameSidLocal.sid = reassignedSid;
                localMembers.push(JSON.parse(JSON.stringify(rMem)));
            } else if (!sameSidLocal) {
                localMembers.push(JSON.parse(JSON.stringify(rMem)));
            }
        });
    }

    // 2. Gabungkan Produk Lapak dari Produsen Lain yang Upload Bersamaan
    if (Array.isArray(remotePayload.listings) && Array.isArray(localState.listings)) {
        const localListingIds = new Set(localState.listings.map(l => l && l.id).filter(Boolean));
        remotePayload.listings.forEach(rList => {
            if (!rList || !rList.id || localListingIds.has(rList.id)) return;
            // Jangan munculkan kembali produk yang memang baru dihapus oleh produsen aktif sendiri
            if (activeSid && rList.producerSid === activeSid) return;
            localState.listings.unshift(JSON.parse(JSON.stringify(rList)));
            localListingIds.add(rList.id);
        });
    }

    // 3. Gabungkan Transaksi Pesanan Baru & Status Pesanan dari Pengguna Lain
    if (Array.isArray(remotePayload.transactions) && Array.isArray(localState.transactions)) {
        const localTxs = localState.transactions;
        const allTxIds = new Set(localTxs.map(t => t && t.id).filter(Boolean));
        remotePayload.transactions.forEach(t => { if (t && t.id) allTxIds.add(t.id); });

        const newlyImportedRemoteTxs = [];
        remotePayload.transactions.forEach(rTx => {
            if (!rTx || !rTx.id) return;
            const sameIdLocal = localTxs.find(l => l && l.id === rTx.id);
            if (!sameIdLocal) {
                const cloned = JSON.parse(JSON.stringify(rTx));
                newlyImportedRemoteTxs.push(cloned);
                return;
            }
            const isDifferentOrderCollision = (
                (sameIdLocal.consumerSid || '') !== (rTx.consumerSid || '') ||
                (sameIdLocal.producerSid || '') !== (rTx.producerSid || '') ||
                (sameIdLocal.commodity || '') !== (rTx.commodity || '')
            );
            if (isDifferentOrderCollision) {
                // Dua pembeli checkout di detik yang sama dan menghasilkan TX-RT13-NNN kembar -> beri ID urut berikutnya untuk transaksi lokal
                sameIdLocal.id = nextFreeTxId(allTxIds);
                newlyImportedRemoteTxs.push(JSON.parse(JSON.stringify(rTx)));
                return;
            }
            // Transaksi yang sama: pertahankan status siklus pesanan yang lebih maju
            const localRank = ORDER_STATUS_RANK[sameIdLocal.orderStatus] || 0;
            const remoteRank = ORDER_STATUS_RANK[rTx.orderStatus] || 0;
            if (remoteRank > localRank) {
                sameIdLocal.orderStatus = rTx.orderStatus;
                if (rTx.processedAt) sameIdLocal.processedAt = rTx.processedAt;
                if (rTx.completedAt) sameIdLocal.completedAt = rTx.completedAt;
                if (rTx.cancelledAt) sameIdLocal.cancelledAt = rTx.cancelledAt;
                if (rTx.stockRestored) sameIdLocal.stockRestored = true;
                if (rTx.stockDeducted) sameIdLocal.stockDeducted = true;
            }
        });

        if (newlyImportedRemoteTxs.length > 0) {
            // Sesuaikan stok listing lokal atas pesanan baru dari pembeli lain yang belum sempat terhitung
            newlyImportedRemoteTxs.forEach(rTx => {
                if (rTx.stockDeducted && rTx.orderStatus !== 'DIBATALKAN' && !rTx.stockRestored && Array.isArray(localState.listings)) {
                    const targetListing = localState.listings.find(l =>
                        l && (l.id === rTx.listingId || (l.producerSid === rTx.producerSid && l.commodity === rTx.commodity))
                    );
                    if (targetListing) {
                        const qty = Number(rTx.quantityKg) || 0;
                        targetListing.availableStockKg = Math.max(0, (Number(targetListing.availableStockKg) || 0) - qty);
                        targetListing.localAbsorbedKg = (Number(targetListing.localAbsorbedKg) || 0) + qty;
                    }
                }
            });
            localState.transactions = [...newlyImportedRemoteTxs, ...localTxs];
        }
    }

    // 4. Gabungkan Voting Musyawarah Pangan (Union SID Pemilih 1 SID = 1 Suara)
    if (Array.isArray(remotePayload.demands) && Array.isArray(localState.demands)) {
        const localDemands = localState.demands;
        remotePayload.demands.forEach(rDem => {
            if (!rDem || !rDem.id) return;
            const lDem = localDemands.find(d => d && d.id === rDem.id);
            if (!lDem) {
                localDemands.unshift(JSON.parse(JSON.stringify(rDem)));
                return;
            }
            const localVoters = new Set([...(lDem.voters || []), ...(lDem.votedSids || [])]);
            const remoteVoters = [...(rDem.voters || []), ...(rDem.votedSids || [])];
            let addedRemoteVoters = 0;
            remoteVoters.forEach(sid => {
                if (sid && !localVoters.has(sid)) {
                    localVoters.add(sid);
                    addedRemoteVoters += 1;
                }
            });
            if (addedRemoteVoters > 0) {
                const mergedArr = Array.from(localVoters);
                lDem.voters = mergedArr;
                lDem.votedSids = [...mergedArr];
                lDem.votes = Math.max((Number(lDem.votes) || 0) + addedRemoteVoters, Number(rDem.votes) || 0, mergedArr.length);
                const threshold = Number(lDem.targetVotes || lDem.threshold) || 10;
                if (lDem.votes >= threshold && lDem.status === 'VOTING') {
                    lDem.status = 'MENUNGGU_PEMASOK';
                }
            }
        });
    }

    // 5. Gabungkan Riwayat Audit & Periode Buku Besar
    const mergeById = (localArr, remoteArr) => {
        if (!Array.isArray(remoteArr)) return Array.isArray(localArr) ? localArr : [];
        const base = Array.isArray(localArr) ? localArr : [];
        const seen = new Set(base.map(x => x && x.id).filter(Boolean));
        const extra = remoteArr.filter(x => x && x.id && !seen.has(x.id));
        return extra.length > 0 ? [...extra, ...base] : base;
    };
    localState.moderationLogs = mergeById(localState.moderationLogs, remotePayload.moderationLogs);
    localState.b2bSurplusHistory = mergeById(localState.b2bSurplusHistory, remotePayload.b2bSurplusHistory);
    localState.inventoryAuditLogs = mergeById(localState.inventoryAuditLogs, remotePayload.inventoryAuditLogs);
    if (Array.isArray(remotePayload.closedPeriods)) {
        localState.closedPeriods = Array.from(new Set([...(localState.closedPeriods || []), ...remotePayload.closedPeriods]));
    }

    return localState;
}
