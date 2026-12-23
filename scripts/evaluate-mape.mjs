/**
 * Skrip Evaluasi Walk-Forward MAPE vs Naive Baseline (untuk data harga pasar asli 60+ hari).
 * Pemakaian:
 *   node scripts/evaluate-mape.mjs [path-file.csv]
 * Format CSV: tanggal,komoditas,harga (header opsional; contoh: 2026-10-01,Beras Premium,15000)
 */
import fs from 'node:fs';
import { evaluateWalkForwardMape } from '../src/domain/sharedFoundation.js';

const inputPath = process.argv[2];
if (!inputPath) {
    console.log('Cara pakai: node scripts/evaluate-mape.mjs <data_harga_60hari.csv>');
    console.log('Format kolom CSV: tanggal,komoditas,harga');
    process.exit(0);
}

const raw = fs.readFileSync(inputPath, 'utf-8').trim().split(/\r?\n/);
const byCommodity = new Map();

for (const line of raw) {
    const parts = line.split(/[;,]/).map(s => s.trim());
    if (parts.length < 3) continue;
    const price = Number(parts[2].replace(/[^\d.]/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue; // lewati header
    const key = parts[1];
    if (!byCommodity.has(key)) byCommodity.set(key, []);
    byCommodity.get(key).push({ date: parts[0], price });
}

for (const [commodity, rows] of byCommodity.entries()) {
    rows.sort((a, b) => a.date.localeCompare(b.date));
    const series = rows.map(r => r.price);
    const res = evaluateWalkForwardMape(series, 3, 14);
    if (!res.ok) {
        console.log(`[${commodity}] ${res.reason}`);
    } else {
        console.log(
            `[${commodity}] n=${series.length} hari | Uji=${res.samples} titik | ` +
            `MAPE Model=${res.mapeModelPct}% (MAE Rp ${res.maeModel.toLocaleString('id-ID')}) vs ` +
            `Naive=${res.mapeNaivePct}% (MAE Rp ${res.maeNaive.toLocaleString('id-ID')}) | ` +
            `Unggul dari Naive=${res.beatsNaive}`
        );
    }
}
