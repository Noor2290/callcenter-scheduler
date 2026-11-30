import { NextRequest, NextResponse } from 'next/server';
import supabaseServer from '@/app/lib/supabaseServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * بيانات إضافية للجدول الشهري (v2) — تنحفظ في جدول settings كـ JSON
 * بدون أي تغيير في قاعدة البيانات:
 *   locks:YYYY-MM    → ["empId|yyyy-MM-dd", ...]   الخلايا المقفلة
 *   editlog:YYYY-MM  → { "empId|date": { from, to } } التعديلات اليدوية مقارنة بما ولّده النظام
 */
type EditLog = Record<string, { from: string; to: string }>;

function keys(year: number, month: number) {
  const ym = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  return { locks: `locks:${ym}`, editlog: `editlog:${ym}` };
}

function parseJSON<T>(v: string | null | undefined, fallback: T): T {
  if (!v) return fallback;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}

export async function GET(_req: NextRequest, context: { params: Promise<{ year: string; month: string }> }) {
  try {
    const { year, month } = await context.params;
    const k = keys(Number(year), Number(month));
    const sb = supabaseServer();
    const { data, error } = await sb.from('settings').select('key, value').in('key', [k.locks, k.editlog]);
    if (error) throw error;
    const map = Object.fromEntries((data ?? []).map((r: { key: string; value: string | null }) => [r.key, r.value]));
    return NextResponse.json({
      locks: parseJSON<string[]>(map[k.locks], []),
      editLog: parseJSON<EditLog>(map[k.editlog], {}),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, context: { params: Promise<{ year: string; month: string }> }) {
  try {
    const { year, month } = await context.params;
    const k = keys(Number(year), Number(month));
    const body = await req.json();
    const rows: { key: string; value: string }[] = [];
    if (Array.isArray(body.locks)) rows.push({ key: k.locks, value: JSON.stringify(body.locks) });
    if (body.editLog && typeof body.editLog === 'object') rows.push({ key: k.editlog, value: JSON.stringify(body.editLog) });
    if (rows.length === 0) return NextResponse.json({ ok: true });
    const sb = supabaseServer();
    const { error } = await (sb as any).from('settings').upsert(rows, { onConflict: 'key' });
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? 'Unknown error' }, { status: 500 });
  }
}
