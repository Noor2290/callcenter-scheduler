import { NextRequest, NextResponse } from 'next/server';
import { generateSchedule, classifySymbol } from '@/app/lib/scheduler';
import { withReadCache } from '@/app/lib/readCache';
import supabaseServer from '@/app/lib/supabaseServer';
import { format } from 'date-fns';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/schedule/generate - Enterprise Clean System
 * 
 * Body:
 * - year: number (required)
 * - month: number (required)
 * - preview: boolean (optional, default: true) - إذا true لا يحفظ في DB
 * - seed: number (optional) - seed للتنويع الذكي
 * - firstWeekShifts: object (optional) - شفتات أول أسبوع للاستمرارية
 * - lastWeekShifts: object (optional) - شفتات آخر أسبوع للاستمرارية
 * - lockedCells: [{employee_id, date, symbol}] (optional) - خلايا مقفلة لا يغيّرها التوليد
 */
export async function POST(req: NextRequest) {
  try {
    const started = Date.now();
    const sb = supabaseServer();

    let body: any = {};
    try {
      body = await req.json();
    } catch {}

    const finalYear = body.year;
    const finalMonth = body.month;
    const preview = body.preview ?? true;  // افتراضياً preview mode
    const seed = body.seed ?? Date.now();  // seed عشوائي جديد كل مرة

    if (!finalYear || !finalMonth) {
      return NextResponse.json({ error: 'Request body must include year and month' }, { status: 400 });
    }

    // ═══════════════════════════════════════════════════════════════════
    // جلب lastWeekShifts من الشهر السابق لضمان استمرار الشفت عبر حدود الشهر
    // ═══════════════════════════════════════════════════════════════════
    let prevYear = Number(finalYear);
    let prevMonth = Number(finalMonth) - 1;
    if (prevMonth < 1) { prevMonth = 12; prevYear -= 1; }

    // جلب سجل الشهر السابق
    console.log(`[generate] Looking for previous month: ${prevYear}-${prevMonth}`);
    const { data: prevMonthRow, error: prevMonthErr } = await sb
      .from('months')
      .select('id')
      .eq('year', prevYear)
      .eq('month', prevMonth)
      .single();

    console.log(`[generate] prevMonthRow:`, prevMonthRow, 'error:', prevMonthErr?.message);

    // ═══════════════════════════════════════════════════════════════════
    // استقبال شفتات أول وآخر أسبوع من الواجهة (للحفاظ على الأسابيع المشتركة)
    // ═══════════════════════════════════════════════════════════════════
    const firstWeekShifts: Record<string, 'Morning' | 'Evening'> | undefined = body.firstWeekShifts;
    const lastWeekShifts: Record<string, 'Morning' | 'Evening'> | undefined = body.lastWeekShifts;
    
    console.log(`[generate] body.firstWeekShifts:`, firstWeekShifts ? Object.keys(firstWeekShifts).length + ' employees' : 'undefined');
    console.log(`[generate] body.lastWeekShifts:`, lastWeekShifts ? Object.keys(lastWeekShifts).length + ' employees' : 'undefined');

    // ═══════════════════════════════════════════════════════════════════
    // 🔒 HARD RULE: استمرارية الشفت عبر نهاية الشهر
    // دائماً نجلب الشهر السابق من DB كمصدر موثوق مستقل عن الـ UI
    // ═══════════════════════════════════════════════════════════════════
    let prevMonthLastWeekShifts: Record<string, 'Morning' | 'Evening'> | undefined = undefined;

    if (prevMonthRow) {
      const { data: prevAssignments } = await sb
        .from('assignments')
        .select('employee_id, date, symbol')
        .eq('month_id', prevMonthRow.id)
        .order('date', { ascending: true });

      if (prevAssignments && prevAssignments.length > 0) {
        const allPrevDates = Array.from(new Set(prevAssignments.map((a: {date: string}) => a.date))).sort() as string[];
        
        // إيجاد أسبوع العمل الأخير الفعلي (السبت → الخميس)
        // نبحث عن آخر سبت قبل أو في آخر يوم من الشهر السابق
        const lastDateStr = allPrevDates[allPrevDates.length - 1];
        const lastDate = new Date(lastDateStr);
        const lastWeekStartDate = new Date(lastDate);
        while (lastWeekStartDate.getDay() !== 6) { // 6 = Saturday
          lastWeekStartDate.setDate(lastWeekStartDate.getDate() - 1);
        }
        const lastWeekStartISO = format(lastWeekStartDate, 'yyyy-MM-dd');
        const lastWorkWeekDates = allPrevDates.filter(d => d >= lastWeekStartISO);

        const { data: emps } = await sb.from('employees').select('id');
        prevMonthLastWeekShifts = {};
        for (const emp of emps ?? []) {
          const empId = String(emp.id);
          for (let i = lastWorkWeekDates.length - 1; i >= 0; i--) {
            const d = lastWorkWeekDates[i];
            const row = prevAssignments.find((r: {employee_id: string; date: string; symbol: string}) => 
              String(r.employee_id) === empId && r.date === d
            );
            if (!row) continue;
            // v2: نفس تصنيف الجدول (MA3 وشفتات البين ما تحدد صباح/مساء)
            const cls = classifySymbol(row.symbol);
            if (cls) {
              prevMonthLastWeekShifts[empId] = cls; break;
            }
          }
        }
        console.log(`[generate] 🔒 prevMonthLastWeekShifts from ${prevYear}-${prevMonth}:`, Object.keys(prevMonthLastWeekShifts).length, 'employees');
        console.log(`[generate] lastWorkWeekDates (${lastWeekStartISO} onwards):`, lastWorkWeekDates);
        console.log(`[generate] Sample:`, Object.entries(prevMonthLastWeekShifts).slice(0, 5));
      }
    }

    // جلب weekStartDay من الإعدادات
    const { data: settingsData } = await sb.from('settings').select('key, value');
    let weekStartDay = 6; // السبت افتراضياً
    if (settingsData) {
      for (const s of settingsData) {
        if (s.key === 'weekStartDay') weekStartDay = Number(s.value);
      }
    }

    console.log(`[generate] Calling generateSchedule with:`);
    console.log(`  - year: ${finalYear}, month: ${finalMonth}`);
    console.log(`  - firstWeekShifts: ${firstWeekShifts ? Object.keys(firstWeekShifts).length + ' employees' : 'undefined'}`);
    console.log(`  - lastWeekShifts: ${lastWeekShifts ? Object.keys(lastWeekShifts).length + ' employees' : 'undefined'}`);
    console.log(`  - prevMonthLastWeekShifts: ${prevMonthLastWeekShifts ? Object.keys(prevMonthLastWeekShifts).length + ' employees' : 'undefined'}`);
    console.log(`  - weekStartDay: ${weekStartDay}`);
    
    // v2: كل المحاولات تقرأ من قاعدة البيانات مرة وحدة بس
    const cachedClient = withReadCache(sb as any, { idempotentUpserts: ['months'] });
    const runOnce = (seedValue: number) => generateSchedule({
      client: preview ? cachedClient : undefined,
      year: Number(finalYear),
      month: Number(finalMonth),
      preview,
      seed: seedValue,
      firstWeekShifts,           // شفتات أول أسبوع (لحفظ التوزيع عند إعادة التوليد)
      lastWeekShifts,            // شفتات آخر أسبوع (لحفظ التوزيع عند إعادة التوليد)
      prevMonthLastWeekShifts,   // 🔒 HARD RULE: شفتات الشهر السابق (مصدر مستقل من DB)
      weekStartDay,
      // 🔒 خلايا مقفلة من الواجهة (النظام يرتب الباقي حولها)
      lockedCells: Array.isArray(body.lockedCells) ? body.lockedCells : undefined
    });

    // ═══════════════════════════════════════════════════════════════════
    // v2: "توليد جدول جديد" يجرّب عدة جداول ويختار أفضلها
    // - يستبعد أي جدول طلع قبل في نفس الجلسة (avoidHashes)
    // - يستبعد اللي يشبه المعروض حالياً بأكثر من 70% (current)
    // - من الباقي ياخذ اللي فيه أقل نقص تغطية، وعند التساوي الأكثر اختلافاً
    // (فقط للمعاينة؛ الحفظ المباشر يولّد مرة وحدة)
    // ═══════════════════════════════════════════════════════════════════
    const current: Record<string, string> | undefined =
      body.current && typeof body.current === 'object' ? body.current : undefined;
    const avoidHashes = new Set<string>(Array.isArray(body.avoidHashes) ? body.avoidHashes.map(String) : []);
    const ATTEMPTS = preview && (current || avoidHashes.size) ? 6 : 1;
    const MIN_DIFF = 30; // %

    const hashOf = (rows: { employee_id: string; date: string; symbol: string }[]) => {
      const str = rows.map(r => `${r.employee_id}|${r.date}|${r.symbol}`).sort().join(';');
      let h = 5381;
      for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
      return (h >>> 0).toString(36);
    };
    const diffPct = (rows: { employee_id: string; date: string; symbol: string }[]) => {
      if (!current) return 100;
      let n = 0, d = 0;
      for (const r of rows) {
        const k = `${r.employee_id}|${r.date}`;
        if (!(k in current)) continue;
        if (new Date(r.date + 'T12:00:00').getDay() === 5) continue; // الجمعة ثابتة
        n++;
        if ((current[k] || '').toUpperCase() !== String(r.symbol).toUpperCase()) d++;
      }
      return n ? Math.round((100 * d) / n) : 100;
    };

    let best: any = null;
    let bestScore: [number, number, number] | null = null; // [مكرر/مشابه؟, النقص, -الاختلاف]
    for (let i = 0; i < ATTEMPTS; i++) {
      const candSeed = Number(seed) + i * 104729;
      const cand: any = await runOnce(candSeed);
      const rows = cand?.assignments ?? [];
      const hash = hashOf(rows);
      const diff = diffPct(rows);
      const rejected = avoidHashes.has(hash) || diff < MIN_DIFF ? 1 : 0;
      const shortfall = Number(cand?.debug?.shortfall ?? 0);
      const score: [number, number, number] = [rejected, shortfall, -diff];
      if (!bestScore || score[0] < bestScore[0] || (score[0] === bestScore[0] && (score[1] < bestScore[1] || (score[1] === bestScore[1] && score[2] < bestScore[2])))) {
        best = { ...cand, variation: { hash, diffPercent: diff, attempts: ATTEMPTS, shortfall, repeated: avoidHashes.has(hash) } };
        bestScore = score;
      }
    }
    const result = best;

    const durationMs = Date.now() - started;
    return NextResponse.json({ ...(result ?? {}), durationMs });
  } catch (e: any) {
    const isTimeout = /timeout/i.test(String(e?.message || ''));
    const status = isTimeout ? 504 : 500;
    return NextResponse.json({ error: e.message ?? 'Unknown error' }, { status });
  }
}
