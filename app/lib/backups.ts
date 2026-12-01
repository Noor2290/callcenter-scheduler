import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * v2: نسخ احتياطية للجدول الشهري (زر التراجع)
 *
 * قبل أي عملية تكتب فوق جدول الشهر (حفظ، اعتماد استيراد Excel، توليد مع حفظ)
 * نحفظ نسخة من الجدول الحالي + الأقفال + سجل التعديلات.
 * تنحفظ في جدول settings بالمفتاح backups:YYYY-MM (بدون أي تغيير في قاعدة البيانات)
 * ونحتفظ بآخر MAX_BACKUPS نسخ لكل شهر.
 */

const MAX_BACKUPS = 5;

type Row = [string, string, string]; // [employee_id, date, symbol]

export interface Backup {
  at: string;        // ISO
  reason: string;    // سبب النسخة (حفظ، استيراد Excel، ...)
  rows: Row[];
  locks?: string | null;   // JSON نص مثل ما هو في settings
  editlog?: string | null;
}

const ymOf = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
const keyOf = (y: number, m: number) => `backups:${ymOf(y, m)}`;

function monthRange(y: number, m: number) {
  const days = new Date(y, m, 0).getDate();
  const ym = ymOf(y, m);
  return { start: `${ym}-01`, end: `${ym}-${String(days).padStart(2, '0')}` };
}

async function readBackups(sb: SupabaseClient<any>, y: number, m: number): Promise<Backup[]> {
  const { data } = await sb.from('settings').select('value').eq('key', keyOf(y, m)).maybeSingle();
  if (!data?.value) return [];
  try {
    const arr = JSON.parse(data.value);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function writeBackups(sb: SupabaseClient<any>, y: number, m: number, list: Backup[]) {
  const { error } = await sb
    .from('settings')
    .upsert([{ key: keyOf(y, m), value: JSON.stringify(list) }], { onConflict: 'key' });
  if (error) throw error;
}

async function readCurrent(sb: SupabaseClient<any>, y: number, m: number) {
  const { start, end } = monthRange(y, m);
  const { data, error } = await sb
    .from('assignments')
    .select('employee_id, date, symbol')
    .gte('date', start)
    .lte('date', end);
  if (error) throw error;
  const rows: Row[] = (data ?? [])
    .map((a: any) => [String(a.employee_id), String(a.date).slice(0, 10), String(a.symbol ?? '')] as Row)
    .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));

  const ym = ymOf(y, m);
  const { data: meta } = await sb.from('settings').select('key, value').in('key', [`locks:${ym}`, `editlog:${ym}`]);
  const metaMap = Object.fromEntries((meta ?? []).map((r: any) => [r.key, r.value]));
  return { rows, locks: metaMap[`locks:${ym}`] ?? null, editlog: metaMap[`editlog:${ym}`] ?? null };
}

/** يحفظ نسخة من جدول الشهر الحالي قبل ما ينكتب فوقه. ما يسوي شي إذا الشهر فاضي أو نفس آخر نسخة. */
export async function snapshotMonth(sb: SupabaseClient<any>, y: number, m: number, reason: string) {
  try {
    const cur = await readCurrent(sb, y, m);
    if (cur.rows.length === 0) return;
    const list = await readBackups(sb, y, m);
    const last = list[list.length - 1];
    if (last && JSON.stringify(last.rows) === JSON.stringify(cur.rows)) return; // ما تغيّر شي
    list.push({ at: new Date().toISOString(), reason, rows: cur.rows, locks: cur.locks, editlog: cur.editlog });
    await writeBackups(sb, y, m, list.slice(-MAX_BACKUPS));
  } catch (e) {
    // النسخة الاحتياطية ما توقف الحفظ نفسه
    console.error('[backup] snapshot failed:', (e as Error)?.message);
  }
}

export async function listBackups(sb: SupabaseClient<any>, y: number, m: number) {
  const list = await readBackups(sb, y, m);
  return list
    .map((b, index) => ({ index, at: b.at, reason: b.reason, cells: b.rows.length }))
    .reverse(); // الأحدث أول
}

/** يرجّع الجدول لنسخة سابقة. يحفظ الوضع الحالي كنسخة قبلها (عشان التراجع نفسه ينفع يتراجع عنه). */
export async function restoreBackup(sb: SupabaseClient<any>, y: number, m: number, index: number) {
  const list = await readBackups(sb, y, m);
  const target = list[index];
  if (!target) throw new Error('النسخة غير موجودة');

  await snapshotMonth(sb, y, m, 'قبل التراجع');

  const { data: monthRow, error: mErr } = await sb
    .from('months')
    .upsert({ year: y, month: m }, { onConflict: 'year,month' })
    .select('id')
    .single();
  if (mErr) throw mErr;

  const { start, end } = monthRange(y, m);
  const { error: delErr } = await sb.from('assignments').delete().gte('date', start).lte('date', end);
  if (delErr) throw delErr;

  const rows = target.rows.map(([employee_id, date, symbol]) => ({
    month_id: monthRow.id, employee_id, date, symbol, code: symbol,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await sb.from('assignments').insert(rows.slice(i, i + 500));
    if (error) throw error;
  }

  const ym = ymOf(y, m);
  const metaRows = [
    { key: `locks:${ym}`, value: target.locks ?? '[]' },
    { key: `editlog:${ym}`, value: target.editlog ?? '{}' },
  ];
  const { error: metaErr } = await sb.from('settings').upsert(metaRows, { onConflict: 'key' });
  if (metaErr) throw metaErr;

  return { restored: rows.length, at: target.at };
}
