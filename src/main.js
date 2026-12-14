/**
 * @file src/main.js
 * @description Entry Point Utama Aplikasi SI-PANGAN ID (Modular Clean Code Architecture dengan Vite & Bun).
 */

import { initAppStateData } from './data/initialState.js';
import { initSharedFoundation } from './domain/sharedFoundation.js';
import { initCoreAppController } from './controllers/coreAppController.js';
import { initPriceAdvisorEngine } from './ai/priceAdvisorEngine.js';
import { initAiForecastAndSurplusEngine } from './ai/aiForecastAndSurplus.js';
import { initReceiptPdfService } from './services/receiptPdfService.js';
import { initSupabaseAndStorageService } from './services/supabaseAndStorage.js';
import { initAuthAndRoleController } from './controllers/authAndRoleController.js';

// 1. Inisialisasi Master Data 40 KK, Katalog Komoditas, & Fondasi Bersama (Fase 0)
initAppStateData();
initSharedFoundation();

// 2. Registrasi Modul Core UI, AI/ML Engine, PDF Service, Supabase Database, & Auth/Role Controller
initCoreAppController();
initPriceAdvisorEngine();
initAiForecastAndSurplusEngine();
initReceiptPdfService();
initSupabaseAndStorageService();
initAuthAndRoleController();

// 2b. Proyeksi Admin: satu sumber (mingguan per produsen); proyeksi 3 hari lama tidak lagi menimpa kartu
window.syncLiveSurplusData = function syncLiveSurplusData() {
    if (typeof window.renderPerProducerAiForecast === 'function') window.renderPerProducerAiForecast();
};

// 2c. Input PIN hanya menerima angka (ketik maupun tempel), maksimal 6 digit + Penguat Fokus Keyboard PWA Mobile
window.toggleGatePinVisibility = function toggleGatePinVisibility(inputId, iconId) {
    const input = document.getElementById(inputId);
    const icon = document.getElementById(iconId);
    if (!input) return;
    const isNowVisible = input.classList.toggle('pin-visible');
    if (icon) {
        icon.className = isNowVisible ? 'fa-solid fa-eye-slash text-xs' : 'fa-solid fa-eye text-xs';
    }
    input.focus({ preventScroll: true });
};

document.addEventListener('DOMContentLoaded', () => {
    ['gateLoginPin', 'gateRegPin'].forEach(id => {
        const el = document.getElementById(id);
        if (el && !el.dataset.pinBound) {
            el.dataset.pinBound = '1';
            el.setAttribute('inputmode', 'numeric');
            el.setAttribute('maxlength', '6');
            el.addEventListener('input', () => {
                const clean = window.SiPanganDomain.sanitizePinDigits(el.value);
                if (el.value !== clean) el.value = clean;
            });
        }
    });

    // Pastikan seluruh kolom input login & pendaftaran di PWA Standalone terfokus seketika saat disentuh
    const gateEditableIds = [
        'gateLoginIdentity', 'gateLoginPin',
        'gateRegNik', 'gateRegName', 'gateRegPin', 'gateRegAddress',
        'gateRegCommodity', 'gateRegCapacityKg', 'gateRegFamilySize',
        'gateRegBeras', 'gateRegSayur', 'gateRegTelur', 'gateRegIkan', 'gateRegAyam', 'gateRegTempe'
    ];
    gateEditableIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el || el.dataset.pwaFocusBound) return;
        el.dataset.pwaFocusBound = '1';
        el.readOnly = false;
        el.disabled = false;

        let touchStartX = 0;
        let touchStartY = 0;
        el.addEventListener('touchstart', (ev) => {
            const t = ev.touches && ev.touches[0];
            if (t) {
                touchStartX = t.clientX;
                touchStartY = t.clientY;
            }
        }, { passive: true });

        el.addEventListener('touchend', (ev) => {
            const t = ev.changedTouches && ev.changedTouches[0];
            if (t && (Math.abs(t.clientX - touchStartX) > 12 || Math.abs(t.clientY - touchStartY) > 12)) {
                return; // Abaikan gerakan scroll jari
            }
            if (document.activeElement !== el) {
                el.focus({ preventScroll: false });
            }
        }, { passive: true });

        el.addEventListener('click', () => {
            if (document.activeElement !== el) {
                el.focus({ preventScroll: false });
            }
        });

        el.addEventListener('focus', () => {
            setTimeout(() => {
                try {
                    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
                } catch (_) {}
            }, 220);
        });
    });
});

// 3. Pastikan inisialisasi DOM berjalan baik jika dokumen sudah selesai dimuat sebelum module dieksekusi
if (document.readyState === 'interactive' || document.readyState === 'complete') {
    document.dispatchEvent(new Event('DOMContentLoaded'));
}
