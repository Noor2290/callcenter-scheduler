"use client";

import { useEffect, useState, useTransition } from 'react';

type Settings = {
  year?: number;
  month?: number;
  coverageMorning?: number;
  coverageEvening?: number;
  useBetweenShift?: boolean; // default false
  betweenShiftEmployeeId?: string; // optional when enabled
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
    if ((settings.useBetweenShift ?? false) && !settings.betweenShiftEmployeeId) {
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
          betweenShiftEmployeeId: settings.useBetweenShift ? (settings.betweenShiftEmployeeId ?? '') : '',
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
        <p className="text-xs text-slate-500 mt-2">وفوقها قاعدة ثابتة: 4 موظفات لين الساعة 11 الليل كل يوم.</p>
      </div>

      {(() => {
        // تحذير: هل التغطية المطلوبة ممكنة مع عدد الموظفات؟
        // كل موظفة تشتغل 5 أيام من 6 (سبت-خميس)، وموظفة "البين" ما تنحسب في صباح/مساء
        const requested = (settings.coverageMorning ?? 0) + (settings.coverageEvening ?? 0);
        const pool = employees.length - (settings.useBetweenShift && settings.betweenShiftEmployeeId ? 1 : 0);
        if (!requested || pool <= 0) return null;
        const maxPerDay = Math.floor((pool * 5) / 6);
        if (requested <= maxPerDay) return null;
        return (
          <div className="text-sm rounded-lg border border-amber-300 bg-amber-50 text-amber-900 p-3 leading-6 max-w-2xl">
            ⚠️ التغطية المطلوبة ({requested} يومياً) أكبر من المتاح.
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
            onChange={(e) => setSettings((s) => ({ ...s, useBetweenShift: e.target.checked, betweenShiftEmployeeId: e.target.checked ? s.betweenShiftEmployeeId : undefined }))}
          />
          <span>
            <span className="block text-sm font-bold text-slate-800">🕛 شفت البين (B)</span>
            <span className="block text-xs text-slate-500">موظفة وحدة تداوم من 11 الصبح لين 8 المساء طول الشهر</span>
          </span>
        </label>
        {settings.useBetweenShift && (
          <label className="block">
            <span className={labelCls}>موظفة البين</span>
            <select
              className="w-full border border-slate-300 rounded-lg p-2.5 bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
              value={settings.betweenShiftEmployeeId ?? ''}
              onChange={(e) => setSettings((s) => ({ ...s, betweenShiftEmployeeId: e.target.value || undefined }))}
            >
              <option value="">اختاري الموظفة</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>{e.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          className="h-10 px-6 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-bold shadow-sm disabled:opacity-60 transition-colors"
          disabled={isPending || ((settings.useBetweenShift ?? false) && !settings.betweenShiftEmployeeId)}
        >
          {isPending ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
        </button>
        {status && <span className={`text-sm ${status.startsWith('✅') ? 'text-green-700' : 'text-red-600'}`}>{status}</span>}
      </div>
    </form>
  );
}
