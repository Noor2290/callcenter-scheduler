/**
 * v2: التغطية المطلوبة لكل يوم
 *
 * الأولوية:
 *   1) فترة استثنائية تشمل التاريخ (عيد، يوم وطني، رمضان، ضغط متوقع...)
 *   2) رقم يوم الأسبوع (السبت، الأحد...)
 *   3) الرقم الافتراضي (coverageMorning / coverageEvening)
 *
 * يُستخدم في السيرفر (التوليد) وفي الواجهة (صف التغطية والإعدادات).
 */

export type DayCoverage = { m: number; e: number };

/** شفتات البين اللي تنحسب ضمن عدد المساء (حسب طريقة المسؤولة في ملفها) */
export const BETWEEN_COUNTS_AS_EVENING = ['B', 'B1'];
/** المفتاح: رقم اليوم في JavaScript (0=الأحد ... 6=السبت) */
export type CoverageByWeekday = Partial<Record<string, Partial<DayCoverage>>>;
export type CoverageOverride = {
  start: string;  // yyyy-MM-dd
  end: string;    // yyyy-MM-dd (نفس البداية = يوم واحد)
  label: string;  // السبب، مثل: العيد
  m: number;
  e: number;
};

export const WEEKDAYS_AR: { dow: number; name: string }[] = [
  { dow: 6, name: 'السبت' },
  { dow: 0, name: 'الأحد' },
  { dow: 1, name: 'الاثنين' },
  { dow: 2, name: 'الثلاثاء' },
  { dow: 3, name: 'الأربعاء' },
  { dow: 4, name: 'الخميس' },
];

export function parseJSON<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function dowOf(iso: string): number {
  return new Date(iso.slice(0, 10) + 'T12:00:00').getDay();
}

export function findOverride(iso: string, overrides: CoverageOverride[] | undefined): CoverageOverride | undefined {
  const d = iso.slice(0, 10);
  // آخر وحدة مضافة تغلب لو تداخلت فترتين
  for (let i = (overrides?.length ?? 0) - 1; i >= 0; i--) {
    const o = overrides![i];
    if (o && d >= o.start && d <= (o.end || o.start)) return o;
  }
  return undefined;
}

export function requiredFor(
  iso: string,
  base: Partial<DayCoverage>,
  byWeekday?: CoverageByWeekday,
  overrides?: CoverageOverride[],
): DayCoverage & { label?: string; source: 'override' | 'weekday' | 'default' } {
  const o = findOverride(iso, overrides);
  if (o) return { m: o.m || 0, e: o.e || 0, label: o.label, source: 'override' };
  const w = byWeekday?.[String(dowOf(iso))];
  if (w && (isNum(w.m) || isNum(w.e))) {
    return { m: isNum(w.m) ? w.m : base.m || 0, e: isNum(w.e) ? w.e : base.e || 0, source: 'weekday' };
  }
  return { m: base.m || 0, e: base.e || 0, source: 'default' };
}

/** تنظيف المدخلات القادمة من الواجهة قبل الحفظ */
export function sanitizeWeekday(v: unknown): CoverageByWeekday {
  const src = parseJSON<Record<string, any>>(v, {});
  const out: CoverageByWeekday = {};
  for (const k of ['0', '1', '2', '3', '4', '5', '6']) {
    const r = src?.[k];
    if (!r) continue;
    const m = r.m === '' || r.m === null || r.m === undefined ? undefined : Number(r.m);
    const e = r.e === '' || r.e === null || r.e === undefined ? undefined : Number(r.e);
    const row: Partial<DayCoverage> = {};
    if (isNum(m) && m >= 0) row.m = m;
    if (isNum(e) && e >= 0) row.e = e;
    if (Object.keys(row).length) out[k] = row;
  }
  return out;
}

export function sanitizeOverrides(v: unknown): CoverageOverride[] {
  const src = parseJSON<any[]>(v, []);
  if (!Array.isArray(src)) return [];
  return src
    .filter((o) => o && /^\d{4}-\d{2}-\d{2}$/.test(String(o.start)))
    .map((o) => {
      const start = String(o.start);
      const end = /^\d{4}-\d{2}-\d{2}$/.test(String(o.end)) && String(o.end) >= start ? String(o.end) : start;
      return {
        start,
        end,
        label: String(o.label ?? '').slice(0, 60),
        m: Math.max(0, Number(o.m) || 0),
        e: Math.max(0, Number(o.e) || 0),
      };
    })
    .sort((a, b) => a.start.localeCompare(b.start));
}
