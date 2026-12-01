import { NextRequest, NextResponse } from 'next/server';
import supabaseServer from '@/app/lib/supabaseServer';
import { listBackups, restoreBackup } from '@/app/lib/backups';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ year: string; month: string }> };

/** قائمة النسخ الاحتياطية للشهر (الأحدث أول) */
export async function GET(_req: NextRequest, context: Ctx) {
  try {
    const { year, month } = await context.params;
    const items = await listBackups(supabaseServer() as any, Number(year), Number(month));
    return NextResponse.json({ items });
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? 'Unknown error' }, { status: 500 });
  }
}

/** استرجاع نسخة: { index } */
export async function POST(req: NextRequest, context: Ctx) {
  try {
    const { year, month } = await context.params;
    const { index } = await req.json();
    if (typeof index !== 'number') return NextResponse.json({ error: 'index required' }, { status: 400 });
    const result = await restoreBackup(supabaseServer() as any, Number(year), Number(month), index);
    return NextResponse.json({ ok: true, ...result });
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? 'Unknown error' }, { status: 500 });
  }
}
