import { NextResponse } from 'next/server';
import supabaseServer from '@/app/lib/supabaseServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * تقرير التعديلات اليدوية لكل الأشهر (للمبرمجة):
 * أي تعديل يتكرر كثير = قاعدة ناقصة في النظام
 */
export async function GET() {
  try {
    const sb = supabaseServer();
    const { data, error } = await sb.from('settings').select('key, value').like('key', 'editlog:%');
    if (error) throw error;

    const { data: emps } = await sb.from('employees').select('id, name');
    const nameOf = new Map((emps ?? []).map((e: { id: string; name: string | null }) => [String(e.id), e.name ?? String(e.id)]));

    const months: { month: string; edits: number }[] = [];
    const byChange = new Map<string, number>();     // "EA1 → E4"
    const byEmployee = new Map<string, number>();
    const byEmpChange = new Map<string, number>();  // "Rawabi: EA1 → BT1"

    for (const row of data ?? []) {
      let log: Record<string, { from: string; to: string }> = {};
      try { log = JSON.parse(row.value ?? '{}'); } catch { continue; }
      const entries = Object.entries(log);
      months.push({ month: row.key.replace('editlog:', ''), edits: entries.length });
      for (const [k, v] of entries) {
        const empId = k.split('|')[0];
        const name = nameOf.get(empId) ?? empId;
        const change = `${v.from || '—'} → ${v.to || '—'}`;
        byChange.set(change, (byChange.get(change) ?? 0) + 1);
        byEmployee.set(name, (byEmployee.get(name) ?? 0) + 1);
        byEmpChange.set(`${name}: ${change}`, (byEmpChange.get(`${name}: ${change}`) ?? 0) + 1);
      }
    }
    const top = (m: Map<string, number>, n = 15) =>
      [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([label, count]) => ({ label, count }));

    return NextResponse.json({
      months: months.sort((a, b) => a.month.localeCompare(b.month)),
      topChanges: top(byChange),
      topEmployees: top(byEmployee),
      topEmployeeChanges: top(byEmpChange),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? 'Unknown error' }, { status: 500 });
  }
}
