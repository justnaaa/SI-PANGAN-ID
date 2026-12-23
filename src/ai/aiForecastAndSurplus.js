/**
 * @file src/ai/aiForecastAndSurplus.js
 * @description Mesin Machine Learning & AI SI-PANGAN ID:
 *              - Peramalan Kapasitas Panen vs Daya Serap 40 KK RT 13
 *              - Deteksi Otomatis Surplus / Defisit per Komoditas & per Produsen
 *              - Alur Tarik Data Surplus Admin -> Notifikasi Produsen -> Konfirmasi Produsen -> Pusat Penarikan Surplus Koperasi/MBG
 */

export function initAiForecastAndSurplusEngine() {
        function formatRupiah(n) {
            return typeof window.formatRupiah === 'function' ? window.formatRupiah(n) : 'Rp ' + Number(n).toLocaleString('id-ID');
        }

        // TAB 4: AI MATCHING, PREDIKSI & ROUND-ROBIN ALLOCATION
        window.renderAiMatchingPanel = function renderAiMatchingPanel() {
            const container = document.getElementById('aiMatchingRecommendationsContainer');
            if (!container) return;

            // 1. Ambil seluruh warga dengan status Prioritas Bantuan (RENTAN_PRIORITAS)
            const vulnerable = window.appState.members
                .filter(m => m.socialTier === 'RENTAN_PRIORITAS')
                .map(m => {
                    if (m.aiScore === undefined) {
                        const ai = calculateAiVulnerability(m.monthlyIncome || 950000, m.familySize || 4, m.monthlyFoodNeedKg || 35);
                        m.aiScore = ai.score;
                    }
                    if (m.aidReceivedThisMonth === undefined) {
                        m.aidReceivedThisMonth = false;
                    }
                    return m;
                });

            if (vulnerable.length === 0) {
                container.innerHTML = '<div class="col-span-2 p-6 rounded-xl bg-stone-50 text-center text-stone-500">Tidak ada data warga dalam kategori Prioritas Bantuan.</div>';
                return;
            }

            // 2. ATURAN ROUND-ROBIN ALLOCATION:
            // - Urutkan warga berdasarkan Skor AI tertinggi
            // - Prioritaskan mereka yang BELUM menerima bantuan (aidReceivedThisMonth === false)
            // - Warga yang SUDAH menerima bantuan (aidReceivedThisMonth === true) digeser ke posisi bawah
            vulnerable.sort((a, b) => {
                if (!a.aidReceivedThisMonth && b.aidReceivedThisMonth) return -1;
                if (a.aidReceivedThisMonth && !b.aidReceivedThisMonth) return 1;
                return (b.aiScore || 0) - (a.aiScore || 0);
            });

            // Paket pangan komunitas yang disesuaikan
            const packagesPresets = [
                {
                    matchedProduce: [
                        { name: "Beras Ciherang Pulen", qtyKg: 10, priceKg: 12000, source: "Pak Hendra (SID-RT13-003)" },
                        { name: "Sayur Bayam Segar", qtyKg: 2, priceKg: 7500, source: "Ibu Sri Wahyuni (SID-RT13-002)" }
                    ],
                    scoreBase: 96.4,
                    totalCost: 135000
                },
                {
                    matchedProduce: [
                        { name: "Tempe Daun & Tahu", qtyKg: 5, priceKg: 10000, source: "Ibu Ratna (SID-RT13-004)" },
                        { name: "Lele Segar Bioflok", qtyKg: 2, priceKg: 22000, source: "Pak Joko (SID-RT13-006)" }
                    ],
                    scoreBase: 94.2,
                    totalCost: 94000
                },
                {
                    matchedProduce: [
                        { name: "Beras Ciherang Pulen", qtyKg: 10, priceKg: 12000, source: "Pak Hendra (SID-RT13-003)" },
                        { name: "Telur Ayam RT 13", qtyKg: 2, priceKg: 26000, source: "Ibu Dewi (SID-RT13-009)" }
                    ],
                    scoreBase: 95.8,
                    totalCost: 172000
                },
                {
                    matchedProduce: [
                        { name: "Sayur Bayam Segar", qtyKg: 3, priceKg: 7500, source: "Ibu Sri Wahyuni (SID-RT13-002)" },
                        { name: "Tempe Daun & Tahu", qtyKg: 4, priceKg: 10000, source: "Ibu Ratna (SID-RT13-004)" }
                    ],
                    scoreBase: 92.5,
                    totalCost: 62500
                }
            ];

            // Dynamic Matching by-system dari stok produsen aktif di lapak (fallback ke preset jika stok kosong)
            function buildDynamicAidPackage(member, idx) {
                const fallback = packagesPresets[idx % packagesPresets.length];
                const activeListings = (window.appState.listings || []).filter(l =>
                    l && !l.isModerated && Number(l.stockKg || 0) >= 2 && l.producerSid !== member.sid
                );
                if (activeListings.length < 2) return fallback;

                const staples = activeListings.filter(l => /beras|tempe|tahu|telur|lele|nila|ayam/i.test(l.commodity || ''))
                    .sort((a, b) => Number(b.stockKg || 0) - Number(a.stockKg || 0));
                const greens = activeListings.filter(l => /bayam|kangkung|sawi|bawang|cabai|sayur/i.test(l.commodity || ''))
                    .sort((a, b) => Number(b.stockKg || 0) - Number(a.stockKg || 0));

                const pick1 = staples[idx % Math.max(1, staples.length)] || activeListings[0];
                const pick2 = greens[idx % Math.max(1, greens.length)] || activeListings.find(l => l.id !== pick1.id) || activeListings[1];
                if (!pick1 || !pick2 || pick1.id === pick2.id) return fallback;

                const getProdLabel = (l) => {
                    const p = (window.appState.members || []).find(mem => mem.sid === l.producerSid);
                    const pName = p ? getMemberDisplayName(p) : (l.producerName || 'Produsen RT 13');
                    return `${pName} (${l.producerSid})`;
                };

                const qty1 = Math.min(Number(pick1.stockKg || 2), /beras/i.test(pick1.commodity) ? 5 : 3);
                const qty2 = Math.min(Number(pick2.stockKg || 2), 2);
                const items = [
                    { name: pick1.commodity, qtyKg: qty1, priceKg: Number(pick1.pricePerKg || 0), source: getProdLabel(pick1) },
                    { name: pick2.commodity, qtyKg: qty2, priceKg: Number(pick2.pricePerKg || 0), source: getProdLabel(pick2) }
                ];
                const totalCost = items.reduce((s, it) => s + (it.qtyKg * it.priceKg), 0);
                if (totalCost <= 0) return fallback;
                return {
                    matchedProduce: items,
                    scoreBase: Math.min(98.5, 92 + Math.min(6, (Number(pick1.stockKg || 0) + Number(pick2.stockKg || 0)) / 10)),
                    totalCost
                };
            }

            // Tampilkan rekomendasi warga teratas (hingga 4 kartu alokasi)
            const displayVulnerable = vulnerable.slice(0, 4);

            container.innerHTML = displayVulnerable.map((m, idx) => {
                const pkg = buildDynamicAidPackage(m, idx);
                const matchPct = Math.min(99, Math.round((m.aiScore * 0.6) + (pkg.scoreBase * 0.4)));
                const isFulfilled = m.aidReceivedThisMonth === true;

                return `
                    <div class="bg-white rounded-2xl border ${isFulfilled ? 'border-stone-200 bg-stone-50/50 opacity-90' : 'border-forest-300 ring-1 ring-forest-400/20'} p-5 shadow-xs space-y-3.5 flex flex-col justify-between transition-all">
                        <div class="space-y-2">
                            <div class="flex items-center justify-between">
                                ${isFulfilled ? `
                                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-stone-200 text-stone-700 border border-stone-300 flex items-center gap-1">
                                        <i class="fa-solid fa-circle-check text-stone-500"></i> Kebutuhan Bulan Ini: Terpenuhi
                                    </span>
                                ` : `
                                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-terracotta-100 text-terracotta-900 border border-terracotta-200 flex items-center gap-1">
                                        <i class="fa-solid fa-star text-terracotta-600"></i> Rekomendasi #${idx + 1} (Prioritas Utama)
                                    </span>
                                `}
                                <div class="flex items-center gap-1 text-forest-800 font-mono font-bold text-xs">
                                    <i class="fa-solid fa-bolt text-paddy-500"></i> AI Match: ${matchPct}%
                                </div>
                            </div>

                            <div>
                                <span class="text-[11px] text-stone-500 block">Penerima Manfaat Single Identity:</span>
                                <h4 class="font-bold text-stone-900 text-sm flex items-center gap-1.5">
                                    <span>${getMemberDisplayName(m)}</span>
                                    <span class="text-stone-400 font-mono font-normal text-xs">(${m.sid})</span>
                                </h4>
                                <p class="text-[11px] text-stone-500 mt-0.5">
                                    ${m.familySize} Jiwa • Skor AI: <strong class="text-stone-800 font-mono">${m.aiScore}/100</strong> • Kebutuhan: ${m.monthlyFoodNeedKg} Kg/bln
                                </p>
                                <p class="text-[10px] text-stone-400"><i class="fa-solid fa-location-dot text-stone-400 mr-1"></i>${m.address}</p>
                            </div>

                            <div class="p-3 rounded-xl bg-forest-50/70 border border-forest-200 space-y-1.5">
                                <span class="text-[10px] font-bold uppercase tracking-wider text-forest-800 block">
                                    ${(m.role === 'PRODUSEN') ? 'Bantuan Paket Pangan Gizi + Subsidi Modal Bahan Baku UKM' : 'Paket Pangan Bergizi yang Diserap:'}
                                </span>
                                ${pkg.matchedProduce.map(p => `
                                    <div class="flex justify-between text-xs text-stone-800">
                                        <span>${p.name} (${p.qtyKg} Kg) <span class="text-[10px] text-stone-500">dari ${p.source}</span></span>
                                        <span class="font-mono font-bold">${formatRupiah(p.qtyKg * p.priceKg)}</span>
                                    </div>
                                `).join('')}
                                <div class="pt-1.5 border-t border-forest-200 flex justify-between font-bold text-xs text-forest-900">
                                    <span>Total Alokasi Bantuan:</span>
                                    <span class="font-mono">${formatRupiah(pkg.totalCost)}</span>
                                </div>
                            </div>

                            <div class="text-[10px] text-stone-500 flex items-center justify-between">
                                <span><strong>Rotasi Pemerataan:</strong> ${isFulfilled ? 'Sudah tersalurkan (giliran berikutnya)' : 'Siap dialokasikan bulan ini'}</span>
                                <span class="font-mono text-stone-400">${m.distanceKm || 0.2} km</span>
                            </div>
                        </div>

                        ${isFulfilled ? `
                            <button disabled class="w-full py-2.5 rounded-xl bg-stone-200 text-stone-500 text-xs font-semibold cursor-not-allowed flex items-center justify-center gap-2">
                                <i class="fa-solid fa-check"></i>
                                <span>Bantuan Bulan Ini Telah Diterima (Rotasi Selesai)</span>
                            </button>
                        ` : `
                            <button onclick="executeFoodAid('${m.sid}', ${pkg.totalCost})" class="w-full py-2.5 rounded-xl bg-forest-800 hover:bg-forest-900 text-white text-xs font-bold transition flex items-center justify-center gap-2 shadow-xs">
                                <i class="fa-solid fa-gift"></i>
                                <span>Eksekusi Penyaluran Bantuan Inklusif (${formatRupiah(pkg.totalCost)})</span>
                            </button>
                        `}
                    </div>
                `;
            }).join('');
        }

        window.executeFoodAid = function executeFoodAid(beneficiarySid, costAmount) {
            if (window.appState.danaSosialInklusi < costAmount) {
                showToast("Kas Tidak Mencukupi", `Saldo kas inklusi (${formatRupiah(window.appState.danaSosialInklusi)}) kurang untuk mendanai bantuan ${formatRupiah(costAmount)}.`, "error");
                return;
            }

            const beneficiary = window.appState.members.find(m => m.sid === beneficiarySid || m.sidShort === beneficiarySid);
            window.appState.danaSosialInklusi -= costAmount;

            if (beneficiary) {
                // Rotasi Pemerataan: Tandai warga sudah menerima bantuan bulan ini
                beneficiary.aidReceivedThisMonth = true;
                beneficiary.subsidyReceivedKg = (beneficiary.subsidyReceivedKg || 0) + 12;
            }

            // Catat ke Buku Kas / Transaksi Ekosistem (DISTRIBUSI BANTUAN PANGAN)
            const txId = `TX-RT13-AID${Math.floor(100 + Math.random() * 900)}`;
            window.appState.transactions.unshift({
                id: txId,
                timestamp: "Baru Saja • Bantuan Inklusi",
                type: "DISTRIBUSI_BANTUAN_PANGAN",
                typeName: "DISTRIBUSI BANTUAN PANGAN",
                producerSid: "MULTIPLE-PRODUSEN",
                producerName: "Surplus Petani Lokal RT 13",
                consumerSid: beneficiarySid,
                consumerName: beneficiary ? beneficiary.name : "Warga Prioritas Bantuan",
                commodity: "Paket Pangan Bergizi (Beras & Sayur Panen Lokal)",
                quantityKg: 12,
                unitPrice: 0,
                subtotal: costAmount,
                producerNet: costAmount,
                deliveryMethod: "Diantar Pengurus RT 13 & KWT",
                deliveryFee: 0,
                totalPaid: costAmount,
                status: "TERDISTRIBUSI_BANTUAN"
            });

            if (typeof window.saveStateToLocal === 'function') window.saveStateToLocal();
            if (typeof window.syncAllDataToSupabaseNow === 'function') window.syncAllDataToSupabaseNow(false);
            renderAll();
            showToast("Bantuan Disalurkan!", `Penyaluran bantuan senilai ${formatRupiah(costAmount)} berhasil. Rotasi round-robin diaktifkan: antrean digeser ke warga berikutnya.`, "success");
        }

        // --- 5.5 ASISTEN PERAMAL KEBUTUHAN & PANEN LINGKUNGAN (PROYEKSI 3 HARI - ENGINE NYATA) ---
        window.currentSurplusScenario = 'SURPLUS_SAYUR';

        // Fungsi Tarik Otomatis Data Nyata dari Ekosistem Aktif (Non-Template)
        window.syncLiveSurplusData = function syncLiveSurplusData() {
            const listings = window.appState.listings || [];
            const members = window.appState.members || [];
            const demands = window.appState.demands || [];
            const transactions = window.appState.transactions || [];

            // 1. Total Pasokan Tersedia Riil di Etalase
            const totalStockLive = listings.reduce((sum, l) => sum + (Number(l.availableStockKg) || 0), 0);

            // 2. Kebutuhan Konsumsi Riil 40 KK (Proyeksi 3 Hari = 10% dari Kebutuhan Bulanan SID)
            const baseNeed3Days = Math.round(members.reduce((sum, m) => sum + (Number(m.monthlyFoodNeedKg) || 30), 0) * 0.10);
            const votingDemandSum = demands.reduce((sum, d) => sum + Math.round((Number(d.targetKg) || 20) * ((d.votes || 0) / 10)), 0);
            const totalDemandLive = Math.max(30, baseNeed3Days + votingDemandSum);

            // Update Input
            const harvestInput = document.getElementById('surplusHarvestKg');
            const demandInput = document.getElementById('surplusDemandKg');
            if (harvestInput) harvestInput.value = totalStockLive;
            if (demandInput) demandInput.value = totalDemandLive;

            // Jalankan kalkulasi engine
            calculateSurplusPrediction(true);

            showToast("Sinkronisasi Selesai", `Data Riil Ditarik: Pasokan ${totalStockLive} Kg • Kebutuhan Konsumsi ${totalDemandLive} Kg.`, "success");
        }

        window.calculateSurplusPrediction = function calculateSurplusPrediction(isLiveSync = false) {
            const harvestInput = document.getElementById('surplusHarvestKg');
            const demandInput = document.getElementById('surplusDemandKg');

            const harvest = Math.max(0, Number(harvestInput?.value || 80));
            const demand = Math.max(0, Number(demandInput?.value || 60));

            // Hitung selisih: Total Panen dikurangi Konsumsi Lokal
            const surplus = harvest - demand;

            // Tentukan satuan
            const unitLabel = currentSurplusScenario === 'DEFISIT_TELUR' ? 'Butir' : 'Kg';

            // Hitung persentase rasio serapan lokal vs spillover pasar luar
            let localPct = 0;
            let spilloverPct = 0;

            if (harvest > 0) {
                if (surplus > 0) {
                    localPct = Math.round((demand / harvest) * 100);
                    spilloverPct = 100 - localPct;
                } else {
                    localPct = 100;
                    spilloverPct = 0;
                }
            }

            // Perbarui Metric Cards
            const displayTotal = document.getElementById('surplusDisplayTotal');
            const displayLocal = document.getElementById('surplusDisplayLocal');
            const displayDiff = document.getElementById('surplusDisplayDiff');
            const displayLocalSub = document.getElementById('surplusDisplayLocalSub');
            const displayDiffSub = document.getElementById('surplusDisplayDiffSub');

            const currentMembers = window.appState?.members || [];
            const kkCount = currentMembers.length || 40;
            const totalJiwa = currentMembers.reduce((s, m) => s + (Number(m.familySize) || 4), 0);

            if (displayTotal) displayTotal.textContent = `${harvest.toLocaleString('id-ID')} ${unitLabel}`;
            if (displayLocal) displayLocal.textContent = `${Math.min(harvest, demand).toLocaleString('id-ID')} ${unitLabel}`;
            if (displayLocalSub) displayLocalSub.textContent = `Terserap oleh ${kkCount} KK (${totalJiwa} Jiwa)`;

            if (displayDiff) {
                if (surplus > 0) {
                    displayDiff.textContent = `+${surplus.toLocaleString('id-ID')} ${unitLabel}`;
                    displayDiff.className = "serif-heading text-2xl font-bold text-emerald-800 mono-num";
                    if (displayDiffSub) displayDiffSub.textContent = "Surplus Spillover ke Koperasi";
                } else if (surplus === 0) {
                    displayDiff.textContent = `0 ${unitLabel}`;
                    displayDiff.className = "serif-heading text-2xl font-bold text-forest-700 mono-num";
                    if (displayDiffSub) displayDiffSub.textContent = "Pasokan Seimbang (100% RT 13)";
                } else {
                    displayDiff.textContent = `${surplus.toLocaleString('id-ID')} ${unitLabel}`;
                    displayDiff.className = "serif-heading text-2xl font-bold text-amber-700 mono-num";
                    if (displayDiffSub) displayDiffSub.textContent = `Defisit ${(demand - harvest).toLocaleString('id-ID')} ${unitLabel}`;
                }
            }

            // Perbarui Progress Bar secara real-time
            const barLocal = document.getElementById('surplusBarLocal');
            const barSpillover = document.getElementById('surplusBarSpillover');
            const barLocalText = document.getElementById('surplusBarLocalText');
            const barSpilloverText = document.getElementById('surplusBarSpilloverText');
            const ratioPill = document.getElementById('surplusRatioPill');
            const labelLocalDetail = document.getElementById('surplusLabelLocalDetail');
            const labelSpilloverDetail = document.getElementById('surplusLabelSpilloverDetail');

            if (barLocal) {
                barLocal.style.width = `${localPct}%`;
                if (barLocalText) barLocalText.textContent = localPct > 15 ? `Lokal: ${localPct}%` : `${localPct}%`;
            }
            if (barSpillover) {
                barSpillover.style.width = `${spilloverPct}%`;
                if (barSpilloverText) barSpilloverText.textContent = spilloverPct > 15 ? `Koperasi: ${spilloverPct}%` : (spilloverPct > 0 ? `${spilloverPct}%` : '');
            }

            if (ratioPill) {
                ratioPill.textContent = `${localPct}% Serapan RT 13 • ${spilloverPct}% Dialihkan Koperasi`;
                ratioPill.className = surplus > 0
                    ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300'
                    : 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300';
            }

            if (labelLocalDetail) {
                labelLocalDetail.innerHTML = `<i class="fa-solid fa-arrow-down-short-wide text-emerald-600"></i> Serapan Lokal ${kkCount} KK: ${Math.min(harvest, demand).toLocaleString('id-ID')} ${unitLabel} (${localPct}%)`;
            }
            if (labelSpilloverDetail) {
                labelSpilloverDetail.innerHTML = `Dialihkan ke Koperasi: ${Math.max(0, surplus).toLocaleString('id-ID')} ${unitLabel} (${spilloverPct}%) <i class="fa-solid fa-arrow-up-right-from-square text-amber-600"></i>`;
            }

            // Area hasil (Result Display): KALKULASI DINAMIS BERBASIS DATA RIIL (BUKAN TEMPLATE MATI)
            const resultBox = document.getElementById('surplusResultBox');
            if (resultBox) {
                if (surplus > 0) {
                    resultBox.className = "p-4 sm:p-5 rounded-2xl bg-emerald-50/90 border-2 border-emerald-300 text-emerald-950 flex items-start gap-3 shadow-xs transition-all duration-300";
                    resultBox.innerHTML = `
                        <div class="w-9 h-9 rounded-xl bg-emerald-700 text-white flex items-center justify-center shrink-0 text-base shadow-xs">
                            <i class="fa-solid fa-scale-balanced"></i>
                        </div>
                        <div class="space-y-1.5 flex-1">
                            <div class="flex items-center justify-between flex-wrap gap-1">
                                <span class="text-[10px] font-bold uppercase tracking-wider text-emerald-800 bg-emerald-100/90 px-2 py-0.5 rounded inline-block font-mono border border-emerald-200">
                                    Proyeksi 3 Hari • Diagnosis Surplus Terukur (+${surplus} ${unitLabel})
                                </span>
                                <span class="text-[10px] font-bold text-emerald-800 font-mono">${isLiveSync ? '● Live Aggregated Data' : 'Simulasi Presisi'}</span>
                            </div>
                            <p class="text-xs sm:text-sm text-emerald-950 font-bold leading-relaxed">
                                Neraca Pangan Positif: Volume panen aktif produsen (${harvest} ${unitLabel}) melebihi estimasi kebutuhan konsumsi ${kkCount} KK (${demand} ${unitLabel}). Terdapat surplus bersih senilai +${surplus} ${unitLabel}.
                            </p>
                            <div class="text-[11px] text-emerald-900 leading-normal bg-white/70 p-2.5 rounded-lg border border-emerald-200/60 space-y-1">
                                <p><strong class="text-emerald-950 font-semibold"><i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i>Tindakan Sistem Otomatis:</strong></p>
                                <p>1. Memprioritaskan alokasi ${Math.min(harvest, demand)} ${unitLabel} (100% serapan lokal) untuk dapur warga RT 13 dengan 0% biaya perantara.</p>
                                <p>2. Mengalihkan kelebihan ${surplus} ${unitLabel} (${spilloverPct}%) ke Koperasi Kelurahan Yosomulyo untuk menjaga kesegaran komoditas dan stabilitas harga petani.</p>
                            </div>
                        </div>
                    `;
                } else if (surplus < 0) {
                    const absDefisit = Math.abs(surplus);
                    resultBox.className = "p-4 sm:p-5 rounded-2xl bg-amber-50/90 border-2 border-amber-300 text-amber-950 flex items-start gap-3 shadow-xs transition-all duration-300";
                    resultBox.innerHTML = `
                        <div class="w-9 h-9 rounded-xl bg-amber-700 text-white flex items-center justify-center shrink-0 text-base shadow-xs">
                            <i class="fa-solid fa-triangle-exclamation"></i>
                        </div>
                        <div class="space-y-1.5 flex-1">
                            <div class="flex items-center justify-between flex-wrap gap-1">
                                <span class="text-[10px] font-bold uppercase tracking-wider text-amber-800 bg-amber-100/90 px-2 py-0.5 rounded inline-block font-mono border border-amber-200">
                                    Proyeksi 3 Hari • Peringatan Defisit Pangan (-${absDefisit} ${unitLabel})
                                </span>
                                <span class="text-[10px] font-bold text-amber-800 font-mono">${isLiveSync ? '● Live Aggregated Data' : 'Simulasi Presisi'}</span>
                            </div>
                            <p class="text-xs sm:text-sm text-amber-950 font-bold leading-relaxed">
                                Peringatan Pasokan Rendah: Estimasi kebutuhan konsumsi 40 KK (${demand} ${unitLabel}) melampaui stok panen yang tersedia (${harvest} ${unitLabel}). Terdapat defisit pasokan sebesar -${absDefisit} ${unitLabel}.
                            </p>
                            <div class="text-[11px] text-amber-900 leading-normal bg-white/70 p-2.5 rounded-lg border border-amber-200/60 space-y-1">
                                <p><strong class="text-amber-950 font-semibold"><i class="fa-solid fa-seedling text-amber-600 mr-1"></i>Tindakan Sistem Otomatis:</strong></p>
                                <p>1. Menerbitkan <strong>Sinyal Tanam Prioritas</strong> di Papan Musyawarah agar KWT & peternak pekarangan meningkatkan kapasitas produksi komoditas ini.</p>
                                <p>2. Menyalurkan cadangan lumbung darurat RT 13 khusus untuk 5 KK klaster rentan stunting agar asupan nutrisi tidak terganggu.</p>
                            </div>
                        </div>
                    `;
                } else {
                    resultBox.className = "p-4 sm:p-5 rounded-2xl bg-forest-50/90 border-2 border-forest-300 text-forest-950 flex items-start gap-3 shadow-xs transition-all duration-300";
                    resultBox.innerHTML = `
                        <div class="w-9 h-9 rounded-xl bg-forest-800 text-white flex items-center justify-center shrink-0 text-base shadow-xs">
                            <i class="fa-solid fa-check-double"></i>
                        </div>
                        <div class="space-y-1.5 flex-1">
                            <span class="text-[10px] font-bold uppercase tracking-wider text-forest-800 bg-forest-100 px-2 py-0.5 rounded inline-block font-mono border border-forest-200">
                                Proyeksi 3 Hari • Keseimbangan Pangan Sempurna (100% Ekosistem Serasi)
                            </span>
                            <p class="text-xs sm:text-sm text-forest-950 font-bold leading-relaxed">
                                Pasokan panen (${harvest} ${unitLabel}) sama persis dengan daya serap kebutuhan konsumsi 40 KK (${demand} ${unitLabel}). Seluruh hasil kebun terserap habis tanpa sisa susut pascapanen.
                            </p>
                        </div>
                    `;
                }
            }
        }

        window.setSurplusScenario = function setSurplusScenario(harvestKg, demandKg, scenarioType) {
            currentSurplusScenario = scenarioType || (harvestKg === 80 ? 'SURPLUS_SAYUR' : (harvestKg === 50 ? 'DEFISIT_TELUR' : 'SURPLUS_BERAS'));
            const harvestInput = document.getElementById('surplusHarvestKg');
            const demandInput = document.getElementById('surplusDemandKg');
            if (harvestInput) harvestInput.value = harvestKg;
            if (demandInput) demandInput.value = demandKg;
            calculateSurplusPrediction();
            const label = currentSurplusScenario === 'SURPLUS_SAYUR' ? 'Surplus Sayur KWT (+20 Kg)' : (currentSurplusScenario === 'DEFISIT_TELUR' ? 'Defisit Telur Ayam (-30 Butir)' : 'Beras 1 Ton Bapak A (+400 Kg)');
            showToast("Skenario Diterapkan", `${label}: Panen ${harvestKg} • Kebutuhan ${demandKg}`, "info");
        }

        // Alias fungsi agar kompatibel dengan pemanggilan simulasi
        window.runSurplusSimulation = function runSurplusSimulation() {
            calculateSurplusPrediction();
        }


        window.renderPerProducerAiForecast = function renderPerProducerAiForecast() {
            const D = window.SiPanganDomain;
            const tbody = document.getElementById('aiPerProducerForecastBody');
            const highlightBox = document.getElementById('aiPersonalProducerHighlightBox');
            const cardsGrid = document.getElementById('aiSpecificProductCardsGrid');
            const mlBar = document.getElementById('aiTechnicalMlMetricsBar');

            const members = (window.appState.members || []).filter(m => !m.isDemoAccount);
            const listings = (window.appState.listings || []).filter(l => !l.isDemoListing);
            const trainingRetailTxs = D ? D.getTrainingTransactions(window.appState.transactions || []) : (window.appState.transactions || []);
            const validAllTxs = D ? D.getValidTransactions(window.appState.transactions || []) : (window.appState.transactions || []);
            const producers = members.filter(m => m.role === 'PRODUSEN' || m.isDualRole);
            const baseline = D ? D.computeCommunityBaselineNeeds(members) : null;

            const activeSid = window.appState?.activeUserSid;
            const currentRole = D ? D.resolveEffectiveRole(window.appState) : (window.appState?.activeRole || 'KONSUMEN');
            const isAdmin = currentRole === 'ADMIN';

            // Sembunyikan metrik teknis ML ("Confidence", "Elastisitas Harga", "10 Produsen KWT Aktif") untuk non-Admin (Task 4.3)
            if (mlBar) {
                mlBar.classList.toggle('hidden', !isAdmin);
            }

            const mlAccEl = document.getElementById('mlAccuracyBadge');
            const mlCapEl = document.getElementById('mlProducerCapLabel');
            const mlPihpsEl = document.getElementById('mlPihpsCommodityCountLabel');
            const mlTxEl = document.getElementById('mlTransactionsCountLabel');

            const confidence = Math.min(99.4, (91.5 + (trainingRetailTxs.length * 0.065))).toFixed(1).replace('.', ',');
            if (mlAccEl) mlAccEl.textContent = `${confidence}% Confidence`;
            if (mlCapEl) mlCapEl.textContent = `${producers.length} Produsen KWT Aktif`;
            if (mlTxEl) mlTxEl.textContent = `${trainingRetailTxs.length}`;
            if (mlPihpsEl) {
                const pihpsCount = Object.keys(window.LAMPUNG_MARKET_INTELLIGENCE || {}).length || 11;
                mlPihpsEl.textContent = `Elastisitas Harga ${pihpsCount} Komoditas`;
            }
            document.querySelectorAll('.dynamic-tx-count').forEach(el => {
                el.textContent = `${validAllTxs.length}`;
            });

            // Helper estimasi kebutuhan mingguan (Kg/mgg) dari kombinasi Baseline KK + Transaksi Eceran Tersanitasi (Task 2.9, 5.1, 5.2, 5.3)
            function estimateWeeklyDemandForCommodity(commodityName, producerSid) {
                const cLow = String(commodityName || '').toLowerCase();
                let catBaselineWeekly = 12;
                let catProducerCount = 1;
                if (baseline) {
                    if (cLow.includes('beras') || cLow.includes('padi')) {
                        catBaselineWeekly = Math.round(baseline.weekly.berasKg * 0.75);
                    } else if (cLow.includes('telur bebek')) {
                        catBaselineWeekly = Math.max(6, Math.round(baseline.weekly.telurKg * 0.25));
                    } else if (cLow.includes('telur')) {
                        catBaselineWeekly = Math.max(10, Math.round(baseline.weekly.telurKg * 0.45));
                    } else if (cLow.includes('lele')) {
                        catBaselineWeekly = Math.max(10, Math.round(baseline.weekly.ikanKg * 0.35));
                    } else if (cLow.includes('nila') || cLow.includes('ikan')) {
                        catBaselineWeekly = Math.max(8, Math.round(baseline.weekly.ikanKg * 0.30));
                    } else if (cLow.includes('ayam')) {
                        catBaselineWeekly = Math.max(8, Math.round(baseline.weekly.ayamKg * 0.45));
                    } else if (cLow.includes('kangkung')) {
                        catBaselineWeekly = Math.max(11, Math.round(baseline.weekly.sayurKg * 0.145));
                    } else if (cLow.includes('bayam')) {
                        catBaselineWeekly = Math.max(10, Math.round(baseline.weekly.sayurKg * 0.13));
                    } else if (cLow.includes('sawi') || cLow.includes('caisim')) {
                        catBaselineWeekly = Math.max(4, Math.round(baseline.weekly.sayurKg * 0.055));
                    } else if (cLow.includes('daun bawang') || cLow.includes('bawang')) {
                        catBaselineWeekly = Math.max(4, Math.round(baseline.weekly.sayurKg * 0.055));
                    } else if (cLow.includes('cabai') || cLow.includes('cabe')) {
                        catBaselineWeekly = Math.max(4, Math.round(baseline.weekly.sayurKg * 0.05));
                    } else {
                        catBaselineWeekly = Math.max(5, Math.round(baseline.weekly.sayurKg * 0.08));
                    }
                }
                const cleanWords = cLow.replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);
                const keyword = (cleanWords[0] === 'sayur' || cleanWords[0] === 'ikan' || cleanWords[0] === 'telur') && cleanWords[1]
                    ? cleanWords[1]
                    : (cleanWords[0] || '');
                const matchingRetailTxs = trainingRetailTxs.filter(t =>
                    t.producerSid === producerSid &&
                    (!keyword || String(t.commodity || '').toLowerCase().includes(keyword))
                );
                if (D && typeof D.computeWeightedWeeklyDemand === 'function') {
                    return D.computeWeightedWeeklyDemand(catBaselineWeekly, matchingRetailTxs, catProducerCount);
                }
                return Math.max(4, Math.round(catBaselineWeekly / catProducerCount));
            }

            const forecastList = [];
            producers.forEach(p => {
                // Gunakan SID asli pemilik produk (Task 2.6 - tidak pernah dari index + 1)
                const realSid = p.sid;
                const prodListings = listings.filter(l => l.producerSid === realSid);
                const itemsToProcess = prodListings.length > 0 ? prodListings : [{
                    id: '',
                    producerSid: realSid,
                    commodity: (p.registeredCommodities?.[0]?.name || (p.producerCommodity && p.producerCommodity !== '-' ? p.producerCommodity : 'Sayur Bayam Hijau (KWT Pekarangan)')),
                    availableStockKg: Math.round((Number(p.capacityKg) || 35) / 3),
                    unabsorbedSurplusKg: 0,
                    surplusNotified: Boolean(p.surplusNotified),
                    surplusConfirmedByProducer: Boolean(p.surplusConfirmedByProducer),
                    pendingSurplusKg: Number(p.pendingSurplusKg) || 0
                }];

                itemsToProcess.forEach((lItem) => {
                    const commodityName = lItem.commodity || 'Sayur Bayam Hijau (KWT Pekarangan)';
                    const realStock = Number(lItem.availableStockKg) || 0;
                    const weeklyCap = realStock;

                    const predictedDemandWeekly = estimateWeeklyDemandForCommodity(commodityName, realSid);
                    const diff = realStock - predictedDemandWeekly;
                    const bal = D ? D.getBalanceStatus(diff) : {
                        code: diff > 5 ? 'SURPLUS' : (diff < 0 ? 'DEFISIT' : 'SEIMBANG')
                    };

                    const isNotified = Boolean(lItem.surplusNotified || p.surplusNotified);
                    const isConfirmed = Boolean(lItem.surplusConfirmedByProducer || p.surplusConfirmedByProducer);
                    const snapshotSurplusKg = Number(lItem.pendingSurplusKg || p.pendingSurplusKg) || Math.max(0, diff);

                    let statusType = bal.code;
                    let statusBadge = '';
                    let cardBorder = 'border-emerald-200 bg-white';
                    let recommendation = '';

                    if (statusType === 'SURPLUS') {
                        statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">🔴 LEBIH / SURPLUS (+${diff} Kg/mgg)</span>`;
                        cardBorder = 'border-amber-300 bg-amber-50/40';
                        recommendation = isAdmin
                            ? `Stok lapak (${realStock} Kg) melebihi kebutuhan mingguan warga (${predictedDemandWeekly} Kg/mgg). Kelebihan +${diff} Kg siap ditarik ke Koperasi / Dapur MBG.`
                            : `Stok kebun Anda (${realStock} Kg) melebihi perkiraan belanja tetangga minggu ini (${predictedDemandWeekly} Kg/mgg). Pertahankan mutu simpan dan tahan penambahan panen baru.`;
                    } else if (statusType === 'DEFISIT') {
                        statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300">🟡 KURANG / DEFISIT (${diff} Kg/mgg)</span>`;
                        cardBorder = 'border-rose-200 bg-rose-50/30';
                        recommendation = `Kebutuhan warga minggu ini (${predictedDemandWeekly} Kg/mgg) melebihi stok lapak (${realStock} Kg). Disarankan menambah pasokan panen.`;
                    } else {
                        statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">🟢 PAS / SEIMBANG (${diff >= 0 ? '+' + diff : diff} Kg/mgg)</span>`;
                        cardBorder = 'border-emerald-200 bg-emerald-50/20';
                        recommendation = `Stok lapak (${realStock} Kg) seimbang dengan kebutuhan belanja warga RT 13 (${predictedDemandWeekly} Kg/mgg, ambang toleransi ≤ 5 Kg).`;
                    }

                    forecastList.push({
                        producer: p,
                        listingId: lItem.id || '',
                        sid: realSid,
                        name: p.name,
                        address: p.address || 'RT 13 Yosomulyo',
                        commodity: commodityName,
                        cycle: p.harvestCycleWeekly || 'Panen Setiap Minggu',
                        realStock,
                        weeklyCap,
                        predictedDemandWeekly,
                        diff,
                        snapshotSurplusKg,
                        statusType,
                        statusBadge,
                        cardBorder,
                        recommendation,
                        surplusNotified: isNotified,
                        surplusConfirmedByProducer: isConfirmed
                    });
                });
            });

            const activeMember = activeSid ? members.find(m => m.sid === activeSid) : null;
            const myForecasts = activeSid ? forecastList.filter(f => f.sid === activeSid) : [];
            let myForecast = myForecasts[0] || null;

            const aggSimulator = document.getElementById('aiAdminAggregateSimulatorSection');
            if (aggSimulator) {
                aggSimulator.classList.toggle('hidden', !isAdmin);
            }

            // Satu sumber agregat yang sama persis untuk Kartu Atas dan Kartu Tengah Simulator Admin (Task 2.7 & 2.9)
            const totalCap = forecastList.reduce((s, f) => s + f.weeklyCap, 0);
            const totalDemand = forecastList.reduce((s, f) => s + f.predictedDemandWeekly, 0);
            const totalDiff = totalCap - totalDemand;
            const surplusCount = forecastList.filter(f => f.statusType === 'SURPLUS').length;

            if (isAdmin) {
                const harvestInput = document.getElementById('surplusHarvestKg');
                const demandInput = document.getElementById('surplusDemandKg');
                if (harvestInput) harvestInput.value = totalCap;
                if (demandInput) demandInput.value = totalDemand;

                const displayTotal = document.getElementById('surplusDisplayTotal');
                const displayLocal = document.getElementById('surplusDisplayLocal');
                const displayDiff = document.getElementById('surplusDisplayDiff');
                const displayLocalSub = document.getElementById('surplusDisplayLocalSub');
                const displayDiffSub = document.getElementById('surplusDisplayDiffSub');
                const kkCount = members.length;
                const totalJiwa = members.reduce((s, m) => s + (Number(m.familySize) || 4), 0);

                if (displayTotal) displayTotal.textContent = `${totalCap.toLocaleString('id-ID')} Kg/mgg`;
                if (displayLocal) displayLocal.textContent = `${totalDemand.toLocaleString('id-ID')} Kg/mgg`;
                if (displayLocalSub) displayLocalSub.textContent = `Kebutuhan ${kkCount} KK (${totalJiwa} Jiwa)`;
                if (displayDiff) {
                    displayDiff.textContent = `${totalDiff >= 0 ? '+' + totalDiff.toLocaleString('id-ID') : totalDiff.toLocaleString('id-ID')} Kg/mgg`;
                    displayDiff.className = totalDiff > 5
                        ? 'serif-heading text-2xl font-bold text-emerald-800 mono-num'
                        : (totalDiff < 0 ? 'serif-heading text-2xl font-bold text-rose-700 mono-num' : 'serif-heading text-2xl font-bold text-forest-700 mono-num');
                }
                if (displayDiffSub) {
                    displayDiffSub.textContent = totalDiff > 5 ? 'Surplus bersih siap salur' : (totalDiff < 0 ? 'Defisit pasokan lokal' : 'Pasokan seimbang');
                }

                const localPct = totalCap > 0 ? Math.min(100, Math.round((Math.min(totalCap, totalDemand) / totalCap) * 100)) : 0;
                const spilloverPct = Math.max(0, 100 - localPct);
                const barLocal = document.getElementById('surplusBarLocal');
                const barSpillover = document.getElementById('surplusBarSpillover');
                const barLocalText = document.getElementById('surplusBarLocalText');
                const barSpilloverText = document.getElementById('surplusBarSpilloverText');
                const ratioPill = document.getElementById('surplusRatioPill');
                const labelLocalDetail = document.getElementById('surplusLabelLocalDetail');
                const labelSpilloverDetail = document.getElementById('surplusLabelSpilloverDetail');

                if (barLocal) {
                    barLocal.style.width = `${localPct}%`;
                    if (barLocalText) barLocalText.textContent = localPct > 15 ? `Lokal: ${localPct}%` : `${localPct}%`;
                }
                if (barSpillover) {
                    barSpillover.style.width = `${spilloverPct}%`;
                    if (barSpilloverText) barSpilloverText.textContent = spilloverPct > 15 ? `Surplus: ${spilloverPct}%` : (spilloverPct > 0 ? `${spilloverPct}%` : '');
                }
                if (ratioPill) {
                    ratioPill.textContent = `${localPct}% Serapan Warga • ${spilloverPct}% Surplus`;
                }
                if (labelLocalDetail) {
                    labelLocalDetail.innerHTML = `<i class="fa-solid fa-arrow-down-short-wide text-emerald-600"></i> Kebutuhan Warga (${kkCount} KK): ${totalDemand.toLocaleString('id-ID')} Kg/mgg (${localPct}%)`;
                }
                if (labelSpilloverDetail) {
                    labelSpilloverDetail.innerHTML = `Kelebihan Pasokan: ${Math.max(0, totalDiff).toLocaleString('id-ID')} Kg/mgg (${spilloverPct}%) <i class="fa-solid fa-arrow-up-right-from-square text-amber-600"></i>`;
                }
            }

            if (highlightBox) {
                if (isAdmin) {
                    highlightBox.innerHTML = `
                        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                            <div class="space-y-1.5">
                                <div class="flex flex-wrap items-center gap-2">
                                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-forest-800 text-white">
                                        <i class="fa-solid fa-chart-pie mr-1"></i> Ramalan AI Agregat Seluruh Kebun RT 13 (Monev Pengurus)
                                    </span>
                                    <span class="font-mono text-xs font-bold text-forest-800">${forecastList.length} Komoditas Kebun Terpantau</span>
                                </div>
                                <h4 class="serif-heading text-lg sm:text-xl font-bold text-stone-900">
                                    Stok Lapak Saat Ini vs Kebutuhan Mingguan ${members.length} KK Warga
                                </h4>
                                <p class="text-xs text-stone-700 leading-relaxed max-w-2xl">
                                    <strong>Petunjuk Admin:</strong> Terdapat <strong>${surplusCount} komoditas mengalami Surplus (&gt; 5 Kg/mgg)</strong>. Klik tombol <strong>"Tarik Data Surplus &amp; Beritahu Produsen"</strong> untuk mengirim permintaan konfirmasi ke petani tanpa mengubah stok lapak sebelum petani menyetujui.
                                </p>
                            </div>

                            <div class="grid grid-cols-3 gap-2.5 shrink-0 text-center">
                                <div class="p-3 rounded-xl bg-white border border-stone-200 shadow-2xs">
                                    <span class="text-[10px] text-stone-500 font-semibold block">Stok Lapak Saat Ini</span>
                                    <strong class="font-mono text-base font-extrabold text-stone-900">${totalCap} Kg/mgg</strong>
                                </div>
                                <div class="p-3 rounded-xl bg-white border border-stone-200 shadow-2xs">
                                    <span class="text-[10px] text-stone-500 font-semibold block">Kebutuhan ${members.length} KK</span>
                                    <strong class="font-mono text-base font-extrabold text-emerald-800">${totalDemand} Kg/mgg</strong>
                                </div>
                                <div class="p-3 rounded-xl bg-amber-100 border-amber-300 text-amber-950 border shadow-2xs">
                                    <span class="text-[10px] font-bold block">Neraca Surplus</span>
                                    <strong class="font-mono text-base font-extrabold">${totalDiff >= 0 ? '+' + totalDiff : totalDiff} Kg/mgg</strong>
                                </div>
                            </div>
                        </div>
                    `;
                } else if (myForecasts.length > 0) {
                    const allMyCommodities = myForecasts.map(f => f.commodity).join(', ');
                    const myTotalCap = myForecasts.reduce((s, f) => s + f.weeklyCap, 0);
                    const myTotalDemand = myForecasts.reduce((s, f) => s + f.predictedDemandWeekly, 0);
                    const myTotalDiff = myTotalCap - myTotalDemand;
                    const myBal = D ? D.getBalanceStatus(myTotalDiff) : { isSurplus: myTotalDiff > 5, isDeficit: myTotalDiff < 0 };
                    const isSurplus = myBal.isSurplus;
                    const isDefisit = myBal.isDeficit;
                    const hasPendingSurplusNotif = myForecasts.some(f => f.surplusNotified && !f.surplusConfirmedByProducer);
                    const pendingSnapKg = myForecast.snapshotSurplusKg || Math.max(0, myTotalDiff);

                    highlightBox.innerHTML = `
                        <div class="space-y-4">
                            ${hasPendingSurplusNotif ? `
                                <div class="p-4 rounded-xl bg-amber-500 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
                                    <div class="flex items-start gap-2.5">
                                        <i class="fa-solid fa-bell text-lg mt-0.5 animate-bounce shrink-0"></i>
                                        <div class="text-xs leading-snug">
                                            <strong class="block text-sm">Pemberitahuan Pengurus RT 13: Konfirmasi Kelebihan Panen (+${pendingSnapKg} Kg)</strong>
                                            <span>${activeMember?.surplusNotifiedMsg || `Pengurus RT 13 meminta konfirmasi kesiapan surplus +${pendingSnapKg} Kg (${allMyCommodities}) dari kebun Anda.`}</span>
                                        </div>
                                    </div>
                                    <button type="button" onclick="acknowledgeProducerSurplusAlert()"
                                        class="px-4 py-2.5 rounded-xl bg-white text-amber-950 font-bold text-xs shrink-0 hover:bg-amber-50 transition cursor-pointer shadow-xs">
                                        <i class="fa-solid fa-check-double mr-1"></i> Konfirmasi Siap Salurkan (+${pendingSnapKg} Kg)
                                    </button>
                                </div>
                            ` : ''}
                            <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                                <div class="space-y-1.5">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-forest-800 text-white">
                                            <i class="fa-solid fa-user-check mr-1"></i> Perkiraan Kebutuhan Warga untuk Kebun Anda
                                        </span>
                                        <span class="font-mono text-xs font-bold text-forest-800">${myForecast.name}</span>
                                    </div>
                                    <h4 class="serif-heading text-lg sm:text-xl font-bold text-stone-900">
                                        Komoditas Kebun: <span class="text-forest-800 underline decoration-emerald-400">${allMyCommodities}</span>
                                    </h4>
                                    <p class="text-xs text-stone-700 leading-relaxed max-w-2xl">
                                        <strong>Saran untuk Kebun Anda:</strong> ${myForecast.recommendation}
                                    </p>
                                </div>

                                <div class="grid grid-cols-3 gap-2.5 shrink-0 text-center">
                                    <div class="p-3 rounded-xl bg-white border border-stone-200 shadow-2xs">
                                        <span class="text-[10px] text-stone-500 font-semibold block">Stok Lapak Anda</span>
                                        <strong class="font-mono text-base font-extrabold text-stone-900">${myTotalCap} Kg</strong>
                                    </div>
                                    <div class="p-3 rounded-xl bg-white border border-stone-200 shadow-2xs">
                                        <span class="text-[10px] text-stone-500 font-semibold block">Kebutuhan Warga</span>
                                        <strong class="font-mono text-base font-extrabold text-emerald-800">${myTotalDemand} Kg/mgg</strong>
                                    </div>
                                    <div class="p-3 rounded-xl ${isSurplus ? 'bg-amber-100 border-amber-300 text-amber-950' : isDefisit ? 'bg-rose-100 border-rose-300 text-rose-950' : 'bg-emerald-100 border-emerald-300 text-emerald-950'} border shadow-2xs">
                                        <span class="text-[10px] font-bold block">${isSurplus ? 'Kelebihan / Surplus' : isDefisit ? 'Kurang Stok' : 'Pas / Seimbang'}</span>
                                        <strong class="font-mono text-base font-extrabold">${myTotalDiff >= 0 ? '+' + myTotalDiff : myTotalDiff} Kg/mgg</strong>
                                    </div>
                                </div>
                            </div>
                        </div>
                    `;
                } else {
                    highlightBox.innerHTML = `
                        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div class="space-y-1">
                                <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-stone-200 text-stone-700 inline-flex items-center gap-1">
                                    <i class="fa-solid fa-lock"></i> Ramalan AI Khusus Produsen
                                </span>
                                <h4 class="serif-heading text-base sm:text-lg font-bold text-stone-900">
                                    Masuk sebagai Produsen untuk Melihat Ramalan Kebun Anda
                                </h4>
                                <p class="text-xs text-stone-500 max-w-xl leading-relaxed">
                                    Sistem AI memprediksi kapasitas panen mingguan vs serapan konsumsi tetangga RT 13 khusus untuk komoditas yang dijual produsen.
                                </p>
                            </div>
                            <button type="button" onclick="switchTab('tab-sid')" class="px-4 py-2.5 rounded-xl bg-forest-800 text-white font-bold text-xs hover:bg-forest-900 transition shrink-0 cursor-pointer shadow-2xs">
                                Buka Menu Profile (Ganti Mode)
                            </button>
                        </div>
                    `;
                }
            }

            if (cardsGrid) {
                const btnAll = document.getElementById('btnAiFilterAllProd');
                const btnMine = document.getElementById('btnAiFilterMyProd');
                if (btnAll) {
                    if (isAdmin) {
                        btnAll.classList.remove('hidden');
                        btnAll.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer bg-forest-800 text-white';
                        if (btnMine) btnMine.classList.add('hidden');
                    } else {
                        btnAll.classList.add('hidden');
                        if (btnMine) {
                            btnMine.classList.remove('hidden');
                            btnMine.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer bg-forest-800 text-white';
                        }
                    }
                }

                let scopedList = [];
                if (isAdmin) {
                    scopedList = forecastList;
                } else if (activeSid) {
                    scopedList = myForecasts;
                }

                if (scopedList.length === 0) {
                    cardsGrid.innerHTML = `
                        <div class="col-span-full p-6 text-center bg-white rounded-2xl border border-stone-200 text-xs text-stone-500 space-y-1">
                            <i class="fa-solid fa-seedling text-emerald-700 text-base"></i>
                            <p class="font-semibold text-stone-700">Belum ada komoditas yang didaftarkan pada akun kebun Anda. Silakan tambahkan komoditas di menu Profile.</p>
                        </div>
                    `;
                } else {
                    cardsGrid.innerHTML = scopedList.map(item => {
                        let actionFooterHtml = '';

                        if (isAdmin && item.statusType === 'SURPLUS') {
                            const snapKg = item.snapshotSurplusKg || item.diff;
                            if (item.surplusConfirmedByProducer) {
                                actionFooterHtml = `
                                    <div class="pt-2.5 mt-2 border-t border-emerald-200 space-y-1.5">
                                        <span class="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-900 border border-emerald-300 text-[11px] font-bold flex items-center gap-1.5">
                                            <i class="fa-solid fa-circle-check text-emerald-700"></i>
                                            Terkonfirmasi Produsen (+${snapKg} Kg) • Masuk Pusat Surplus
                                        </span>
                                        <button type="button" onclick="switchTab('tab-dampak')"
                                            class="w-full py-2 px-3 rounded-xl bg-forest-800 hover:bg-forest-900 text-white font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs">
                                            <i class="fa-solid fa-truck-fast"></i>
                                            <span>Lihat di Pusat Surplus</span>
                                        </button>
                                    </div>
                                `;
                            } else if (item.surplusNotified) {
                                actionFooterHtml = `
                                    <div class="pt-2.5 mt-2 border-t border-amber-200 space-y-1.5">
                                        <span class="px-2.5 py-1.5 rounded-lg bg-amber-100 text-amber-950 border border-amber-300 text-[11px] font-bold flex items-center gap-1.5">
                                            <i class="fa-solid fa-clock text-amber-700"></i>
                                            Permintaan +${snapKg} Kg Terkirim • Menunggu Konfirmasi Produsen
                                        </span>
                                        <p class="text-[10px] text-stone-600 leading-tight">
                                            Stok lapak tetap (${item.realStock} Kg) sampai <strong>${item.name}</strong> mengonfirmasi di akunnya.
                                        </p>
                                    </div>
                                `;
                            } else {
                                actionFooterHtml = `
                                    <div class="pt-2.5 mt-2 border-t border-amber-200">
                                        <button type="button" onclick="adminPullAndNotifySurplus('${item.sid}', '${item.listingId}', ${item.diff})"
                                            class="w-full py-2.5 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer">
                                            <i class="fa-solid fa-bell"></i>
                                            <span>Tarik Data Surplus (+${item.diff} Kg)</span>
                                        </button>
                                    </div>
                                `;
                            }
                        } else if (!isAdmin && item.sid === activeSid && item.surplusNotified && !item.surplusConfirmedByProducer) {
                            const snapKg = item.snapshotSurplusKg || Math.max(item.diff, 1);
                            actionFooterHtml = `
                                <div class="pt-2.5 mt-2 border-t border-amber-300 space-y-1.5">
                                    <div class="p-2.5 rounded-xl bg-amber-100 border border-amber-300 text-[11px] text-amber-950 font-semibold">
                                        <i class="fa-solid fa-bell text-amber-700 mr-1"></i>
                                        Pengurus RT meminta konfirmasi kesiapan surplus <strong>+${snapKg} Kg ${item.commodity}</strong>.
                                    </div>
                                    <button type="button" onclick="acknowledgeProducerSurplusAlert('${item.listingId}')"
                                        class="w-full py-2.5 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer">
                                        <i class="fa-solid fa-check-double"></i>
                                        <span>Konfirmasi Siap Salurkan (+${snapKg} Kg)</span>
                                    </button>
                                </div>
                            `;
                        }

                        return `
                            <div class="p-4 rounded-xl border ${item.cardBorder} space-y-2.5 shadow-2xs flex flex-col justify-between">
                                <div class="space-y-1.5">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-stone-100 text-stone-700 border border-stone-200">
                                            ${(activeSid && item.sid === activeSid) ? '⭐ KOMODITAS ANDA' : item.sid}
                                        </span>
                                        ${item.statusBadge}
                                    </div>
                                    <div>
                                        <h5 class="font-bold text-sm text-stone-900">${item.commodity}</h5>
                                        <p class="text-xs font-semibold text-forest-800">
                                            <i class="fa-solid fa-user-tag mr-1 text-emerald-600"></i>Produsen: ${(activeSid && item.sid === activeSid) || isAdmin ? item.name : (item.producer.publicName || item.name.split(' ')[0] + ' (KWT RT 13)')}
                                        </p>
                                    </div>
                                    <div class="grid grid-cols-2 gap-2 pt-1 text-[11px] font-mono">
                                        <div class="p-2 rounded-lg bg-white/90 border border-stone-200/80">
                                            <span class="text-[10px] text-stone-500 block">Stok Lapak Saat Ini:</span>
                                            <strong class="text-stone-900">${item.realStock ?? item.weeklyCap} Kg</strong>
                                        </div>
                                        <div class="p-2 rounded-lg bg-white/90 border border-stone-200/80">
                                            <span class="text-[10px] text-stone-500 block">Kebutuhan Warga:</span>
                                            <strong class="text-emerald-800">${item.predictedDemandWeekly} Kg/mgg</strong>
                                        </div>
                                    </div>
                                </div>
                                <div>
                                    <p class="text-[11px] text-stone-700 leading-snug pt-2 border-t border-stone-200/60">
                                        <strong>Saran AI:</strong> ${item.recommendation}
                                    </p>
                                    ${actionFooterHtml}
                                </div>
                            </div>
                        `;
                    }).join('');
                }
            }

            const surplusProducers = forecastList.filter(f => f.statusType === 'SURPLUS');
            const deficitProducers = forecastList.filter(f => f.statusType === 'DEFISIT');
            const resultBox = document.getElementById('surplusResultBox');
            if (resultBox) {
                if (isAdmin && surplusProducers.length > 0) {
                    const detailNames = surplusProducers.map(s => `<strong>${s.commodity} (+${s.diff} Kg milik ${s.name})</strong>`).join(', ');
                    const deficitNames = deficitProducers.length > 0
                        ? ` Sedangkan komoditas yang masih kurang stok adalah: ${deficitProducers.map(d => `<strong>${d.commodity} (${d.diff} Kg - ${d.name})</strong>`).join(', ')}.`
                        : '';
                    resultBox.innerHTML = `
                        <div class="w-9 h-9 rounded-xl bg-amber-600 text-white flex items-center justify-center shrink-0 text-base shadow-xs">
                            <i class="fa-solid fa-user-shield"></i>
                        </div>
                        <div class="space-y-1">
                            <div class="flex items-center gap-2">
                                <span class="text-[10px] font-bold uppercase tracking-wider text-amber-900 bg-amber-200/80 px-2 py-0.5 rounded inline-block font-mono">
                                    Konsol Pengurus RT: Resume Panen &amp; Penyaluran MBG
                                </span>
                                <span class="text-[10px] font-bold text-amber-800 bg-white px-2 py-0.5 rounded border border-amber-300">Khusus Admin</span>
                            </div>
                            <p class="text-xs sm:text-sm text-stone-900 leading-relaxed">
                                Terdeteksi <strong>${surplusProducers.length} Produk Produsen Mengalami Surplus</strong> minggu ini yaitu: ${detailNames}.${deficitNames}
                            </p>
                            <p class="text-[11px] text-stone-600">
                                Klik tombol <strong>"Tarik Data Surplus &amp; Beritahu Produsen"</strong> pada kartu di atas. Setelah dikonfirmasi oleh petani, komoditas otomatis masuk ke Pusat Penarikan Resume Surplus di Dashboard Monev &amp; Surplus.
                            </p>
                        </div>
                    `;
                    resultBox.classList.remove('hidden');
                } else if (activeSid && myForecast && myForecast.statusType === 'SURPLUS') {
                    resultBox.innerHTML = `
                        <div class="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 text-base shadow-xs">
                            <i class="fa-solid fa-circle-info"></i>
                        </div>
                        <div class="space-y-1">
                            <span class="text-[10px] font-bold uppercase tracking-wider text-amber-900 bg-amber-200/80 px-2 py-0.5 rounded inline-block font-mono">
                                Status Kebun Anda
                            </span>
                            <p class="text-xs sm:text-sm text-stone-900 leading-relaxed">
                                Panen Anda (<strong>${myForecast.commodity}</strong>) berpotensi mengalami <strong>Surplus +${myForecast.diff} Kg</strong> minggu ini. Kelebihan panen akan dibantu penyalurannya secara kolektif oleh Admin RT ke mitra kelurahan.
                            </p>
                        </div>
                    `;
                    resultBox.classList.remove('hidden');
                } else {
                    resultBox.classList.add('hidden');
                }
            }

            if (!tbody) return;
            tbody.innerHTML = forecastList.map(item => {
                const isMe = Boolean(activeSid && item.sid === activeSid);
                const displayName = (isMe || isAdmin)
                    ? item.name
                    : (item.producer.publicName || (item.name.split(' ')[0] + ' (KWT)'));

                return `
                    <tr class="hover:bg-stone-50 transition ${isMe ? 'bg-emerald-50/50 font-medium' : ''}">
                        <td class="py-3 px-3.5 text-stone-900">
                            <strong>${displayName}</strong>
                            ${isMe ? '<span class="ml-1.5 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[9px] font-bold border border-emerald-300">Kebun Anda</span>' : ''}
                            <span class="block text-[10px] font-mono text-stone-500">${item.sid}</span>
                        </td>
                        <td class="py-3 px-3.5">
                            <strong class="text-forest-900 block">${item.commodity}</strong>
                            <span class="text-[10px] text-stone-500"><i class="fa-regular fa-calendar-check mr-1"></i>${item.cycle}</span>
                        </td>
                        <td class="py-3 px-3.5 text-right font-mono font-bold text-stone-800">${item.weeklyCap} Kg/mgg</td>
                        <td class="py-3 px-3.5 text-right font-mono font-bold text-emerald-800">${item.predictedDemandWeekly} Kg/mgg</td>
                        <td class="py-3 px-3.5 text-right">${item.statusBadge}</td>
                        <td class="py-3 px-3.5 text-[11px] text-stone-700">${item.recommendation}</td>
                    </tr>
                `;
            }).join('');
        }

        function getActiveSurplusItems() {
            const listings = window.appState.listings || [];
            const members = window.appState.members || [];
            const surplusItems = [];

            listings.forEach(l => {
                if (!l || l.isDemoListing || l.isModerated) return;
                const totalHarvest = Number(l.initialHarvestKg) || 0;
                const absorbed = Number(l.localAbsorbedKg) || 0;
                const avail = Math.max(0, Number(l.availableStockKg) || 0);
                const unabsorbed = Math.max(0, Number(l.unabsorbedSurplusKg) || 0);
                const pendingSnap = Math.max(0, Number(l.pendingSurplusKg) || 0);
                const daysRemaining = Number(l.freshnessDaysRemaining != null ? l.freshnessDaysRemaining : 3);
                const isExpired = daysRemaining <= 0 || Boolean(l.isExpiredSurplus);

                // Gunakan snapshot surplus saat klik Tarik Data Surplus jika ada (Task 2.5), atau unabsorbedSurplusKg, atau availableStockKg
                let surplusKg = unabsorbed > 0
                    ? unabsorbed
                    : (pendingSnap > 0 ? Math.min(avail, pendingSnap) : avail);
                if (isExpired && avail > 0 && unabsorbed <= 0) {
                    surplusKg = avail;
                }

                const prod = members.find(m => m.sid === l.producerSid);
                const isConfirmed = isExpired || Boolean(l.surplusConfirmedByProducer);

                if (surplusKg > 0 && isConfirmed) {
                    surplusItems.push({
                        listingId: l.id,
                        producerSid: prod ? prod.sid : l.producerSid,
                        producerName: prod ? prod.name : l.producerName,
                        commodity: l.commodity + (isExpired ? ' (Surplus Lewat Masa Segar)' : ''),
                        category: l.category,
                        unit: l.unit || 'Kg',
                        cycle: prod ? (prod.harvestCycleWeekly || 'Panen Mingguan') : 'Panen Mingguan',
                        initialHarvestKg: totalHarvest,
                        absorbedKg: absorbed,
                        surplusKg: surplusKg,
                        fairPrice: Number(l.fairPrice) || 10000,
                        confirmed: true,
                        isExpired: isExpired
                    });
                }
            });
            return surplusItems;
        }
        window.getActiveSurplusItems = getActiveSurplusItems;

        window.renderB2bSurplusHistoryTable = function renderB2bSurplusHistoryTable() {
            const historyBody = document.getElementById('adminB2bSurplusHistoryBody');
            const historyBadge = document.getElementById('b2bHistoryCountBadge');
            if (!historyBody) return;

            // Gabungkan arsip b2bSurplusHistory + transaksi EKSPANSI_PASAR_LUAR yang belum masuk arsip
            const D = window.SiPanganDomain;
            const archive = Array.isArray(window.appState?.b2bSurplusHistory) ? [...window.appState.b2bSurplusHistory] : [];
            const archivedIds = new Set(archive.map(a => a.txId || a.id));
            (window.appState?.transactions || []).forEach(tx => {
                if (tx && (tx.type === 'EKSPANSI_PASAR_LUAR' || tx.status === 'TERVERIFIKASI_MBG_KOPERASI') && !archivedIds.has(tx.id)) {
                    const amt = D ? D.calcTransactionAmounts(tx) : { omzetBersihProdusen: tx.subtotal || 0 };
                    archive.push({
                        id: tx.id,
                        txId: tx.id,
                        timestamp: tx.timestamp || 'Tercatat',
                        commodity: tx.commodity,
                        producerSid: tx.producerSid,
                        producerName: tx.producerName,
                        quantityKg: Number(tx.quantityKg) || 0,
                        totalRp: amt.omzetBersihProdusen,
                        recipientName: tx.consumerName || 'Mitra Koperasi / MBG'
                    });
                }
            });

            if (historyBadge) {
                historyBadge.textContent = `${archive.length} Penyaluran Tercatat`;
            }

            if (archive.length === 0) {
                historyBody.innerHTML = `
                    <tr>
                        <td colspan="6" class="py-4 px-3 text-center text-stone-400 text-xs">Belum ada riwayat penyaluran surplus ke mitra B2B / Dapur MBG.</td>
                    </tr>
                `;
                return;
            }

            historyBody.innerHTML = archive.map(item => `
                <tr class="hover:bg-stone-50 transition">
                    <td class="py-2.5 px-3 font-mono text-[11px] text-stone-600 whitespace-nowrap">${item.timestamp}</td>
                    <td class="py-2.5 px-3 font-bold text-forest-900">${item.commodity}</td>
                    <td class="py-2.5 px-3 text-stone-800">
                        <span class="font-semibold">${item.producerName}</span>
                        <span class="block text-[10px] font-mono text-stone-500">${item.producerSid}</span>
                    </td>
                    <td class="py-2.5 px-3 text-right font-mono font-bold text-amber-800">${item.quantityKg} Kg</td>
                    <td class="py-2.5 px-3 text-right font-mono font-bold text-emerald-800">${formatRupiah(item.totalRp)}</td>
                    <td class="py-2.5 px-3 text-[11px] text-stone-700">${item.recipientName}</td>
                </tr>
            `).join('');
        };

        window.renderAdminSurplusCenter = function renderAdminSurplusCenter() {
            const tbody = document.getElementById('adminWeeklySurplusTableBody');
            const countPill = document.getElementById('adminSurplusCountPill');
            const totalPkgKgEl = document.getElementById('adminTotalSurplusPackageKg');
            const totalPkgValEl = document.getElementById('adminTotalSurplusPackageValue');
            const previewTextEl = document.getElementById('adminSurplusResumePreviewText');
            const navBadge = document.getElementById('adminSurplusNavBadge');

            const surplusItems = getActiveSurplusItems();
            const totalSurplusKg = surplusItems.reduce((s, x) => s + x.surplusKg, 0);
            const totalSurplusVal = surplusItems.reduce((s, x) => s + (x.surplusKg * x.fairPrice), 0);

            if (navBadge) {
                if (totalSurplusKg > 0) {
                    navBadge.classList.remove('hidden');
                    navBadge.textContent = `Surplus +${totalSurplusKg}Kg`;
                } else {
                    navBadge.classList.add('hidden');
                }
            }

            if (!tbody) return;

            if (countPill) countPill.textContent = `${surplusItems.length} Komoditas Terkonfirmasi Siap Salurkan`;
            if (totalPkgKgEl) totalPkgKgEl.textContent = `${totalSurplusKg.toLocaleString('id-ID')} Kg`;
            if (totalPkgValEl) totalPkgValEl.textContent = `Estimasi Nilai: ${formatRupiah(totalSurplusVal)}`;
            if (typeof window.renderB2bSurplusHistoryTable === 'function') window.renderB2bSurplusHistoryTable();

            if (surplusItems.length === 0) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="7" class="py-6 px-4 text-center text-stone-700 bg-amber-50/40 space-y-2">
                            <div class="font-bold text-emerald-900">
                                <i class="fa-solid fa-circle-info text-amber-600 mr-1"></i>
                                Belum ada komoditas surplus baru yang dikonfirmasi oleh produsen (atau seluruh surplus sudah disalurkan).
                            </div>
                            <p class="text-xs text-stone-600">
                                Silakan buka tab <strong>Analisis AI &amp; Pasar</strong> pada bagian <em>"Deteksi Otomatis per Produk &amp; per Produsen"</em>, lalu klik tombol <strong>"Tarik Data Surplus &amp; Beritahu Produsen"</strong> pada komoditas yang mengalami surplus.
                            </p>
                            <button type="button" onclick="switchTab('tab-matching')"
                                class="mt-1 px-4 py-2 rounded-xl bg-forest-800 hover:bg-forest-900 text-white font-bold text-xs transition inline-flex items-center gap-1.5 cursor-pointer">
                                <i class="fa-solid fa-microchip"></i>
                                <span>Buka Deteksi Surplus di Tab Analisis AI &amp; Pasar &rarr;</span>
                            </button>
                        </td>
                    </tr>
                `;
                if (previewTextEl) {
                    previewTextEl.innerHTML = `
                        <div class="text-stone-500 italic text-xs py-2 text-center">
                            <i class="fa-solid fa-circle-info text-amber-600 mr-1"></i>
                            Belum ada komoditas surplus aktif di Pusat Penarikan Resume Surplus. Tarik data surplus dari tab Analisis AI &amp; Pasar agar produsen mengonfirmasi ketersediaan paket.
                        </div>
                    `;
                }
                return;
            }

            if (previewTextEl) {
                const targetInstSelect = document.getElementById('surplusTargetInstitution');
                const targetInst = targetInstSelect ? targetInstSelect.value : 'MBG_METRO';
                const targetName = targetInst === 'KOPERASI_YOSOMULYO'
                    ? 'Koperasi Produsen Kelurahan Yosomulyo'
                    : 'Dapur Makan Bergizi Gratis (MBG) Kota Metro';

                previewTextEl.innerHTML = `
                    <div class="space-y-3 font-sans">
                        <!-- Header Resume Paket -->
                        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-emerald-100">
                            <div>
                                <div class="text-xs font-bold text-forest-900 flex items-center gap-1.5">
                                    <i class="fa-solid fa-box-open text-emerald-600"></i>
                                    <span>Paket Resume Terpadu Siap Salurkan (1 Pengiriman Kolektif)</span>
                                </div>
                                <span class="text-[11px] text-stone-500">
                                    Mitra Penerima Terpilih: <strong class="text-emerald-800">${targetName}</strong>
                                </span>
                            </div>
                            <div class="text-left sm:text-right shrink-0">
                                <span class="text-xs font-mono font-extrabold text-forest-900 block">${totalSurplusKg.toLocaleString('id-ID')} Kg • ${formatRupiah(totalSurplusVal)}</span>
                                <span class="text-[10px] text-emerald-700 font-semibold">${surplusItems.length} Komoditas Terkonfirmasi</span>
                            </div>
                        </div>

                        <!-- Rincian Isi Paket Komoditas Sesuai Tabel Pusat Penarikan -->
                        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                            ${surplusItems.map((item, idx) => `
                                <div class="p-3 rounded-xl bg-emerald-50/60 border border-emerald-200 flex flex-col justify-between gap-2 shadow-2xs">
                                    <div class="flex items-start justify-between gap-2">
                                        <div class="min-w-0">
                                            <strong class="text-stone-900 block truncate text-xs">${idx + 1}. ${item.commodity}</strong>
                                            <span class="text-[10px] text-stone-600 block">${item.producerName} (${item.producerSid})</span>
                                            <span class="text-[10px] text-stone-400 block"><i class="fa-solid fa-rotate mr-1"></i>${item.cycle}</span>
                                        </div>
                                        <span class="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 font-mono font-extrabold text-xs shrink-0 border border-amber-300">
                                            +${item.surplusKg} ${item.unit}
                                        </span>
                                    </div>
                                    <div class="flex items-center justify-between pt-1.5 border-t border-emerald-200/60 text-[11px]">
                                        <span class="text-stone-700 font-mono font-bold">${formatRupiah(item.surplusKg * item.fairPrice)} <span class="text-[10px] font-normal text-stone-500">(@ ${formatRupiah(item.fairPrice)})</span></span>
                                        <span class="text-[10px] font-bold text-emerald-800 flex items-center gap-1 bg-white px-2 py-0.5 rounded border border-emerald-300">
                                            <i class="fa-solid fa-circle-check text-emerald-600"></i> Siap Salur
                                        </span>
                                    </div>
                                </div>
                            `).join('')}
                        </div>

                        <!-- Teks Dokumen Resmi Pengiriman -->
                        <div class="p-2.5 rounded-lg bg-stone-50 border border-stone-200 text-[11px] font-mono text-stone-700 leading-relaxed">
                            <span class="text-stone-500 block mb-0.5 font-bold uppercase text-[10px]">Teks Ringkasan Dokumen Penyaluran (Siap Kirim WA / Eksekusi):</span>
                            &ldquo;1 Paket Resume Surplus Pangan RT 13 Yosomulyo senilai <strong>${formatRupiah(totalSurplusVal)}</strong> (${totalSurplusKg} Kg) berisi: ${surplusItems.map(s => `${s.commodity} +${s.surplusKg} ${s.unit} (${s.producerName})`).join('; ')}. Siap dijemput/disalurkan ke ${targetName}.&rdquo;
                        </div>
                    </div>
                `;
            }

            tbody.innerHTML = surplusItems.map(item => `
                <tr class="hover:bg-amber-50/30 transition">
                    <td class="py-3 px-4 font-bold text-stone-900">
                        ${item.producerName}
                        <span class="block text-[10px] font-mono font-normal text-stone-500">${item.producerSid}</span>
                    </td>
                    <td class="py-3 px-4">
                        <strong class="text-forest-900 block">${item.commodity}</strong>
                        <span class="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-600">${item.category}</span>
                    </td>
                    <td class="py-3 px-4 text-[11px] text-stone-700">
                        <i class="fa-solid fa-rotate text-emerald-600 mr-1"></i>${item.cycle}
                    </td>
                    <td class="py-3 px-4 text-right font-mono text-xs text-stone-700">
                        Panen: <strong>${item.initialHarvestKg} Kg</strong><br>
                        <span class="text-[10px] text-emerald-700">Terserap Warga: ${item.absorbedKg} Kg</span>
                    </td>
                    <td class="py-3 px-4 text-right font-mono font-extrabold text-amber-800 text-sm">
                        +${item.surplusKg} ${item.unit}
                        <span class="block text-[10px] font-normal text-stone-500">${formatRupiah(item.surplusKg * item.fairPrice)}</span>
                    </td>
                    <td class="py-3 px-4 text-center">
                        <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            <i class="fa-solid fa-circle-check"></i> Terkonfirmasi Produsen
                        </span>
                    </td>
                    <td class="py-3 px-4 text-right">
                        <div class="flex items-center justify-end gap-1.5">
                            <button type="button" onclick="dispatchSingleSurplusToDistribution('${item.listingId}')"
                                class="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition inline-flex items-center gap-1.5 cursor-pointer shadow-2xs"
                                title="Tarik hasil surplus komoditas ini dan salurkan ke Koperasi / Dapur MBG">
                                <i class="fa-solid fa-truck-fast"></i>
                                <span>Tarik &amp; Salurkan</span>
                            </button>
                        </div>
                    </td>
                </tr>
            `).join('');
        }

        window.dispatchSingleSurplusToDistribution = function(listingId) {
            const D = window.SiPanganDomain;
            if (D && !D.can(window.appState, 'DISPATCH_SURPLUS', null, window.appState)) {
                showToast('Akses Ditolak', 'Hanya Pengurus RT (Admin) yang berhak menyalurkan paket surplus ke mitra B2B/MBG.', 'error');
                return;
            }

            const activeQueue = getActiveSurplusItems();
            const queueItem = activeQueue.find(x => x.listingId === listingId);
            const listing = (window.appState.listings || []).find(l => l.id === listingId);
            if (!listing || !queueItem) {
                showToast('Sudah Disalurkan / Belum Siap', 'Item surplus ini sudah disalurkan atau belum dikonfirmasi produsen.', 'warning');
                return;
            }

            const targetInstSelect = document.getElementById('surplusTargetInstitution');
            const targetInst = targetInstSelect ? targetInstSelect.value : 'MBG_METRO';
            const targetName = targetInst === 'MBG_METRO'
                ? 'Satuan Pelayanan Pemenuhan Gizi (Dapur MBG) Kota Metro'
                : 'Koperasi Produsen Kelurahan Yosomulyo';

            const surplusKg = queueItem.surplusKg;
            const fairPrice = Number(listing.fairPrice) || 6000;
            const subtotal = surplusKg * fairPrice;

            if (surplusKg <= 0) {
                showToast('Stok Kosong', 'Stok surplus komoditas ini sudah tidak ada.', 'warning');
                return;
            }

            // Kurangi stok panen tepat satu kali (Task 2.4: 591 -> 574 Kg, tidak pernah bertambah!)
            const fromUnabsorbed = (Number(listing.unabsorbedSurplusKg) || 0) >= surplusKg;
            const deductRes = D
                ? D.kurangiStok(listing, surplusKg, { fromUnabsorbedSurplus: fromUnabsorbed, trackB2bDispatched: true })
                : null;
            if (deductRes && !deductRes.ok) {
                showToast('Stok Tidak Mencukupi', 'Jumlah surplus melebihi sisa stok tersedia.', 'error');
                return;
            }
            if (!D) {
                if (fromUnabsorbed) listing.unabsorbedSurplusKg = Math.max(0, (listing.unabsorbedSurplusKg || 0) - surplusKg);
                else listing.availableStockKg = Math.max(0, (listing.availableStockKg || 0) - surplusKg);
                listing.b2bDispatchedKg = (listing.b2bDispatchedKg || 0) + surplusKg;
            }

            listing.pendingSurplusKg = 0;
            listing.surplusNotified = false;
            listing.surplusConfirmedByProducer = false;
            listing.isExpiredSurplus = false;

            const prod = (window.appState.members || []).find(m => m.sid === listing.producerSid);
            if (prod) {
                prod.walletEarned = (prod.walletEarned || 0) + subtotal;
                prod.pendingSurplusKg = 0;
                prod.surplusNotified = false;
                prod.surplusConfirmedByProducer = false;
            }

            const openPeriod = D ? D.getCurrentOpenPeriod(window.appState) : '2026-10';
            const tsLabel = D ? D.getJakartaTimestampLabel() : new Date().toLocaleString('id-ID');
            const txId = D ? D.generateUniqueTxId(window.appState.transactions, 'TX-RT13-MBG-') : `TX-RT13-MBG${Date.now().toString().slice(-4)}`;

            window.appState.transactions.unshift({
                id: txId,
                timestamp: tsLabel,
                period: openPeriod,
                channel: 'koperasi_mbg',
                type: 'EKSPANSI_PASAR_LUAR',
                orderStatus: 'SELESAI_LUNAS',
                producerSid: prod ? prod.sid : listing.producerSid,
                producerName: prod ? prod.name : listing.producerName,
                consumerSid: targetInst,
                consumerName: targetName,
                commodity: `${listing.commodity} (Surplus Panen)`,
                quantityKg: surplusKg,
                unitPrice: fairPrice,
                subtotal: subtotal,
                producerNet: subtotal,
                deliveryMethod: 'Penyaluran Kolektif via Admin RT',
                deliveryFee: 0,
                totalPaid: subtotal,
                status: 'TERVERIFIKASI_MBG_KOPERASI'
            });

            // Simpan ke arsip Riwayat Penyaluran B2B / MBG dengan SID asli produsen (Task 3.4)
            if (!Array.isArray(window.appState.b2bSurplusHistory)) window.appState.b2bSurplusHistory = [];
            window.appState.b2bSurplusHistory.unshift({
                id: `B2B-${Date.now()}`,
                txId,
                timestamp: tsLabel,
                period: openPeriod,
                listingId: listing.id,
                commodity: listing.commodity,
                producerSid: prod ? prod.sid : listing.producerSid,
                producerName: prod ? prod.name : listing.producerName,
                quantityKg: surplusKg,
                unitPrice: fairPrice,
                totalRp: subtotal,
                recipientName: targetName
            });

            if (typeof musyawarahTransparencyState !== 'undefined' && Array.isArray(musyawarahTransparencyState.activities)) {
                musyawarahTransparencyState.activities.unshift({
                    id: `act-mbg-${Date.now()}`,
                    time: 'Baru saja',
                    category: 'Penyaluran Surplus MBG/Koperasi',
                    description: `Pengurus RT 13 menyalurkan ${surplusKg} Kg ${listing.commodity} senilai ${formatRupiah(subtotal)} dari ${prod ? prod.name : listing.producerName} ke ${targetName}.`,
                    isNew: true
                });
            }

            if (typeof window.saveStateToLocal === 'function') window.saveStateToLocal();
            renderAll();
            if (typeof syncAllDataToSupabaseNow === 'function') syncAllDataToSupabaseNow(false);

            showToast(
                'Surplus Berhasil Disalurkan!',
                `${surplusKg} Kg ${listing.commodity} disalurkan ke ${targetName} dan dipindahkan ke Riwayat Penyaluran B2B / MBG.`,
                'success'
            );
        };

        window.notifyProducerSurplus = function(listingId) {
            const listing = (window.appState.listings || []).find(l => l.id === listingId);
            if (!listing) return;

            const prod = (window.appState.members || []).find(m => m.sid === listing.producerSid);
            const surplusKg = (listing.unabsorbedSurplusKg || 0) > 0 ? listing.unabsorbedSurplusKg : listing.availableStockKg;

            listing.surplusNotified = true;
            if (prod) {
                prod.surplusNotified = true;
                prod.surplusNotifiedMsg = `Pemberitahuan Admin RT 13: Komoditas ${listing.commodity} Anda terdeteksi mengalami Surplus +${surplusKg} ${listing.unit || 'Kg'}. Stok ini telah dimasukkan ke Paket Resume Kolektif untuk disalurkan ke Koperasi / Dapur MBG.`;
            }

            if (typeof musyawarahTransparencyState !== 'undefined' && Array.isArray(musyawarahTransparencyState.activities)) {
                musyawarahTransparencyState.activities.unshift({
                    id: `act-notif-${Date.now()}`,
                    time: 'Baru saja',
                    category: 'Notifikasi Surplus Petani',
                    description: `Admin RT 13 mengirimkan pemberitahuan surplus panen (+${surplusKg} Kg ${listing.commodity}) kepada ${listing.producerName} (${listing.producerSid}).`,
                    isNew: true
                });
            }

            renderAll();
            syncAllDataToSupabaseNow(false);
            showToast(
                'Produsen Berhasil Diberitahu!',
                `Notifikasi surplus +${surplusKg} Kg ${listing.commodity} telah dikirim ke akun ${listing.producerName} (${listing.producerSid}).`,
                'success'
            );
        };

        window.handleDispatchUnifiedSurplusViaWa = function(skipWhatsApp = false) {
            const surplusItems = getActiveSurplusItems();
            if (surplusItems.length === 0) {
                showToast('Tidak Ada Surplus Tersisa', 'Seluruh stok surplus sudah terserap atau telah disalurkan.', 'info');
                return;
            }

            const targetInstSelect = document.getElementById('surplusTargetInstitution');
            const targetInst = targetInstSelect ? targetInstSelect.value : 'MBG_METRO';
            const targetName = targetInst === 'MBG_METRO'
                ? 'Satuan Pelayanan Pemenuhan Gizi (Dapur MBG) Kota Metro'
                : 'Koperasi Produsen Kelurahan Yosomulyo';

            const rawPhone = (document.getElementById('surplusWhatsappPhone')?.value || '6281272001313').replace(/[^0-9]/g, '');
            const waPhone = rawPhone.startsWith('0') ? ('62' + rawPhone.slice(1)) : (rawPhone || '6281272001313');

            const totalKg = surplusItems.reduce((s, x) => s + x.surplusKg, 0);
            const totalVal = surplusItems.reduce((s, x) => s + (x.surplusKg * x.fairPrice), 0);

            const lines = surplusItems.map((it, idx) =>
                `${idx + 1}. *${it.commodity}*: ${it.surplusKg} ${it.unit} (Produsen: ${it.producerName} - ${it.producerSid}) @ Rp ${it.fairPrice.toLocaleString('id-ID')}`
            );

            const waMessage =
                `*BERITA ACARA PENYALURAN 1 PAKET SURPLUS PANGAN RT 13 YOSOMULYO*\n` +
                `Tujuan: *${targetName}*\n` +
                `Tanggal: ${new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}\n\n` +
                `Berikut daftar panen segar terverifikasi Single Identity (SID) yang siap diserap dalam *1 Paket Terpadu (Sayur, Lauk & Beras)*:\n` +
                lines.join('\n') +
                `\n\n*Total Volume Paket*: ${totalKg} Kg\n` +
                `*Total Nilai Transaksi Adil (0% Komisi)*: ${formatRupiah(totalVal)}\n\n` +
                `Mohon konfirmasi jadwal penjemputan di Hub Pangan RT 13 Kelurahan Yosomulyo. Terima kasih.`;

            const D = window.SiPanganDomain;
            if (D && !D.can(window.appState, 'DISPATCH_SURPLUS', null, window.appState)) {
                showToast('Akses Ditolak', 'Hanya Pengurus RT (Admin) yang dapat menyalurkan paket surplus.', 'error');
                return;
            }
            const openPeriod = D ? D.getCurrentOpenPeriod(window.appState) : '2026-10';
            const tsLabel = D ? D.getJakartaTimestampLabel() : new Date().toLocaleString('id-ID');
            const txId = D ? D.generateUniqueTxId(window.appState.transactions, 'TX-RT13-MBG-') : `TX-RT13-MBG${Date.now().toString().slice(-4)}`;

            if (!Array.isArray(window.appState.b2bSurplusHistory)) window.appState.b2bSurplusHistory = [];

            surplusItems.forEach((item, idx) => {
                const l = (window.appState.listings || []).find(x => x.id === item.listingId);
                if (l) {
                    const fromUnabsorbed = (Number(l.unabsorbedSurplusKg) || 0) >= item.surplusKg;
                    if (D) {
                        D.kurangiStok(l, item.surplusKg, { fromUnabsorbedSurplus: fromUnabsorbed, trackB2bDispatched: true });
                    } else {
                        if (fromUnabsorbed) l.unabsorbedSurplusKg = Math.max(0, (l.unabsorbedSurplusKg || 0) - item.surplusKg);
                        else l.availableStockKg = Math.max(0, (l.availableStockKg || 0) - item.surplusKg);
                        l.b2bDispatchedKg = (l.b2bDispatchedKg || 0) + item.surplusKg;
                    }
                    l.pendingSurplusKg = 0;
                    l.surplusNotified = false;
                    l.surplusConfirmedByProducer = false;
                    l.isExpiredSurplus = false;
                }
                const prod = (window.appState.members || []).find(m => m.sid === item.producerSid);
                if (prod) {
                    prod.walletEarned = (prod.walletEarned || 0) + (item.surplusKg * item.fairPrice);
                    prod.pendingSurplusKg = 0;
                    prod.surplusNotified = false;
                    prod.surplusConfirmedByProducer = false;
                }
                window.appState.b2bSurplusHistory.unshift({
                    id: `B2B-${Date.now()}-${idx}`,
                    txId,
                    timestamp: tsLabel,
                    period: openPeriod,
                    listingId: item.listingId,
                    commodity: item.commodity,
                    producerSid: item.producerSid,
                    producerName: item.producerName,
                    quantityKg: item.surplusKg,
                    unitPrice: item.fairPrice,
                    totalRp: item.surplusKg * item.fairPrice,
                    recipientName: targetName
                });
            });

            window.appState.transactions.unshift({
                id: txId,
                timestamp: tsLabel,
                period: openPeriod,
                channel: 'koperasi_mbg',
                type: 'EKSPANSI_PASAR_LUAR',
                orderStatus: 'SELESAI_LUNAS',
                producerSid: 'KOLEKTIF-KWT-RT13',
                producerName: `${surplusItems.length} Produsen KWT RT 13`,
                consumerSid: targetInst,
                consumerName: targetName,
                commodity: `1 Paket Resume Surplus (${surplusItems.map(s => s.commodity.split(' ')[0]).join(', ')})`,
                quantityKg: totalKg,
                unitPrice: Math.round(totalVal / Math.max(1, totalKg)),
                subtotal: totalVal,
                producerNet: totalVal,
                deliveryMethod: 'Penyaluran Kolektif via WA Resmi',
                deliveryFee: 0,
                totalPaid: totalVal,
                status: 'TERVERIFIKASI_MBG_KOPERASI'
            });

            if (typeof musyawarahTransparencyState !== 'undefined' && Array.isArray(musyawarahTransparencyState.activities)) {
                musyawarahTransparencyState.activities.unshift({
                    id: `act-mbg-${Date.now()}`,
                    time: 'Baru saja',
                    category: 'Penyaluran Paket Surplus (WA)',
                    description: `Admin RT 13 menyalurkan 1 Paket Resume Surplus (${totalKg} Kg senilai ${formatRupiah(totalVal)}) ke ${targetName} & mengirim notifikasi ke ${surplusItems.length} produsen.`,
                    isNew: true
                });
            }

            // Reset filter transaksi pesanan agar langsung muncul paling atas
            const filterSelect = document.getElementById('ordersProducerFilter');
            if (filterSelect) filterSelect.value = 'ALL';
            const deliveryFilter = document.getElementById('ordersDeliveryFilter');
            if (deliveryFilter) deliveryFilter.value = 'ALL';
            const searchInput = document.getElementById('ordersSearchInput');
            if (searchInput) searchInput.value = '';

            renderAll();
            syncAllDataToSupabaseNow(false);

            if (!skipWhatsApp) {
                try {
                    const waUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(waMessage)}`;
                    window.open(waUrl, '_blank', 'noopener,noreferrer');
                } catch (err) {
                    console.warn('Popup blocked:', err);
                }
            }

            showToast(
                '1 Paket Surplus Berhasil Disalurkan!',
                `Total ${totalKg} Kg (${formatRupiah(totalVal)}) dipindahkan ke Tab Penyaluran & Pesanan.`,
                'success'
            );

            // Otomatis berpindah ke tab pesanan & penyaluran
            setTimeout(() => {
                switchTab('tab-orders');
            }, 600);
        };


}
