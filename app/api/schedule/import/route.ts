import { NextRequest, NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import supabaseServer from '@/app/lib/supabaseServer';
import { generateSchedule, classifySymbol } from '@/app/lib/scheduler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const file = form.get('file');
    const autoNext = String(form.get('autoGenerateNext') ?? 'false').toLowerCase() === 'true';
    // v2: mode=preview → يقرأ ويقارن بدون حفظ · mode=commit (الافتراضي) → يحفظ ويعتمد
    const mode = String(form.get('mode') ?? 'commit');
    
    // استخدام السنة والشهر من الإعدادات إذا تم إرسالها
    const settingsYear = form.get('year') ? Number(form.get('year')) : undefined;
    const settingsMonth = form.get('month') ? Number(form.get('month')) : undefined;

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'file is required' }, { status: 400 });
    }

    // Read workbook
    const ab = await file.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    const buf = Buffer.from(new Uint8Array(ab));
    await wb.xlsx.load(buf as any);
    const ws = wb.worksheets[0];
    if (!ws) return NextResponse.json({ error: 'No worksheet found' }, { status: 400 });

    // استخدام السنة والشهر من الإعدادات أولاً، وإلا من الملف
    let year: number | undefined = settingsYear;
    let month: number | undefined = settingsMonth;
    
    console.log(`[IMPORT] Initial values from form: year=${year}, month=${month}`);
    
    // إذا لم يتم إرسال السنة/الشهر، حاول قراءتها من اسم الـ Sheet
    if (!year || !month) {
      console.log(`[IMPORT] Trying to extract from sheet name: "${ws.name}"`);
      const m = /CALL\s*CENTER\s*(\d{4})[-\/](\d{1,2})/i.exec(ws.name);
      if (m) {
        console.log(`[IMPORT] Sheet name match: year=${m[1]}, month=${m[2]}`);
        if (!year) year = Number(m[1]);
        if (!month) month = Number(m[2]);
      } else {
        console.log(`[IMPORT] No sheet name match found`);
      }
    }
    
    // إذا لم نجد، حاول البحث في الخلايا
    if (!year || !month) {
      console.log(`[IMPORT] Searching in cells...`);
      outer: for (let r = 1; r <= Math.min(ws.rowCount, 25); r++) {
        const row = ws.getRow(r);
        for (let c = 1; c <= Math.min(ws.columnCount, 40); c++) {
          const v = row.getCell(c).value as any;
          if (typeof v === 'number' && v >= 1 && v <= 12 && !month) {
            month = v;
            console.log(`[IMPORT] Found month in cell [${r},${c}]: ${month}`);
          }
          if (typeof v === 'number' && v >= 2000 && v <= 2100 && !year) {
            year = v;
            console.log(`[IMPORT] Found year in cell [${r},${c}]: ${year}`);
          }
          if (year && month) break outer;
        }
      }
    }
    if (!year || !month) return NextResponse.json({ error: 'Could not detect year/month' }, { status: 400 });

    // لوج لتشخيص مشكلة الشهر
    console.log(`[IMPORT] Detected: year=${year}, month=${month}`);
    console.log(`[IMPORT] Sheet name: "${ws.name}"`);

    const sb = supabaseServer();
    // Ensure month row
    const { data: monthRow, error: mErr } = await sb
      .from('months')
      .upsert({ year, month }, { onConflict: 'year,month' })
      .select('id')
      .single();
    if (mErr) throw mErr;

    // Load employees (id, code, name)
    const { data: emps, error: eErr } = await sb
      .from('employees')
      .select('id, code, name');
    if (eErr) throw eErr;
    const byCode = new Map<string, string>();
    const byName = new Map<string, string>();
    const norm = (s: any) => String(s ?? '')
      .replace(/[\u200E\u200F\u202A-\u202E]/g, '') // strip RTL/LTR markers
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    for (const e of emps ?? []) {
      const codeStr = e.code != null ? String(e.code).trim() : '';
      if (codeStr) byCode.set(codeStr, String(e.id));
      if ((e as any).name) byName.set(norm((e as any).name), String(e.id));
    }
    
    // لوج للتشخيص: عرض كل الموظفات في قاعدة البيانات
    console.log(`[IMPORT] عدد الموظفات في DB: ${emps?.length || 0}`);
    console.log(`[IMPORT] الموظفات:`, (emps || []).map(e => `${(e as any).name}(id:${e.id}, code:${e.code})`).join(', '));
    console.log(`[IMPORT] byCode:`, Array.from(byCode.entries()).join(', '));
    console.log(`[IMPORT] byName:`, Array.from(byName.entries()).join(', '));

    // Determine month days
    const daysInMonth = new Date(year, month, 0).getDate();

    // ═══════════════════════════════════════════════════════════════════════
    // البحث عن صف العناوين (NAME/ID) ثم البدء من الصف التالي
    // ═══════════════════════════════════════════════════════════════════════
    let headerRow = -1;
    const nameCol = 1;  // العمود A = الاسم
    const idCol = 2;    // العمود B = ID
    const firstDayCol = 3; // العمود C = أول يوم
    
    // البحث عن صف العناوين (يحتوي على NAME أو DAYS أو ID)
    for (let r = 1; r <= Math.min(ws.rowCount, 15); r++) {
      const row = ws.getRow(r);
      for (let c = 1; c <= Math.min(ws.columnCount, 5); c++) {
        const v = String(row.getCell(c).value ?? '').toLowerCase();
        if (v.includes('name') || v.includes('days') || v === 'id') {
          headerRow = r;
          console.log(`[IMPORT] Found header row at ${r}, cell value: "${v}"`);
          break;
        }
      }
      if (headerRow > 0) break;
    }
    
    // إذا لم نجد صف العناوين، نفترض أنه الصف 7
    if (headerRow < 0) headerRow = 7;
    
    const firstDataRow = headerRow + 1;
    console.log(`[IMPORT] Header row: ${headerRow}, First data row: ${firstDataRow}, Name col: ${nameCol}, ID col: ${idCol}`);
    
    // ═══════════════════════════════════════════════════════════════════════
    // قراءة البيانات من الصفوف
    // ═══════════════════════════════════════════════════════════════════════
    const rows: { employee_id: string; date: string; symbol: string; code: string }[] = [];
    let importedEmployees = 0;
    
    const skippedRows: string[] = [];
    
    console.log(`[IMPORT] عدد الصفوف في Excel: ${ws.rowCount}`);
    
    for (let r = firstDataRow; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      
      // قراءة الاسم والكود
      const nameVal = row.getCell(nameCol).value;
      const codeVal = row.getCell(idCol).value;
      
      // لوج لكل صف
      console.log(`[IMPORT] Row ${r}: name="${nameVal}", code="${codeVal}"`);
      
      // تخطي الصفوف الفارغة
      if (!nameVal && !codeVal) {
        console.log(`[IMPORT] Row ${r}: SKIPPED (فارغ)`);
        continue;
      }
      
      // تحويل الكود لنص
      const codeStr = typeof codeVal === 'number' ? String(codeVal) : String(codeVal || '').trim();
      const nameStr = norm(nameVal);
      
      // محاولات متعددة للبحث عن الموظفة (الاسم أولاً لأنه أكثر موثوقية)
      let empId: string | undefined = undefined;
      
      // 1. البحث بالاسم الكامل (أولوية قصوى)
      if (!empId && nameStr) {
        empId = byName.get(nameStr);
        if (empId) console.log(`[IMPORT] Row ${r}: Found by name "${nameStr}" -> ${empId}`);
      }
      
      // 2. البحث بالاسم الجزئي
      if (!empId && nameStr.length >= 4) { // جزئي: بس لنص كافي عشان ما يطابق غلط
        for (const [name, id] of byName.entries()) {
          if (name.includes(nameStr) || nameStr.includes(name)) {
            empId = id;
            console.log(`[IMPORT] Row ${r}: Found by partial name "${nameStr}" -> "${name}" -> ${empId}`);
            break;
          }
        }
      }
      
      // 3. البحث بالكود في العمود B
      if (!empId && codeStr) {
        empId = byCode.get(codeStr);
        if (empId) console.log(`[IMPORT] Row ${r}: Found by code B "${codeStr}" -> ${empId}`);
      }
      
      // 4. البحث بالكود في العمود A (قد يكون الكود في عمود الاسم)
      if (!empId && nameVal) {
        const nameAsCode = String(nameVal).trim();
        empId = byCode.get(nameAsCode);
        if (empId) console.log(`[IMPORT] Row ${r}: Found by code A "${nameAsCode}" -> ${empId}`);
      }
      
      // 5. البحث بالـ ID الرقمي مباشرة (إذا كان الكود هو نفس الـ ID)
      if (!empId && codeStr) {
        const foundEmp = (emps || []).find(e => String(e.id) === codeStr);
        if (foundEmp) {
          empId = String(foundEmp.id);
          console.log(`[IMPORT] Row ${r}: Found by direct ID "${codeStr}" -> ${empId}`);
        }
      }
      
      // تسجيل الصفوف التي لم يتم التعرف عليها
      if (!empId) {
        console.log(`[IMPORT] ⚠️ Row ${r} NOT MATCHED: name="${nameVal}" (normalized: "${nameStr}"), code="${codeStr}"`);
        // نبلّغ بس عن الصفوف اللي فيها ID (موظفة فعلاً)، مو العناوين مثل NAME أو رئيس القسم
        if (codeStr && /^\d+$/.test(codeStr)) skippedRows.push(`Row ${r}: name="${nameVal}", code="${codeStr}"`);
        continue;
      }
      
      console.log(`[IMPORT] ✅ Row ${r} MATCHED: name="${nameVal}" -> empId=${empId}`);
      
      if (rows.some(x => x.employee_id === empId)) continue; // نفس الموظفة مرتين: نعتمد أول صف
      importedEmployees++;
      
      // قراءة الشفتات لكل يوم
      for (let d = 1; d <= daysInMonth; d++) {
        const c = firstDayCol + d - 1;
        // v2: نقرأ النص الظاهر (يتعامل مع الصيغ والنص المنسّق) ونوحّد الحروف الكبيرة (o → O)
        const symbol = String(row.getCell(c).text ?? '').trim().toUpperCase();
        
        const date = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        rows.push({ employee_id: empId, date, symbol, code: symbol });
      }
    }
    
    console.log(`[IMPORT] Found ${importedEmployees} employees, ${rows.length} assignments`);
    if (skippedRows.length > 0) {
      console.log(`[IMPORT] Skipped rows (not matched): ${skippedRows.join(', ')}`);
    }

    const uniqueRows = rows;
    if (uniqueRows.length === 0) {
      return NextResponse.json({ error: 'ما لقيت ولا موظفة من الملف في النظام. تأكدي إن الأسماء أو الـ ID مطابقة لصفحة الموظفات' }, { status: 400 });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // v2: مقارنة الملف بالجدول المحفوظ حالياً في النظام لنفس الشهر
    // ═══════════════════════════════════════════════════════════════════════
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    const monthStartISO = `${ym}-01`;
    const monthEndISO = `${ym}-${String(daysInMonth).padStart(2, '0')}`;
    const { data: existing, error: exErr } = await sb
      .from('assignments')
      .select('employee_id, date, symbol')
      .gte('date', monthStartISO)
      .lte('date', monthEndISO);
    if (exErr) throw exErr;
    const current = new Map<string, string>();
    for (const a of existing ?? []) current.set(`${a.employee_id}|${a.date}`, String(a.symbol ?? '').toUpperCase());
    const hadSchedule = current.size > 0;

    const nameOf = new Map((emps ?? []).map((e: any) => [String(e.id), e.name ?? String(e.id)]));
    const changes: { employee_id: string; name: string; date: string; from: string; to: string }[] = [];
    for (const r of uniqueRows) {
      const k = `${r.employee_id}|${r.date}`;
      const from = current.get(k) ?? '';
      if (from !== r.symbol) changes.push({ employee_id: r.employee_id, name: nameOf.get(r.employee_id) ?? r.employee_id, date: r.date, from, to: r.symbol });
    }
    const importedIds = new Set(uniqueRows.map(r => r.employee_id));
    const missingEmployees = (emps ?? []).filter((e: any) => !importedIds.has(String(e.id))).map((e: any) => e.name ?? String(e.id));

    if (mode === 'preview') {
      const byEmp = new Map<string, number>();
      for (const c of changes) byEmp.set(c.name, (byEmp.get(c.name) ?? 0) + 1);
      return NextResponse.json({
        ok: true,
        preview: true,
        year,
        month,
        employees: importedEmployees,
        cells: uniqueRows.length,
        hadSchedule,
        changedCount: changes.length,
        changesByEmployee: [...byEmp.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
        sampleChanges: changes.slice(0, 12).map(c => ({ name: c.name, day: Number(c.date.slice(8)), from: c.from, to: c.to })),
        skippedRows: skippedRows.length,
        skippedNames: skippedRows.map(s => (/name="([^"]*)"/.exec(s)?.[1] || s)).filter(n => n && n !== 'null').slice(0, 10),
        missingEmployees,
      });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // COMMIT: نحفظ جدول الملف كمعتمد
    // - نستبدل خانات الموظفات اللي في الملف بس (اللي مو في الملف يظل جدولهن)
    // - التعديلات تنسجل في تقرير التعديلات وتنقفل (إعادة التوليد تحترمها)
    // - توليد الشهر الجاي يقرأ هذا الجدول (استمرارية الشفتات والإجازات)
    // ═══════════════════════════════════════════════════════════════════════
    const BATCH = 500;
    for (let i = 0; i < uniqueRows.length; i += BATCH) {
      const chunk = uniqueRows.slice(i, i + BATCH).map((r) => ({ ...r, month_id: monthRow.id }));
      const { error: insErr } = await sb
        .from('assignments')
        .upsert(chunk as any, { onConflict: 'employee_id,date' });
      if (insErr) throw insErr;
    }

    if (hadSchedule && changes.length > 0) {
      const lockKey = `locks:${ym}`;
      const logKey = `editlog:${ym}`;
      const { data: metaRows } = await sb.from('settings').select('key, value').in('key', [lockKey, logKey]);
      const meta = Object.fromEntries((metaRows ?? []).map((m: any) => [m.key, m.value]));
      let locks: string[] = [];
      let log: Record<string, { from: string; to: string }> = {};
      try { locks = JSON.parse(meta[lockKey] ?? '[]'); } catch {}
      try { log = JSON.parse(meta[logKey] ?? '{}'); } catch {}
      const lockSet = new Set(locks);
      for (const c of changes) {
        const k = `${c.employee_id}|${c.date}`;
        const from = log[k]?.from ?? c.from; // نحتفظ بقيمة النظام الأصلية
        if (from === c.to) delete log[k]; else log[k] = { from, to: c.to };
        if (c.to) lockSet.add(k); else lockSet.delete(k);
      }
      const { error: metaErr } = await (sb as any).from('settings').upsert([
        { key: lockKey, value: JSON.stringify([...lockSet]) },
        { key: logKey, value: JSON.stringify(log) },
      ], { onConflict: 'key' });
      if (metaErr) throw metaErr;
    }

    // استخراج كل التواريخ المقروءة وترتيبها
    const allDates = Array.from(new Set(rows.map(r => r.date))).sort();
    const lastWeekDates = allDates.slice(-7);

    // lastWeekShifts: empId -> "Morning" | "Evening" فقط من آخر 7 تواريخ
    const lastWeekShifts: Record<string, 'Morning' | 'Evening'> = {};
    for (const emp of emps ?? []) {
      const empId = String(emp.id);
      for (let i = lastWeekDates.length - 1; i >= 0; i--) {
        const d = lastWeekDates[i];
        const row = rows.find(r => r.employee_id === empId && r.date === d);
        if (!row) continue;
        const cls = classifySymbol(row.symbol);
        if (cls) {
          lastWeekShifts[empId] = cls;
          break;
        }
      }
    }
    console.log("lastWeekDates", lastWeekDates);
    console.log("lastWeekShifts", lastWeekShifts);

    // استخراج weekStartDay من الإعدادات (أو الافتراضي 6)
    const settingsData = await sb.from('settings').select('key, value');
    let weekStartDay = 6;
    if (settingsData.data) {
      for (const s of settingsData.data) {
        if (s.key === 'weekStartDay') weekStartDay = Number(s.value);
      }
    }

    // Optionally auto-generate next month
    let nextGen: any = undefined;
    if (autoNext) {
      let nextYear = year;
      let nextMonth = month + 1;
      if (nextMonth > 12) { nextMonth = 1; nextYear += 1; }
      nextGen = await generateSchedule({ year: nextYear, month: nextMonth, lastWeekShifts, weekStartDay });
    }

    // طباعة تشخيصية: أول 10 صفوف من جدول assignments بعد الاستيراد
    const checkAssignments = await sb
      .from('assignments')
      .select('*')
      .eq('month_id', monthRow.id)
      .order('employee_id', { ascending: true })
      .order('date', { ascending: true })
      .limit(10);
    console.log('DB assignments sample:', checkAssignments.data);

    return NextResponse.json({ 
      ok: true, 
      imported: uniqueRows.length, 
      employees: importedEmployees,
      changedCount: changes.length,
      hadSchedule,
      year, 
      month, 
      nextGenerated: !!nextGen 
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message ?? 'Import failed' }, { status: 500 });
  }
}
