"use client";

import { useEffect, useState, useTransition } from 'react';
import { WEEKDAYS_AR, type CoverageByWeekday, type CoverageOverride } from '@/app/lib/coverage';

type Settings = {
  year?: number;
  month?: number;
  coverageMorning?: number;
  coverageEvening?: number;
  useBetweenShift?: boolean; // default false
  betweenShiftEmployeeId?: string; // optional when enabled
  betweenShiftEmployeeIds?: string[]; // v2: أكثر من موظفة بين
  coverageByWeekday?: CoverageByWeekday;   // v2
  coverageOverrides?: CoverageOverride[];  // v2
};

export default function SettingsForm() {
  const [settings, setSettings] = useState<Settings>({ useBetweenShift: false });
  const [isPending, startTransition] = useTransition();
  const [status, setStatus] = useState<string | null>(null);
  const [employees, setEmployees] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    let mounted = true;
    fetch('/api/settings')
      .then((r) => r.json())
      .then((data) => {
        if (!mounted) return;
        setSettings({
          year: data.year ?? undefined,
          month: data.month ?? undefined,
          coverageMorning: data.coverageMorning ?? undefined,
          coverageEvening: data.coverageEvening ?? undefined,
          // Prefer new keys, fallback to legacy ones if present
          useBetweenShift: (data.useBetweenShift ?? data.useBetween) ?? false,
          betweenShiftEmployeeId: data.betweenShiftEmployeeId ?? data.betweenEmployeeId ?? undefined,
          betweenShiftEmployeeIds: Array.isArray(data.betweenShiftEmployeeIds) && data.betweenShiftEmployeeIds.length
            ? data.betweenShiftEmployeeIds
            : (data.betweenShiftEmployeeId ? [data.betweenShiftEmployeeId] : []),
          coverageByWeekday: data.coverageByWeekday ?? {},
          coverageOverrides: data.coverageOverrides ?? [],
        });
      })
      .catch(() => {});
    // load employees for dropdown
    fetch('/api/employees')
      .then((r) => r.json())
      .then((data) => {
        if (!mounted) return;
        const items = Array.isArray(data.items) ? data.items : [];
        setEmployees(items.map((e: any) => ({ id: e.id, name: e.name })));
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  function onSave(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    if ((settings.useBetweenShift ?? false) && !(settings.betweenShiftEmployeeIds ?? []).length) {
      setStatus('اختاري موظفة البين');
      return;
    }
    startTransition(async () => {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year: settings.year,
          month: settings.month,
          coverageMorning: settings.coverageMorning,
          coverageEvening: settings.coverageEvening,
          useBetweenShift: settings.useBetweenShift ?? false,
          betweenShiftEmployeeIds: settings.useBetweenShift ? (settings.betweenShiftEmployeeIds ?? []) : [],
          coverageByWeekday: settings.coverageByWeekday ?? {},
          coverageOverrides: settings.coverageOverrides ?? [],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || 'فشل الحفظ');
      } else {
        setStatus('✅ تم الحفظ');
      }
    });
  }

  // v2: إضافة فترة استثنائية
  const [ov, setOv] = useState<{ start: string; end: string; label: string; m: string; e: string }>({ start: '', end: '', label: '', m: '', e: '' });
  const [ovErr, setOvErr] = useState<string | null>(null);
  function setWeekday(dow: number, k: 'm' | 'e', v: string) {
    setSettings((st) => {
      const cur = { ...(st.coverageByWeekday ?? {}) };
      const row = { ...(cur[String(dow)] ?? {}) };
      if (v === '') delete row[k]; else row[k] = Number(v);
      if (Object.keys(row).length) cur[String(dow)] = row; else delete cur[String(dow)];
      return { ...st, coverageByWeekday: cur };
    });
  }
  function addOverride() {
    setOvErr(null);
    if (!ov.start) { setOvErr('حددي تاريخ البداية'); return; }
    if (ov.end && ov.end < ov.start) { setOvErr('تاريخ النهاية لازم يكون بعد البداية'); return; }
    if (ov.m === '' || ov.e === '') { setOvErr('حددي عدد الصباح والمساء'); return; }
    const item: CoverageOverride = { start: ov.start, end: ov.end || ov.start, label: ov.label.trim(), m: Number(ov.m), e: Number(ov.e) };
    setSettings((st) => ({ ...st, coverageOverrides: [...(st.coverageOverrides ?? []), item].sort((a, b) => a.start.localeCompare(b.start)) }));
    setOv({ start: '', end: '', label: '', m: '', e: '' });
  }
  function removeOverride(idx: number) {
    setSettings((st) => ({ ...st, coverageOverrides: (st.coverageOverrides ?? []).filter((_, i) => i !== idx) }));
  }
  const smallInput = 'w-16 border border-slate-300 rounded-md p-1.5 bg-white text-center font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500';

  const inputCls = 'w-full border border-slate-300 rounded-lg p-2.5 bg-white text-center font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500';
  const labelCls = 'block text-sm font-medium text-slate-700 mb-1.5';
  const num = (v: string) => (v ? Number(v) : undefined);

  return (
    <form onSubmit={onSave} className="space-y-6" dir="rtl">
      {/* الشهر */}
      <div className="grid grid-cols-2 gap-4 max-w-md">
        <label>
          <span className={labelCls}>الشهر</span>
          <input type="number" min={1} max={12} dir="ltr" className={inputCls}
            value={settings.month ?? ''} placeholder="1 - 12"
            onChange={(e) => setSettings((s) => ({ ...s, month: num(e.target.value) }))} />
        </label>
        <label>
          <span className={labelCls}>السنة</span>
          <input type="number" dir="ltr" className={inputCls}
            value={settings.year ?? ''} placeholder="2026"
            onChange={(e) => setSettings((s) => ({ ...s, year: num(e.target.value) }))} />
        </label>
      </div>

      {/* التغطية */}
      <div>
        <div className="text-sm font-bold text-slate-800 mb-2">التغطية المطلوبة يومياً</div>
        <div className="grid grid-cols-2 gap-4 max-w-md">
          <label className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
            <span className={labelCls}>☀️ صباح</span>
            <input type="number" min={0} dir="ltr" className={inputCls}
              value={settings.coverageMorning ?? ''} placeholder="مثلاً 5"
              onChange={(e) => setSettings((s) => ({ ...s, coverageMorning: num(e.target.value) }))} />
          </label>
          <label className="rounded-xl border border-blue-200 bg-blue-50/60 p-3">
            <span className={labelCls}>🌙 مساء</span>
            <input type="number" min={0} dir="ltr" className={inputCls}
              value={settings.coverageEvening ?? ''} placeholder="مثلاً 7"
              onChange={(e) => setSettings((s) => ({ ...s, coverageEvening: num(e.target.value) }))} />
          </label>
        </div>
        <p className="text-xs text-slate-500 mt-2">هذا الرقم الافتراضي لكل الأيام. وفوقه قاعدة ثابتة: 4 موظفات لين الساعة 11 الليل كل يوم.</p>
      </div>

      {/* v2: تغطية لكل يوم من أيام الأسبوع */}
      <div className="max-w-2xl">
        <div className="text-sm font-bold text-slate-800">تغطية مختلفة حسب اليوم <span className="font-normal text-slate-500">(اختياري)</span></div>
        <p className="text-xs text-slate-500 mt-1 mb-2">اتركي الخانة فاضية عشان اليوم ياخذ الرقم الافتراضي. النظام يحط الإجازات الأسبوعية في الأيام الأخف.</p>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 text-slate-600">
                <th className="p-2 text-right font-semibold">اليوم</th>
                <th className="p-2 font-semibold">☀️ صباح</th>
                <th className="p-2 font-semibold">🌙 مساء</th>
              </tr>
            </thead>
            <tbody>
              {WEEKDAYS_AR.map(({ dow, name }) => {
                const row = settings.coverageByWeekday?.[String(dow)] ?? {};
                return (
                  <tr key={dow} className="border-t border-slate-100">
                    <td className="p-2 font-medium text-slate-700">{name}</td>
                    <td className="p-2 text-center">
                      <input type="number" min={0} dir="ltr" className={smallInput}
                        value={row.m ?? ''} placeholder={String(settings.coverageMorning ?? '')}
                        onChange={(e) => setWeekday(dow, 'm', e.target.value)} />
                    </td>
                    <td className="p-2 text-center">
                      <input type="number" min={0} dir="ltr" className={smallInput}
                        value={row.e ?? ''} placeholder={String(settings.coverageEvening ?? '')}
                        onChange={(e) => setWeekday(dow, 'e', e.target.value)} />
                    </td>
                  </tr>
                );
              })}
              <tr className="border-t border-slate-100 text-slate-400">
                <td className="p-2">الجمعة</td>
                <td className="p-2 text-center" colSpan={2}>إجازة للكل</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* v2: فترات استثنائية (عيد، يوم وطني، ضغط متوقع...) */}
      <div className="max-w-2xl">
        <div className="text-sm font-bold text-slate-800">أيام وفترات استثنائية <span className="font-normal text-slate-500">(اختياري)</span></div>
        <p className="text-xs text-slate-500 mt-1 mb-2">مثل العيد أو اليوم الوطني أو يوم فيه ضغط متوقع. رقمها يغلب رقم اليوم العادي.</p>
        {(settings.coverageOverrides ?? []).length > 0 && (
          <ul className="mb-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {(settings.coverageOverrides ?? []).map((o, i) => (
              <li key={`${o.start}-${i}`} className="flex flex-wrap items-center gap-3 p-2.5 text-sm">
                <span className="font-semibold text-slate-800 min-w-[8rem]">{o.label || 'بدون اسم'}</span>
                <span dir="ltr" className="text-slate-500 text-xs">{o.start}{o.end !== o.start ? ` → ${o.end}` : ''}</span>
                <span className="text-slate-700">☀️ {o.m} · 🌙 {o.e}</span>
                <button type="button" onClick={() => removeOverride(i)} className="ms-auto text-xs px-2.5 py-1 rounded-md border border-slate-200 text-red-600 hover:bg-red-50">حذف</button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-slate-300 p-3">
          <label className="text-xs text-slate-600">السبب
            <input className="block mt-1 w-36 border border-slate-300 rounded-md p-1.5 bg-white" placeholder="مثلاً: العيد"
              value={ov.label} onChange={(e) => setOv({ ...ov, label: e.target.value })} />
          </label>
          <label className="text-xs text-slate-600">من
            <input type="date" className="block mt-1 border border-slate-300 rounded-md p-1.5 bg-white"
              value={ov.start} onChange={(e) => setOv({ ...ov, start: e.target.value })} />
          </label>
          <label className="text-xs text-slate-600">إلى <span className="text-slate-400">(لو يوم واحد اتركيها)</span>
            <input type="date" className="block mt-1 border border-slate-300 rounded-md p-1.5 bg-white"
              value={ov.end} onChange={(e) => setOv({ ...ov, end: e.target.value })} />
          </label>
          <label className="text-xs text-slate-600">☀️ صباح
            <input type="number" min={0} dir="ltr" className={`block mt-1 ${smallInput}`}
              value={ov.m} onChange={(e) => setOv({ ...ov, m: e.target.value })} />
          </label>
          <label className="text-xs text-slate-600">🌙 مساء
            <input type="number" min={0} dir="ltr" className={`block mt-1 ${smallInput}`}
              value={ov.e} onChange={(e) => setOv({ ...ov, e: e.target.value })} />
          </label>
          <button type="button" onClick={addOverride} className="h-9 px-4 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-sm font-medium">+ إضافة</button>
          {ovErr && <span className="basis-full text-xs text-red-600">{ovErr}</span>}
        </div>
        <p className="text-xs text-slate-500 mt-2">بعد الإضافة أو الحذف اضغطي "حفظ الإعدادات" تحت.</p>
      </div>

      {(() => {
        // تحذير: هل التغطية المطلوبة ممكنة مع عدد الموظفات؟
        // كل موظفة تشتغل 5 أيام من 6 (سبت-خميس)، وموظفة "البين" ما تنحسب في صباح/مساء
        const wk = settings.coverageByWeekday ?? {};
        const perDay = WEEKDAYS_AR.map(({ dow }) => (wk[String(dow)]?.m ?? settings.coverageMorning ?? 0) + (wk[String(dow)]?.e ?? settings.coverageEvening ?? 0));
        const requested = Math.round(perDay.reduce((a, b) => a + b, 0) / perDay.length);
        const pool = employees.length - (settings.useBetweenShift ? (settings.betweenShiftEmployeeIds ?? []).length : 0);
        if (!requested || pool <= 0) return null;
        const maxPerDay = Math.floor((pool * 5) / 6);
        if (requested <= maxPerDay) return null;
        return (
          <div className="text-sm rounded-lg border border-amber-300 bg-amber-50 text-amber-900 p-3 leading-6 max-w-2xl">
            ⚠️ التغطية المطلوبة (متوسط {requested} يومياً) أكبر من المتاح.
            عندك {pool} موظفة في الصباح والمساء، وكل وحدة تاخذ إجازة أسبوعية،
            فأقصى تغطية ممكنة تقريباً <b>{maxPerDay}</b> يومياً (قبل الإجازات السنوية).
            الجدول بيطلع فيه نقص في أغلب الأيام.
          </div>
        );
      })()}

      {/* شفت البين */}
      <div className="rounded-xl border border-orange-200 bg-orange-50/50 p-4 max-w-2xl space-y-3">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            className="w-5 h-5 accent-orange-500"
            checked={settings.useBetweenShift ?? false}
            onChange={(e) => setSettings((s) => ({ ...s, useBetweenShift: e.target.checked }))}
          />
          <span>
            <span className="block text-sm font-bold text-slate-800">🕛 شفت البين (B)</span>
            <span className="block text-xs text-slate-500">تداوم من 11 الصبح لين 8 المساء طول الشهر، وتقدرين تختارين أكثر من موظفة</span>
          </span>
        </label>
        {settings.useBetweenShift && (() => {
          const chosen = settings.betweenShiftEmployeeIds ?? [];
          const nameOf = (id: string) => employees.find((e) => e.id === id)?.name ?? 'موظفة محذوفة';
          const available = employees.filter((e) => !chosen.includes(e.id));
          return (
            <div className="space-y-2">
              <span className={labelCls}>موظفات البين</span>
              {chosen.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {chosen.map((id) => (
                    <li key={id} className="inline-flex items-center gap-2 rounded-lg border border-orange-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800">
                      {nameOf(id)}
                      <button
                        type="button"
                        onClick={() => setSettings((s) => ({ ...s, betweenShiftEmployeeIds: (s.betweenShiftEmployeeIds ?? []).filter((x) => x !== id) }))}
                        className="text-slate-400 hover:text-red-600 text-base leading-none"
                        title="إزالة"
                        aria-label={`إزالة ${nameOf(id)}`}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {available.length > 0 && (
                <select
                  className="w-full max-w-sm border border-slate-300 rounded-lg p-2.5 bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
                  value=""
                  onChange={(e) => {
                    const id = e.target.value;
                    if (id) setSettings((s) => ({ ...s, betweenShiftEmployeeIds: [...(s.betweenShiftEmployeeIds ?? []), id] }));
                  }}
                >
                  <option value="">{chosen.length ? '+ إضافة موظفة ثانية' : 'اختاري الموظفة'}</option>
                  {available.map((e) => (
                    <option key={e.id} value={e.id}>{e.name}</option>
                  ))}
                </select>
              )}
              {chosen.length > 1 && (
                <p className="text-xs text-slate-500">النظام يوزّع إجازاتهن الأسبوعية على أيام مختلفة عشان ما يغيبون في نفس اليوم.</p>
              )}
            </div>
          );
        })()}
      </div>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          className="h-10 px-6 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-bold shadow-sm disabled:opacity-60 transition-colors"
          disabled={isPending || ((settings.useBetweenShift ?? false) && !(settings.betweenShiftEmployeeIds ?? []).length)}
        >
          {isPending ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
        </button>
        {status && <span className={`text-sm ${status.startsWith('✅') ? 'text-green-700' : 'text-red-600'}`}>{status}</span>}
      </div>
    </form>
  );
}
