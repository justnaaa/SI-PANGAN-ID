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
import { initWebPushService } from './services/webPushService.js';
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
initWebPushService();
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

const NON_KEYBOARD_INPUT_TYPES = new Set([
    'hidden', 'checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'range', 'color', 'image'
]);

function resolveEditableField(target) {
    if (!target || typeof target.closest !== 'function') return null;
    let el = target.closest('input, textarea');
    if (!el) {
        const lbl = target.closest('label[for]');
        if (lbl && lbl.htmlFor) el = document.getElementById(lbl.htmlFor);
    }
    if (!el || el.disabled || el.readOnly) return null;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return el;
    if (tag === 'INPUT') {
        const type = String(el.getAttribute('type') || 'text').toLowerCase();
        if (NON_KEYBOARD_INPUT_TYPES.has(type)) return null;
        return el;
    }
    return null;
}

function prepareMobileKeyboardAttributes(el) {
    if (!el || el.dataset.mobileKbdReady) return;
    el.dataset.mobileKbdReady = '1';
    if (!el.getAttribute('autocomplete')) el.setAttribute('autocomplete', 'off');
    el.setAttribute('data-lpignore', 'true');
    el.setAttribute('data-1p-ignore', 'true');
    if ((el.tagName || '').toUpperCase() === 'INPUT') {
        const type = String(el.getAttribute('type') || 'text').toLowerCase();
        if (type === 'number' && !el.getAttribute('inputmode')) {
            const step = String(el.getAttribute('step') || '1');
            el.setAttribute('inputmode', step.includes('.') ? 'decimal' : 'numeric');
        } else if (type === 'text' && !el.getAttribute('inputmode')) {
            el.setAttribute('inputmode', 'text');
        }
    }
}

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

    // Pastikan seluruh input awal halaman Login & Daftar Akun Baru tidak terkunci dan siap keyboard mobile
    document.querySelectorAll('input, textarea').forEach((el) => {
        if (!el.hasAttribute('readonly') && !el.hasAttribute('disabled')) {
            prepareMobileKeyboardAttributes(el);
        }
    });

    // Delegasi Universal (Seluruh Halaman, Form Pendaftaran, Pencarian, & Semua Modal):
    // Memastikan keyboard virtual selalu muncul di PWA Mobile Standalone tanpa terhalang autofill/scroll
    if (!document.documentElement.dataset.globalPwaKbdBound) {
        document.documentElement.dataset.globalPwaKbdBound = '1';
        let touchStartX = 0;
        let touchStartY = 0;

        document.addEventListener('touchstart', (ev) => {
            const t = ev.touches && ev.touches[0];
            if (t) {
                touchStartX = t.clientX;
                touchStartY = t.clientY;
            }
        }, { passive: true });

        document.addEventListener('touchend', (ev) => {
            const t = ev.changedTouches && ev.changedTouches[0];
            if (t && (Math.abs(t.clientX - touchStartX) > 12 || Math.abs(t.clientY - touchStartY) > 12)) {
                return; // Abaikan sapuan scroll layar
            }
            const field = resolveEditableField(ev.target);
            if (!field) return;
            prepareMobileKeyboardAttributes(field);
            if (document.activeElement !== field) {
                field.focus({ preventScroll: false });
            }
        }, { passive: true });

        document.addEventListener('click', (ev) => {
            const field = resolveEditableField(ev.target);
            if (!field) return;
            prepareMobileKeyboardAttributes(field);
            if (document.activeElement !== field) {
                field.focus({ preventScroll: false });
            }
        });

        document.addEventListener('focusin', (ev) => {
            const field = resolveEditableField(ev.target);
            if (!field) return;
            prepareMobileKeyboardAttributes(field);
            setTimeout(() => {
                try {
                    if (document.activeElement === field && typeof field.scrollIntoView === 'function') {
                        field.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    }
                } catch (_) {}
            }, 220);
        });
    }
});

// 3. Pastikan inisialisasi DOM berjalan baik jika dokumen sudah selesai dimuat sebelum module dieksekusi
if (document.readyState === 'interactive' || document.readyState === 'complete') {
    document.dispatchEvent(new Event('DOMContentLoaded'));
}
