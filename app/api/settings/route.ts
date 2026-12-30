import { NextRequest, NextResponse } from 'next/server';
import supabaseServer from '@/app/lib/supabaseServer';
import { sanitizeWeekday, sanitizeOverrides } from '@/app/lib/coverage';

// Persist settings as key/value text rows in `settings` table.
// Known keys (new): year, month, coverageMorning, coverageEvening, useBetweenShift, betweenShiftEmployeeId, saturdayOffEmployeeId
// Legacy keys (still read): useBetween, betweenEmployeeId

function rowsToObject(rows: { key: string; value: string | null }[]) {
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value ?? '';
  return map;
}

function normalizeOut(map: Record<string, string>) {
  const useBetweenShift = (map.useBetweenShift ?? map.useBetween) ? ((map.useBetweenShift ?? map.useBetween) === 'true') : false;
  const betweenShiftEmployeeId = (map.betweenShiftEmployeeId ?? map.betweenEmployeeId) || undefined;
  // v2: أكثر من موظفة بين (والقديم = أول وحدة، للتوافق)
  let betweenShiftEmployeeIds: string[] = [];
  try { const arr = JSON.parse(map.betweenShiftEmployeeIds || '[]'); if (Array.isArray(arr)) betweenShiftEmployeeIds = arr.map(String).filter(Boolean); } catch {}
  if (betweenShiftEmployeeIds.length === 0 && betweenShiftEmployeeId) betweenShiftEmployeeIds = [betweenShiftEmployeeId];
  return {
    year: map.year ? Number(map.year) : undefined,
    month: map.month ? Number(map.month) : undefined,
    coverageMorning: map.coverageMorning ? Number(map.coverageMorning) : undefined,
    coverageEvening: map.coverageEvening ? Number(map.coverageEvening) : undefined,
    useBetweenShift,
    betweenShiftEmployeeId,
    betweenShiftEmployeeIds,
    saturdayOffEmployeeId: map.saturdayOffEmployeeId || undefined,
    // v2: تغطية لكل يوم + فترات استثنائية
    coverageByWeekday: sanitizeWeekday(map.coverageByWeekday),
    coverageOverrides: sanitizeOverrides(map.coverageOverrides),
  };
}

export async function GET() {
  try {
    const supabase = supabaseServer();
    const { data, error } = await supabase.from('settings').select('key,value');
    if (error) throw error;
    const map = rowsToObject(data ?? []);
    return NextResponse.json(normalizeOut(map));
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    // Accept partial updates; only provided keys will be upserted.
    const entries: [string, string][] = [];

    // Accept new keys primarily
    const newKeys = ['year','month','coverageMorning','coverageEvening','useBetweenShift','betweenShiftEmployeeId','saturdayOffEmployeeId'] as const;
    for (const k of newKeys) {
      if (k in body) {
        const v = body[k as keyof typeof body];
        if (v === undefined || v === null || v === '') continue;
        entries.push([k, String(v)]);
      }
    }
    // v2: أكثر من موظفة بين — ونحدّث القديم بأول وحدة (للتوافق مع النسخ القديمة)
    if (Array.isArray(body.betweenShiftEmployeeIds)) {
      const ids = [...new Set(body.betweenShiftEmployeeIds.map(String).filter(Boolean))];
      entries.push(['betweenShiftEmployeeIds', JSON.stringify(ids)]);
      if (ids[0]) entries.push(['betweenShiftEmployeeId', ids[0] as string]);
    }

    // v2: تغطية لكل يوم + فترات استثنائية (JSON، والفاضي مسموح عشان تنمسح)
    if ('coverageByWeekday' in body) entries.push(['coverageByWeekday', JSON.stringify(sanitizeWeekday(body.coverageByWeekday))]);
    if ('coverageOverrides' in body) entries.push(['coverageOverrides', JSON.stringify(sanitizeOverrides(body.coverageOverrides))]);

    // Also accept legacy keys if provided (for older clients)
    const legacyKeys = ['useBetween','betweenEmployeeId'] as const;
    for (const k of legacyKeys) {
      if (k in body) {
        const v = body[k as keyof typeof body];
        if (v === undefined || v === null || v === '') continue;
        entries.push([k, String(v)]);
      }
    }

    if (entries.length === 0) {
      return NextResponse.json({ ok: true });
    }

    const supabase = supabaseServer();
    const rows = entries.map(([key, value]) => ({ key, value }));
    const { error } = await supabase.from('settings').upsert(rows, { onConflict: 'key' });
    if (error) throw error;

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? 'Unknown error' }, { status: 500 });
  }
}
