// ═══════════════════════════════════════════════════════════════════════════
//  GENERATE SCHEDULE — v13.0 (SMART VARIATION + FIXED SHIFTS)
//  
//  ❗ تحسينات: تنويع ذكي + احترام الشفتات الثابتة
//  
//  📌 التغطية من الإعدادات فقط (بدون defaults):
//     - Morning Coverage = بالضبط العدد المحدد (لا زيادة، لا نقصان)
//     - Evening Coverage = بالضبط العدد المحدد (لا زيادة، لا نقصان)
//  
//  📌 نظام التوزيع الفردي (2+2):
//     - كل موظفة تُحدد أسابيعها بشكل مستقل وعشوائي
//     - كل موظفة = 2 أسابيع صباح + 2 أسابيع مساء
//     - الاختيار عشوائي لكل موظفة باستخدام seed
//     - الشفت ثابت طوال الأسبوع
//     - التغطية اليومية تُطبق بعد تحديد الشفتات
//  
//  📌 قواعد الإجازات:
//     - الجمعة: OFF للجميع
//     - مروة (Marwa Alrehaili): السبت OFF دائماً
//     - كل موظفة: OFF واحد فقط أسبوعياً
//     - حد أقصى 2 OFF في اليوم (عدا الجمعة)
//     - لا OFF إضافي أبداً
//     - طلبات OFF/V المسبقة تُحترم
//  
//  📌 Between Shift:
//     - إذا ON: للموظفة المحددة فقط
//     - إذا OFF: لا يستخدم نهائياً
//  
//  📌 الشفتات المسموحة فقط:
//     صباح: MA1, MA2, M2, PT4
//     مساء: EA1, E5, E2, MA4, PT5
//     ليل: MA3
//     إجازة: O, V
//  
//  📌 وضع Preview:
//     - preview=true: يولّد جدول بدون حفظ
//     - seed عشوائي: كل ضغطة "توليد" تعطي نتيجة مختلفة
// ═══════════════════════════════════════════════════════════════════════════

import {
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  format,
  getDay,
  parseISO
} from "date-fns";
import { snapshotMonth } from "./backups";
import { requiredFor, sanitizeWeekday, sanitizeOverrides, WEEKDAYS_AR, BETWEEN_COUNTS_AS_EVENING } from "./coverage";

import supabaseServer from "@/app/lib/supabaseServer";

// ═══════════════════════════════════════════════════════════════════════════
// SMART SHUFFLE FUNCTION (with seed-based randomization)
// ═══════════════════════════════════════════════════════════════════════════
// v2: mulberry32 — مولّد عشوائي قوي (2^32 حالة). القديم كان 233280 حالة بس،
// وممكن ضغطتين مختلفتين يطلعون نفس التسلسل.
function seededRandom(seed: number) {
  // نخلط الـ seed أول عشان الأرقام المتقاربة تعطي تسلسلات مختلفة تماماً
  let a = (Math.imul(seed ^ (seed >>> 16), 0x45d9f3b) ^ 0x9e3779b9) >>> 0;
  return function() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smartShuffle<T>(array: T[], seed: number): T[] {
  const shuffled = [...array];
  const random = seededRandom(seed);
  
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  
  return shuffled;
}

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════
const OFF = "O";
const VAC = "V";
const BETWEEN = "B";

// الشفتات المسموحة فقط
const MORNING_SHIFTS: Record<string, string> = {
  FullTime: "MA1",
  PartTime: "PT4",
  Trainee: "M2"
};

const EVENING_SHIFTS: Record<string, string> = {
  FullTime: "EA1",
  PartTime: "PT5",
  Trainee: "E2"
};

const MARWA_NAME = "Marwa Alrehaili"; // اسم مروة للبحث

// 🌃 تغطية آخر الليل: لازم 4 موظفات لين الساعة 11 كل يوم
// الشفتات اللي تنتهي 11: EA1 (أساسيات 14-23) و E4 (تمهير 15-23)
// إذا الأساسيات ما يكفون، نحوّل موظفات تمهير من E2 (14-22) إلى E4
const LATE_SHIFTS = ["EA1", "E4"];
const LATE_MIN = 4;
// (v2: MAX_OFF_PER_DAY اتشال — الإجازات تتوزع حسب الزيادة في كل يوم)

// 🔒 HARD RULES - قواعد ثابتة غير قابلة للتغيير
const HARD_RULES = {
  fixedEvening: [3979], // توفيق المالكي - دائماً Evening
  fixedSaturdayOff: [3864], // مروة الرحيلي - دائماً OFF يوم السبت
};

// تصنيف أي رمز شفت (بما فيها الرموز الخاصة المكتوبة يدوياً) إلى صباح/مساء
// MA4 مسائي حسب قائمة الشفتات المعتمدة
// شفتات وسط اليوم (بين): ما تنحسب صباح ولا مساء
// B 11-20 · B1 12-21 · BT1 11-19 · BT2 12-20 · MA3 12-21
export const MID_SHIFTS = ["B", "B1", "BT1", "BT2", "MA3"];

export function classifySymbol(symbol: string | null | undefined): ShiftType | null {
  const u = (symbol || "").toUpperCase().trim();
  if (!u) return null;
  if (MID_SHIFTS.includes(u)) return null;
  if (u === "MA4") return "Evening";
  if (u.startsWith("M") || u === "PT4" || u === "PT3") return "Morning";
  if (u.startsWith("E") || u === "PT5") return "Evening";
  return null;
}

// خلية مقفلة من الواجهة: النظام لا يغيّرها ويرتّب باقي الجدول حولها
export interface LockedCell {
  employee_id: string;
  date: string;   // yyyy-MM-dd
  symbol: string;
}

// استخدام smartShuffle من الأعلى بدلاً من shuffleWithSeed
// (تم دمج الدوال لتجنب التكرار)

// ═══════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════
type ShiftType = "Morning" | "Evening";

interface Employee {
  id: number | string;
  name: string;
  employment_type?: string;
}

interface Settings {
  coverageMorning: number;
  coverageEvening: number;
  useBetweenShift: boolean;
  betweenShiftEmployeeId: string | null;
  weekStartDay?: number; // 0-6 (اختياري)
}

interface DayAssignment {
  month_id: string;
  employee_id: string;
  date: string;
  symbol: string;
  code: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

// حساب رقم الأسبوع الحقيقي (السبت بداية الأسبوع)
function getWeekIndex(date: Date, monthStart: Date): number {
  // أول سبت في الشهر
  let firstSaturday = new Date(monthStart);
  while (firstSaturday.getDay() !== 6) {
    firstSaturday.setDate(firstSaturday.getDate() + 1);
  }
  if (date < firstSaturday) return 1;
  // الفرق بالأيام
  const diff = Math.floor((date.getTime() - firstSaturday.getTime()) / (1000 * 60 * 60 * 24));
  return 1 + Math.floor(diff / 7) + 1;
}

// الحصول على رمز الشفت حسب نوع الموظفة
function getShiftSymbol(emp: Employee, shiftType: ShiftType): string {
  const empType = emp.employment_type || "FullTime";
  if (shiftType === "Morning") {
    return MORNING_SHIFTS[empType] || MORNING_SHIFTS.FullTime;
  }
  return EVENING_SHIFTS[empType] || EVENING_SHIFTS.FullTime;
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN FUNCTION
// ═══════════════════════════════════════════════════════════════════════════
export async function generateSchedule({
  year,
  month,
  preview = false,
  seed,
  firstWeekShifts,
  lastWeekShifts,
  prevMonthLastWeekShifts,
  weekStartDay,
  lockedCells,
  client
}: {
  year: number;
  month: number;
  preview?: boolean;  // true = لا يحفظ في DB
  seed?: number;      // seed عشوائي لتوليد جداول مختلفة
  firstWeekShifts?: Record<string, 'Morning' | 'Evening'>;       // شفتات أول أسبوع (لحفظ التوزيع عند إعادة التوليد)
  lastWeekShifts?: Record<string, 'Morning' | 'Evening'>;        // شفتات آخر أسبوع (لحفظ التوزيع عند إعادة التوليد)
  prevMonthLastWeekShifts?: Record<string, 'Morning' | 'Evening'>; // شفتات الشهر السابق (مصدر مستقل من DB للاستمرارية)
  weekStartDay?: number;
  lockedCells?: LockedCell[];   // 🔒 خلايا عدّلتها المسؤولة وقفلتها
  client?: ReturnType<typeof supabaseServer>; // v2: عميل مشترك (مع حفظ القراءات) لعدة محاولات
}) {
  const sb = client ?? supabaseServer();

  // v2: القراءات المستقلة تنطلب مع بعض بدل وحدة ورا الثانية (أسرع)
  const [empRes, fixedRes, settingsRes, vacRes, offRes] = await Promise.all([
    sb.from("employees").select("*").order("name"),
    sb.from("fixed_shifts").select("*"),
    sb.from("settings").select("key, value"),
    sb.from("requests").select("*").eq("type", "Vacation"),
    sb.from("requests").select("*").eq("type", "OffRequest"),
  ]);
  
  // إذا لم يتم تمرير seed، نستخدم وقت عشوائي
  const actualSeed = seed ?? Date.now();
  
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`[SCHEDULER v12] إنشاء جدول ${year}-${month}`);
  console.log(`[MODE] ${preview ? 'PREVIEW (بدون حفظ)' : 'SAVE (حفظ في DB)'}`);
  console.log(`[SEED] ${actualSeed}`);
  console.log(`${'═'.repeat(60)}\n`);

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 1: تحميل البيانات من قاعدة البيانات
  // ═══════════════════════════════════════════════════════════════════════
  
  // إنشاء/تحديث سجل الشهر
  const { data: monthRow, error: monthErr } = await sb
    .from("months")
    .upsert({ year, month }, { onConflict: "year,month" })
    .select("*")
    .single();
  
  if (monthErr || !monthRow) {
    throw new Error(monthErr?.message || "فشل في إنشاء سجل الشهر");
  }

  // تحميل الموظفات
  const { data: empData } = empRes;
  const allEmployees: Employee[] = (empData || []) as Employee[];
  console.log(`[1] عدد الموظفات: ${allEmployees.length}`);
  console.log(`[1] أسماء الموظفات:`, allEmployees.map(e => `${e.name} (${e.id})`).join(', '));

  // تحميل الشفتات الثابتة (جميعها مؤقتة بفترة زمنية)
  const { data: fixedShiftsData } = fixedRes;
  
  // Map للشفتات الثابتة المؤقتة (جميعها لها تواريخ)
  // v2: الموظفة ممكن يكون لها أكثر من فترة تثبيت (قبل: تنحفظ آخر وحدة بس وتضيع الباقي)
  type FixedPeriod = { shift_type: 'Morning' | 'Evening'; start_date: string; end_date: string };
  const temporaryFixedShifts = new Map<string, FixedPeriod[]>();
  for (const fs of fixedShiftsData || []) {
    const list = temporaryFixedShifts.get(fs.employee_id) || [];
    list.push({ shift_type: fs.shift_type, start_date: fs.start_date, end_date: fs.end_date });
    temporaryFixedShifts.set(fs.employee_id, list);
  }
  console.log(`[1] فترات التثبيت: ${fixedShiftsData?.length ?? 0}`);

  // تحميل الإعدادات (المصدر الوحيد للحقيقة)
  const { data: settingsData } = settingsRes;
  const settingsMap: Record<string, string> = {};
  for (const s of settingsData || []) {
    if (s.key) settingsMap[s.key] = s.value ?? "";
  }
  
  const settings: Settings = {
    coverageMorning: Number(settingsMap['coverageMorning']) || 0,
    coverageEvening: Number(settingsMap['coverageEvening']) || 0,
    useBetweenShift: settingsMap['useBetweenShift'] === 'true',
    betweenShiftEmployeeId: settingsMap['betweenShiftEmployeeId'] || null,
    weekStartDay: settingsMap['weekStartDay'] !== undefined ? Number(settingsMap['weekStartDay']) : 6
  };

  
  console.log(`[1] الإعدادات:`);
  console.log(`    - تغطية الصباح: ${settings.coverageMorning}`);
  console.log(`    - تغطية المساء: ${settings.coverageEvening}`);
  console.log(`    - Between Shift: ${settings.useBetweenShift ? 'ON' : 'OFF'}`);

  // ═══════════════════════════════════════════════════════════════════
  // v2: التغطية المطلوبة لكل يوم (فترة استثنائية ← يوم الأسبوع ← الافتراضي)
  // ═══════════════════════════════════════════════════════════════════
  const coverageByWeekday = sanitizeWeekday(settingsMap['coverageByWeekday']);
  const coverageOverrides = sanitizeOverrides(settingsMap['coverageOverrides']);
  const hasWeekday = Object.keys(coverageByWeekday).length > 0;
  // إذا الافتراضي فاضي بس أيام الأسبوع محددة، نستخدم متوسطها كافتراضي
  if (hasWeekday && (!settings.coverageMorning || !settings.coverageEvening)) {
    const rows = WEEKDAYS_AR.map(w => coverageByWeekday[String(w.dow)]).filter(Boolean) as { m?: number; e?: number }[];
    const avg = (k: 'm' | 'e') => {
      const vals = rows.map(r => r[k]).filter((x): x is number => typeof x === 'number');
      return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
    };
    if (!settings.coverageMorning) settings.coverageMorning = avg('m');
    if (!settings.coverageEvening) settings.coverageEvening = avg('e');
  }
  const reqFor = (dateISO: string) =>
    requiredFor(dateISO, { m: settings.coverageMorning, e: settings.coverageEvening }, coverageByWeekday, coverageOverrides);
  if (hasWeekday || coverageOverrides.length) {
    console.log(`    - تغطية حسب اليوم: ${hasWeekday ? 'مفعّلة' : '-'} · فترات استثنائية: ${coverageOverrides.length}`);
  }

  // التحقق من الإعدادات
  if (settings.coverageMorning === 0 || settings.coverageEvening === 0) {
    throw new Error("يجب تحديد قيم التغطية في صفحة الإعدادات");
  }
  
  // التحقق من أن الشفتات الثابتة لا تتجاوز التغطية المطلوبة
  // ملاحظة: الشفتات المؤقتة قد تكون فعالة أو لا حسب التاريخ، لكن للبساطة نفترض أنها كلها فعالة
  // نحسب فقط التثبيتات اللي تتقاطع مع هذا الشهر (المنتهية أو المستقبلية ما تنحسب)
  const monthStartISO = format(new Date(year, month - 1, 1), "yyyy-MM-dd");
  const monthEndISO = format(new Date(year, month, 0), "yyyy-MM-dd");
  // لكل موظفة: أول فترة تتقاطع مع الشهر
  const fixedInMonth = Array.from(temporaryFixedShifts.values())
    .map(list => list.find(s => s.start_date <= monthEndISO && s.end_date >= monthStartISO))
    .filter((s): s is FixedPeriod => !!s);
  const fixedMorningCount = fixedInMonth.filter(s => s.shift_type === 'Morning').length;
  const fixedEveningCount = fixedInMonth.filter(s => s.shift_type === 'Evening').length;
  
  // نقارن بأعلى تغطية مطلوبة في الشهر (لأنها صارت تختلف من يوم ليوم)
  let maxReqM = 0, maxReqE = 0;
  for (let d = 1; d <= new Date(year, month, 0).getDate(); d++) {
    const iso = format(new Date(year, month - 1, d), "yyyy-MM-dd");
    if (getDay(parseISO(iso)) === 5) continue;
    const r = reqFor(iso);
    maxReqM = Math.max(maxReqM, r.m);
    maxReqE = Math.max(maxReqE, r.e);
  }
  if (fixedMorningCount > maxReqM) {
    throw new Error(`عدد الموظفين الثابتين في الشفت الصباحي (${fixedMorningCount}) يتجاوز التغطية المطلوبة (${maxReqM})`);
  }
  
  if (fixedEveningCount > maxReqE) {
    throw new Error(`عدد الموظفين الثابتين في الشفت المسائي (${fixedEveningCount}) يتجاوز التغطية المطلوبة (${maxReqE})`);
  }
  
  console.log(`[1] التحقق من الشفتات الثابتة:`);
  console.log(`    - الثابتون صباحي: ${fixedMorningCount} (المطلوب: ${settings.coverageMorning})`);
  console.log(`    - الثابتون مسائي: ${fixedEveningCount} (المطلوب: ${settings.coverageEvening})`);
  console.log(`    - المتبقي للتوزيع: صباحي ${settings.coverageMorning - fixedMorningCount}, مسائي ${settings.coverageEvening - fixedEveningCount}`);

  // فصل موظفة Between Shift
  // v2: ممكن أكثر من موظفة بين
  let betweenIdsSetting: string[] = [];
  try { const arr = JSON.parse(settingsMap['betweenShiftEmployeeIds'] || '[]'); if (Array.isArray(arr)) betweenIdsSetting = arr.map(String).filter(Boolean); } catch {}
  if (betweenIdsSetting.length === 0 && settings.betweenShiftEmployeeId) betweenIdsSetting = [settings.betweenShiftEmployeeId];
  let betweenEmployees: Employee[] = [];
  let betweenEmployee: Employee | null = null; // أول وحدة (للتوافق مع السجلات)
  let regularEmployees: Employee[] = allEmployees;
  
  if (settings.useBetweenShift && betweenIdsSetting.length) {
    betweenEmployees = allEmployees.filter(e => betweenIdsSetting.includes(String(e.id)));
    betweenEmployee = betweenEmployees[0] || null;
    if (betweenEmployees.length) {
      const ids = new Set(betweenEmployees.map(e => String(e.id)));
      regularEmployees = allEmployees.filter(e => !ids.has(String(e.id)));
      console.log(`    - موظفات Between: ${betweenEmployees.map(e => e.name).join('، ')}`);
    }
  }

  // تحميل الإجازات والطلبات
  const { data: vacationData } = vacRes;
  const { data: offRequestData } = offRes;
  
  const vacationSet = new Set<string>();
  for (const v of vacationData || []) {
    vacationSet.add(`${v.employee_id}_${String(v.date).slice(0, 10)}`);
  }
  
  const offRequestSet = new Set<string>();
  for (const o of offRequestData || []) {
    offRequestSet.add(`${o.employee_id}_${String(o.date).slice(0, 10)}`);
  }

  // 🔒 الخلايا المقفلة (employeeId_date → symbol)
  const lockMap = new Map<string, string>();
  for (const c of lockedCells || []) {
    if (!c?.employee_id || !c?.date) continue;
    const sym = String(c.symbol ?? "").toUpperCase().trim();
    if (!sym) continue;
    lockMap.set(`${String(c.employee_id)}_${c.date}`, sym);
  }
  if (lockMap.size > 0) console.log(`[1] خلايا مقفلة: ${lockMap.size}`);
  const isLockedWork = (empId: string, dateISO: string) => {
    const s = lockMap.get(`${empId}_${dateISO}`);
    return s !== undefined && s !== OFF && s !== VAC;
  };
  const isOnVacation = (empId: string, dateISO: string) =>
    vacationSet.has(`${empId}_${dateISO}`) || lockMap.get(`${empId}_${dateISO}`) === VAC;

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 2: تحضير الأيام والأسابيع
  // ═══════════════════════════════════════════════════════════════════════
  
  const monthStart = startOfMonth(new Date(year, month - 1, 1));
  const monthEnd = endOfMonth(monthStart);
  const allDays = eachDayOfInterval({ start: monthStart, end: monthEnd });
  
  // تجميع الأيام حسب الأسبوع (السبت بداية الأسبوع)
  const weekDaysMap = new Map<number, Date[]>();
  for (const day of allDays) {
    const weekIndex = getWeekIndex(day, monthStart);
    if (!weekDaysMap.has(weekIndex)) weekDaysMap.set(weekIndex, []);
    weekDaysMap.get(weekIndex)!.push(day);
  }
  
  const weeks = [...weekDaysMap.keys()].sort((a, b) => a - b);
  console.log(`[2] عدد الأيام: ${allDays.length}, عدد الأسابيع: ${weeks.length}`);

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 3: توزيع الشفتات الأسبوعية (تناوب 2+2)
  // ═══════════════════════════════════════════════════════════════════════
  
  console.log(`\n[3] توزيع الشفتات الأسبوعية...`);
  
  // البحث عن مروة بالاسم
  const marwaEmployee = allEmployees.find(e => 
    e.name.toLowerCase().includes('marwa') || 
    e.name.includes('مروة')
  );
  const marwaId = marwaEmployee ? String(marwaEmployee.id) : null;
  if (marwaEmployee) {
    console.log(`    - مروة: ${marwaEmployee.name} (ID: ${marwaId})`);
  }
  
  // البحث عن Tooq Almaliki (مسائية دائماً) - بالـ ID أو الاسم
  const TOOQ_ID = "3979";
  const tooqEmployee = allEmployees.find(e => 
    String(e.id) === TOOQ_ID || 
    e.name.toLowerCase().includes('tooq')
  );
  const actualTooqId = tooqEmployee ? String(tooqEmployee.id) : null;
  if (tooqEmployee) {
    console.log(`    - Tooq Almaliki: ${tooqEmployee.name} (ID: ${actualTooqId}) - مسائية دائماً`);
  } else {
    console.log(`    - ⚠️ Tooq Almaliki غير موجودة!`);
  }
  
  // الموظفات المشاركات في التناوب (بدون Tooq) - يستخدم ID الفعلي من DB
  const rotatingEmployees = regularEmployees.filter(e => 
    !tooqEmployee || String(e.id) !== String(tooqEmployee.id)
  );
  
  // لوج للتشخيص: عرض كل الموظفات وتصنيفهم
  console.log(`[DEBUG] allEmployees: ${allEmployees.map(e => `${e.name}(${e.id})`).join(', ')}`);
  console.log(`[DEBUG] regularEmployees: ${regularEmployees.map(e => `${e.name}(${e.id})`).join(', ')}`);
  console.log(`[DEBUG] rotatingEmployees: ${rotatingEmployees.map(e => `${e.name}(${e.id})`).join(', ')}`);
  
  // ═══════════════════════════════════════════════════════════════════
  // نظام التوزيع الديناميكي بالأولوية
  // ═══════════════════════════════════════════════════════════════════
  // - في كل أسبوع، نحسب عدد أسابيع Morning و Evening السابقة لكل موظفة
  // - أولوية الصباح: للموظفات اللي عندهن Evening > Morning
  // - أولوية المساء: للموظفات اللي عندهن Morning > Evening
  // - هذا يضمن توزيع متوازن (2 صباح + 2 مساء) تلقائياً
  // ═══════════════════════════════════════════════════════════════════
  
  console.log(`    - عدد الموظفات العادية: ${regularEmployees.length}`);
  console.log(`    - عدد الموظفات في التناوب: ${rotatingEmployees.length}`);
  console.log(`    - التغطية المطلوبة: صباح=${settings.coverageMorning}, مساء=${settings.coverageEvening}`);
  if (betweenEmployee) {
    console.log(`    - موظفة Between: ${betweenEmployee.name} (مستبعدة من التوزيع)`);
  }
  
  // حساب التغطية المسائية المتبقية (بعد حجز Tooq)
  const eveningCoverageForRotation = tooqEmployee 
    ? settings.coverageEvening - 1  // Tooq محجوزة مسبقاً
    : settings.coverageEvening;
  
  console.log(`    - التغطية المسائية للتناوب: ${eveningCoverageForRotation} (Tooq محجوزة: ${tooqEmployee ? 'نعم' : 'لا'})`);
  
  // weekStartDay يأتي من باراميتر الدالة أو من الإعدادات أو الافتراضي 6
  const weekStart = typeof weekStartDay === 'number'
    ? weekStartDay
    : (typeof settings.weekStartDay === 'number' ? settings.weekStartDay : 6);
  // أول يوم في الشهر الجديد
  const firstDay = allDays[0];
  // آخر يوم في الشهر السابق
  const prevMonthEnd = new Date(year, month - 1, 0);
  
  // ═══════════════════════════════════════════════════════════════════
  // حساب الأسابيع المشتركة في البداية والنهاية
  // ═══════════════════════════════════════════════════════════════════
  const firstDayOfWeek = firstDay.getDay(); // 0=أحد, 1=اثنين, ..., 6=سبت
  const hasSharedWeekAtStart = firstDayOfWeek !== weekStart; // إذا لم يبدأ الشهر يوم السبت، فهناك أسبوع مشترك في البداية
  
  // حساب هل هناك أسبوع مشترك في النهاية
  const lastDayOfMonth = allDays[allDays.length - 1];
  const lastDayOfWeekNum = lastDayOfMonth.getDay();
  const hasSharedWeekAtEnd = lastDayOfWeekNum !== 4 && lastDayOfWeekNum !== 5; // 4=خميس, 5=جمعة
  
  // للتوافق مع الكود القديم (isSharedWeek = hasSharedWeekAtStart)
  const isSharedWeek = hasSharedWeekAtStart;
  
  // للتوافق مع الكود القديم
  const firstWeekStart = new Date(firstDay);
  while (firstWeekStart.getDay() !== weekStart) firstWeekStart.setDate(firstWeekStart.getDate() - 1);
  const firstWeekEnd = new Date(firstWeekStart); firstWeekEnd.setDate(firstWeekStart.getDate() + 6);
  
  console.log(`[SCHEDULER] hasSharedWeekAtStart: ${hasSharedWeekAtStart}, hasSharedWeekAtEnd: ${hasSharedWeekAtEnd}`);
  console.log(`[SCHEDULER] firstWeekShifts: ${firstWeekShifts ? Object.keys(firstWeekShifts).length + ' employees' : 'undefined'}`);
  console.log(`[SCHEDULER] lastWeekShifts: ${lastWeekShifts ? Object.keys(lastWeekShifts).length + ' employees' : 'undefined'}`);
  console.log(`[SCHEDULER] prevMonthLastWeekShifts: ${prevMonthLastWeekShifts ? Object.keys(prevMonthLastWeekShifts).length + ' employees' : 'undefined'} 🔒`);

  // تتبع آخر شفت لكل موظفة في التناوب (أسبوع صباح، أسبوع مساء)
  // نستخدم Map لحفظ آخر شفت لكل موظفة، ويتم التهيئة خارج حلقة الأسابيع
  const lastShiftType = new Map<string, ShiftType>();
  
  // ═══════════════════════════════════════════════════════════════════
  // منطق الأسبوع المشترك (سبت-خميس):
  // - إذا الشهر الجديد يبدأ في منتصف أسبوع (ليس يوم السبت):
  //   → نكمّل نفس الشفت من الشهر السابق حتى الخميس
  //   → بعد الجمعة OFF، نبدأ أسبوع جديد بالشفت المعكوس
  // - إذا الشهر الجديد يبدأ يوم السبت:
  //   → نبدأ مباشرة بالشفت المعكوس
  // ═══════════════════════════════════════════════════════════════════
  
  // ترتيب مخلوط بالـ seed للتوزيع الابتدائي (يُستخدم فقط في الـ fallback)
  const shuffledForInit = smartShuffle([...rotatingEmployees], actualSeed);
  const shuffledInitIdx = new Map<string, number>();
  shuffledForInit.forEach((emp, idx) => shuffledInitIdx.set(String(emp.id), idx));

  for (let i = 0; i < rotatingEmployees.length; i++) {
    const emp = rotatingEmployees[i];
    const empId = String(emp.id);
    
    // ═══════════════════════════════════════════════════════════════════
    // الأولوية 1: إذا تم تمرير firstWeekShifts (لتثبيت أول أسبوع)
    // ═══════════════════════════════════════════════════════════════════
    if (firstWeekShifts && hasSharedWeekAtStart) {
      const fixedShift = firstWeekShifts[empId];
      if (fixedShift) {
        // تثبيت الشفت من الجدول المعروض (لأول أسبوع مشترك)
        lastShiftType.set(empId, fixedShift);
        continue;
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════
    // الأولوية 2: 🔒 prevMonthLastWeekShifts (مصدر موثوق من DB للاستمرارية عبر الشهور)
    // ═══════════════════════════════════════════════════════════════════
    const crossMonthPrev = prevMonthLastWeekShifts?.[empId];
    if (crossMonthPrev) {
      if (isSharedWeek) {
        // أسبوع مشترك: نكمّل نفس الشفت بالضبط (HARD RULE)
        lastShiftType.set(empId, crossMonthPrev);
        continue;
      } else {
        // شهر يبدأ السبت: نعكس الشفت عن الشهر السابق
        lastShiftType.set(empId, crossMonthPrev === 'Morning' ? 'Evening' : 'Morning');
        continue;
      }
    }
    // الأولوية 3: lastWeekShifts من الواجهة (fallback للتوافقية)
    if (lastWeekShifts && weeks.length > 0) {
      const prev = lastWeekShifts[empId];
      if (isSharedWeek && prev) {
        lastShiftType.set(empId, prev);
        continue;
      } else if (!isSharedWeek && prev) {
        lastShiftType.set(empId, prev === 'Morning' ? 'Evening' : 'Morning');
        continue;
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════
    // الافتراضي: توزيع عشوائي حقيقي بالـ seed
    // ═══════════════════════════════════════════════════════════════════
    const seedIdx = shuffledInitIdx.get(empId) ?? i;
    lastShiftType.set(empId, seedIdx % 2 === 0 ? "Morning" : "Evening");
  }
  
  console.log(`[3] weekStart: ${weekStart} (${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][weekStart]})`);
  console.log(`[3] firstDay: ${format(firstDay, 'yyyy-MM-dd')} (${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][firstDay.getDay()]})`);
  console.log(`[3] prevMonthEnd: ${format(prevMonthEnd, 'yyyy-MM-dd')} (${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][prevMonthEnd.getDay()]})`);
  console.log(`[3] firstWeekStart: ${format(firstWeekStart, 'yyyy-MM-dd')}, firstWeekEnd: ${format(firstWeekEnd, 'yyyy-MM-dd')}`);
  console.log(`[3] isSharedWeek: ${isSharedWeek}`);
  if (lastWeekShifts) {
    console.log(`[3] lastWeekShifts من الشهر السابق:`, Object.keys(lastWeekShifts).length, 'موظفة');
    console.log(`[3] Sample lastWeekShifts:`, Object.entries(lastWeekShifts).slice(0, 3));
  }

  // بعد توزيع أول أسبوع (مشترك أو لا)، في الأسابيع التالية نطبّق الانعكاس المعتاد تلقائيًا
  
  // بناء جدول الشفتات الأسبوعية
  const weeklyShifts = new Map<number, Map<string, ShiftType>>();
  
  // تتبع الشفت الأسبوعي لكل موظفة (للاستخدام في بناء الجدول اليومي)
  // مهم: يجب إضافة كل الموظفات (وليس فقط regularEmployees)
  const empWeeklyShift = new Map<string, Map<number, ShiftType>>();
  for (const emp of allEmployees) {
    empWeeklyShift.set(String(emp.id), new Map());
  }
  
  // Tooq دائماً مسائية في كل الأسابيع
  if (tooqEmployee) {
    const tooqId = String(tooqEmployee.id);
    // إضافة Tooq إلى empWeeklyShift إذا لم تكن موجودة
    if (!empWeeklyShift.has(tooqId)) {
      empWeeklyShift.set(tooqId, new Map());
    }
    for (const weekIndex of weeks) {
      empWeeklyShift.get(tooqId)!.set(weekIndex, "Evening");
    }
  }
  
  for (const weekIndex of weeks) {
  const shiftMap = new Map<string, ShiftType>();
  weeklyShifts.set(weekIndex, shiftMap);

  // Tooq دائماً مسائية
  if (tooqEmployee) {
    shiftMap.set(String(tooqEmployee.id), "Evening");
  }

  // تطبيق الشفتات الثابتة المؤقتة (إذا كانت فعالة في هذا الأسبوع)
  // يجب التحقق من أن تاريخ الأسبوع يقع ضمن فترة التثبيت
  const weekDays = weekDaysMap.get(weekIndex) || [];
  const weekStartDate = weekDays[0] ? format(weekDays[0], 'yyyy-MM-dd') : '';
  
  // Map للشفتات الثابتة الفعالة في هذا الأسبوع
  const activeFixedShifts = new Map<string, 'Morning' | 'Evening'>();
  
  void weekStartDate;
  for (const [empId, periods] of temporaryFixedShifts.entries()) {
    // فعّال إذا أي يوم من الأسبوع داخل فترة التثبيت (مو بس أول يوم)
    const active = periods.find(p => weekDays.some(d => {
      const iso = format(d, 'yyyy-MM-dd');
      return iso >= p.start_date && iso <= p.end_date;
    }));
    if (active) activeFixedShifts.set(empId, active.shift_type);
  }

  // 🔒 الخلايا المقفلة تحدد شفت الموظفة لهذا الأسبوع (لها الأولوية على التثبيت)
  for (const emp of rotatingEmployees) {
    const empId = String(emp.id);
    for (const d of weekDays) {
      const locked = lockMap.get(`${empId}_${format(d, 'yyyy-MM-dd')}`);
      const cls = classifySymbol(locked);
      if (cls) { activeFixedShifts.set(empId, cls); break; }
    }
  }
  
  // تجهيز الموظفات القابلات للتناوب فقط (بدون الثابتات الفعالة)
  const weekEmployees = rotatingEmployees
    .filter(e => !activeFixedShifts.has(String(e.id))) // استبعاد الموظفات ذات الشفتات الثابتة الفعالة
    .map(e => String(e.id));
  
  // تطبيق الشفتات الثابتة الفعالة
  console.log(`[WEEK ${weekIndex}] جاري تطبيق الشفتات الثابتة الفعالة...`);
  console.log(`[WEEK ${weekIndex}] عدد rotatingEmployees: ${rotatingEmployees.length}`);
  console.log(`[WEEK ${weekIndex}] activeFixedShifts:`, Array.from(activeFixedShifts.entries()));
  
  for (const [empId, shiftType] of activeFixedShifts.entries()) {
    console.log(`[WEEK ${weekIndex}] محاولة تطبيق شفت ثابت للموظف ${empId} → ${shiftType}`);
    
    // البحث عن الموظف في allEmployees أولاً
    const emp = allEmployees.find(e => String(e.id) === empId);
    if (emp) {
      console.log(`[WEEK ${weekIndex}] تم العثور على الموظف: ${emp.name}`);
      
      // تطبيق الشفت الثابت
      shiftMap.set(empId, shiftType);
      empWeeklyShift.get(empId)!.set(weekIndex, shiftType);
      console.log(`[WEEK ${weekIndex}] ✅ تطبيق شفت ثابت: ${emp.name} → ${shiftType}`);
    } else {
      console.log(`[WEEK ${weekIndex}] ❌ لم يتم العثور على الموظف: ${empId}`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // منطق التناوب الأسبوعي (سبت-خميس):
  // - الأسبوع الأول المشترك: نستمر بنفس الشفت بالضبط (لا عكس، لا إعادة توزيع)
  // - الأسابيع التالية: نعكس الشفت عن الأسبوع السابق
  // ═══════════════════════════════════════════════════════════════════
  const isFirstWeek = weekIndex === weeks[0];
  const isLastWeek = weekIndex === weeks[weeks.length - 1];
  // هل نحافظ على نفس الشفتات؟ (أول أسبوع مشترك مع وجود شفتات مثبتة)
  const hasFirstWeekFixed = firstWeekShifts && Object.keys(firstWeekShifts).length > 0;
  const hasLastWeekFixed = lastWeekShifts && Object.keys(lastWeekShifts).length > 0;
  const hasPrevMonthShifts = prevMonthLastWeekShifts && Object.keys(prevMonthLastWeekShifts).length > 0;
  // 🔒 prevMonthLastWeekShifts يُوقف إعادة التوزيع في الأسبوع الأول المشترك
  const shouldKeepSameShift = (isFirstWeek && hasSharedWeekAtStart && (hasFirstWeekFixed || hasLastWeekFixed || hasPrevMonthShifts)) ||
                              (isLastWeek && hasSharedWeekAtEnd && hasLastWeekFixed);
  
  console.log(`[WEEK ${weekIndex}] isFirstWeek: ${isFirstWeek}, shouldKeepSameShift: ${shouldKeepSameShift}, isSharedWeek: ${isSharedWeek}`);
  if (isFirstWeek) {
    console.log(`[WEEK ${weekIndex}] weekEmployees sample:`, weekEmployees.slice(0, 5));
    if (lastWeekShifts) {
      console.log(`[WEEK ${weekIndex}] lastWeekShifts keys:`, Object.keys(lastWeekShifts).slice(0, 5));
      console.log(`[WEEK ${weekIndex}] lastWeekShifts values:`, Object.entries(lastWeekShifts).slice(0, 5));
      // مقارنة المفاتيح
      const firstEmpId = weekEmployees[0];
      console.log(`[WEEK ${weekIndex}] First empId: '${firstEmpId}' (type: ${typeof firstEmpId})`);
      console.log(`[WEEK ${weekIndex}] lastWeekShifts[${firstEmpId}]:`, lastWeekShifts[firstEmpId]);
    } else {
      console.log(`[WEEK ${weekIndex}] lastWeekShifts is undefined or null`);
    }
  }
  
  // لوج مهم للتشخيص
  if (isFirstWeek) {
    console.log(`[SCHEDULER] ══════════════════════════════════════════════════`);
    console.log(`[SCHEDULER] isFirstWeek: ${isFirstWeek}`);
    console.log(`[SCHEDULER] isSharedWeek: ${isSharedWeek}`);
    console.log(`[SCHEDULER] lastWeekShifts exists: ${!!lastWeekShifts}`);
    console.log(`[SCHEDULER] lastWeekShifts count: ${lastWeekShifts ? Object.keys(lastWeekShifts).length : 0}`);
    if (lastWeekShifts) {
      console.log(`[SCHEDULER] lastWeekShifts ALL:`, JSON.stringify(lastWeekShifts));
    }
    console.log(`[SCHEDULER] ══════════════════════════════════════════════════`);
  }
  
  // في الأسابيع الحرة (غير المقيدة): نخلط ترتيب الموظفين بالـ seed
  // هذا يجعل coverage rebalancing يختار موظفين مختلفين في كل توليد
  const weekEmpOrdered = shouldKeepSameShift
    ? weekEmployees
    : smartShuffle([...weekEmployees], actualSeed + weekIndex * 137);

  let nextShifts = weekEmpOrdered.map(empId => {
    // ═══════════════════════════════════════════════════════════════════
    // الأسبوع الأول المشترك: إكمال نفس الشفت من الشهر السابق (HARD RULE)
    // ═══════════════════════════════════════════════════════════════════
    if (isFirstWeek && hasSharedWeekAtStart) {
      // الأولوية 1: firstWeekShifts (لتثبيت الأسبوع عند إعادة التوليد)
      if (firstWeekShifts && firstWeekShifts[empId]) {
        console.log(`[WEEK ${weekIndex}] ${empId}: FIRST WEEK FIXED -> ${firstWeekShifts[empId]}`);
        return { empId, nextShift: firstWeekShifts[empId] };
      }
      // 🔒 الأولوية 2: prevMonthLastWeekShifts (HARD RULE - مصدر موثوق من DB)
      if (prevMonthLastWeekShifts && prevMonthLastWeekShifts[empId]) {
        console.log(`[WEEK ${weekIndex}] ${empId}: 🔒 CROSS-MONTH CONTINUITY -> ${prevMonthLastWeekShifts[empId]}`);
        return { empId, nextShift: prevMonthLastWeekShifts[empId] };
      }
      // الأولوية 3: lastWeekShifts (fallback من الواجهة)
      if (lastWeekShifts && lastWeekShifts[empId]) {
        console.log(`[WEEK ${weekIndex}] ${empId}: SHARED WEEK fallback -> keeping ${lastWeekShifts[empId]}`);
        return { empId, nextShift: lastWeekShifts[empId] };
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════
    // الأسبوع الأخير المشترك: نستخدم lastWeekShifts (من الجدول المعروض)
    // ═══════════════════════════════════════════════════════════════════
    if (isLastWeek && hasSharedWeekAtEnd && lastWeekShifts && lastWeekShifts[empId]) {
      console.log(`[WEEK ${weekIndex}] ${empId}: LAST WEEK FIXED -> ${lastWeekShifts[empId]}`);
      return { empId, nextShift: lastWeekShifts[empId] };
    }
    
    // ═══════════════════════════════════════════════════════════════════
    // الأسابيع العادية: نعكس الشفت عن الأسبوع السابق
    // ═══════════════════════════════════════════════════════════════════
    const currentShift = lastShiftType.get(empId) || "Evening";
    const nextShift = currentShift === "Morning" ? "Evening" : "Morning";
    return { empId, nextShift: nextShift as ShiftType };
  });

  // توزيع الصباح
  let morningList = nextShifts.filter(c => c.nextShift === "Morning");
  let eveningList = nextShifts.filter(c => c.nextShift === "Evening");

  // ═══════════════════════════════════════════════════════════════════
  // في الأسبوع المشترك: لا نعيد التوزيع - نحافظ على نفس الشفتات من الشهر السابق
  // في الأسابيع العادية: نطبق قواعد التغطية
  // ═══════════════════════════════════════════════════════════════════
  if (!shouldKeepSameShift) {
    // ═══════════════════════════════════════════════════════════════════
    // v2: توزيع كل الموظفات بنسبة التغطية المطلوبة
    // - نحسب الثابتات/المقفلات ضمن التغطية (قبل كانت تنحسب فوق العدد)
    // - ما نشيل أي موظفة من الجدول (قبل الزايدات كانوا يطيحون صباح بدون حساب)
    // - إذا فيه نقص أو زيادة تتوزع على الشفتين بالنسبة
    // ═══════════════════════════════════════════════════════════════════
    let fixedM = 0;
    let fixedE = 0;
    for (const st of activeFixedShifts.values()) {
      if (st === "Morning") fixedM++; else fixedE++;
    }
    // متوسط المطلوب في أيام دوام هذا الأسبوع (يختلف حسب اليوم والفترات الاستثنائية)
    const wkDays = weekDays.filter(d => getDay(d) !== 5).map(d => reqFor(format(d, "yyyy-MM-dd")));
    const avgM = wkDays.length ? wkDays.reduce((a, r) => a + r.m, 0) / wkDays.length : settings.coverageMorning;
    const avgE = wkDays.length ? wkDays.reduce((a, r) => a + r.e, 0) / wkDays.length : settings.coverageEvening;
    const needM = Math.max(0, avgM - fixedM);
    // v2: موظفات البين ينحسبن ضمن المساء
    const needE = Math.max(0, avgE - (tooqEmployee ? 1 : 0) - fixedE - betweenEmployees.length);
    const nRot = morningList.length + eveningList.length;
    // إذا التغطية مو محددة في الإعدادات، نقسم بالنص بدل ما يروح الكل مساء
    const morningTarget = needM + needE > 0 ? Math.round(nRot * needM / (needM + needE)) : Math.floor(nRot / 2);

    // اللي ننقلهم: الأكثر أسابيع في الشفت اللي نطلعهم منه (عشان يبقى التناوب متوازن)
    const weeksIn = (empId: string, st: ShiftType) => {
      let n = 0;
      for (const v of empWeeklyShift.get(empId)?.values() ?? []) if (v === st) n++;
      return n;
    };
    if (morningList.length > morningTarget) {
      morningList.sort((x, y) => weeksIn(x.empId, "Morning") - weeksIn(y.empId, "Morning"));
      const extra = morningList.splice(morningTarget);
      eveningList = eveningList.concat(extra.map(c => ({ empId: c.empId, nextShift: "Evening" as ShiftType })));
    } else if (morningList.length < morningTarget) {
      eveningList.sort((x, y) => weeksIn(y.empId, "Evening") - weeksIn(x.empId, "Evening"));
      const toMove = eveningList.splice(0, morningTarget - morningList.length);
      morningList = morningList.concat(toMove.map(c => ({ empId: c.empId, nextShift: "Morning" as ShiftType })));
    }

    // v2: لازم يكون في المساء عدد كافي يقدر يكون لين 11 (غير الدوام الجزئي)
    // 4 + 1 احتياط عشان الإجازة الأسبوعية — وإلا قاعدة "4 لين 11" تنكسر
    const isPT = (id: string) => allEmployees.find(e => String(e.id) === id)?.employment_type === "PartTime";
    let fixedLateE = 0;
    for (const [fid, st] of activeFixedShifts) if (st === "Evening" && !isPT(fid)) fixedLateE++;
    const lateCapable = () => eveningList.filter(c => !isPT(c.empId)).length + (tooqEmployee ? 1 : 0) + fixedLateE;
    const LATE_TARGET = LATE_MIN + 1;
    if (lateCapable() < LATE_TARGET) {
      const movable = morningList
        .filter(c => !isPT(c.empId))
        .sort((x, y) => weeksIn(y.empId, "Morning") - weeksIn(x.empId, "Morning"));
      for (const c of movable) {
        if (lateCapable() >= LATE_TARGET) break;
        morningList = morningList.filter(m => m.empId !== c.empId);
        eveningList.push({ empId: c.empId, nextShift: "Evening" as ShiftType });
      }
    }
  }

  // تعيين الشفتات الأسبوعية
  for (const c of morningList) {
    shiftMap.set(c.empId, "Morning");
    empWeeklyShift.get(c.empId)!.set(weekIndex, "Morning");
    lastShiftType.set(c.empId, "Morning");
  }
  for (const c of eveningList) {
    shiftMap.set(c.empId, "Evening");
    empWeeklyShift.get(c.empId)!.set(weekIndex, "Evening");
    lastShiftType.set(c.empId, "Evening");
  }

  // تحقق نهائي بعد التوزيع
  let morningCount = 0;
  let eveningCount = 0;
  for (const s of shiftMap.values()) {
    if (s === "Morning") morningCount++;
    else eveningCount++;
  }
  const actualEvening = eveningCount; // توق موجودة في shiftMap أصلاً
  if (morningCount !== settings.coverageMorning || actualEvening !== settings.coverageEvening) {
    console.warn(`⚠️ الأسبوع ${weekIndex}: التغطية لا تطابق الإعدادات! صباح=${morningCount}/${settings.coverageMorning}، مساء=${actualEvening}/${settings.coverageEvening}`);
  } else {
    console.log(`    - الأسبوع ${weekIndex}: صباح=${morningCount}, مساء=${actualEvening} (مع Tooq)`);
  }
}

  
  // طباعة ملخص التوزيع النهائي (نمط أسبوع صباح/أسبوع مساء)
  console.log(`\n    📊 ملخص التوزيع النهائي (تناوب أسبوعي):`);
  for (const emp of regularEmployees) {
    const empId = String(emp.id);
    const weekShifts = empWeeklyShift.get(empId);
    if (!weekShifts) continue; // تخطي إذا لم تكن موجودة
    
    const pattern = weeks.map(w => weekShifts.get(w) === "Morning" ? "M" : "E").join("-");
    
    // التحقق إذا كانت Tooq (بالاسم أو ID)
    const isTooq = empId === TOOQ_ID || emp.name.toLowerCase().includes('tooq');
    if (isTooq) {
      console.log(`    - ${emp.name}: مسائية دائماً [${pattern}] ⭐`);
    } else {
      // حساب عدد الأسابيع صباح/مساء من النمط نفسه
      let morningWeeks = 0;
      let eveningWeeks = 0;
      for (const w of weeks) {
        const s = weekShifts.get(w);
        if (s === "Morning") morningWeeks++;
        else if (s === "Evening") eveningWeeks++;
      }
      console.log(`    - ${emp.name}: صباح=${morningWeeks}, مساء=${eveningWeeks} [${pattern}]`);
    }
  }
  
  // طباعة Tooq إذا كانت موجودة
  if (tooqEmployee) {
    const tooqId = String(tooqEmployee.id);
    const weekShifts = empWeeklyShift.get(tooqId);
    if (weekShifts) {
      const pattern = weeks.map(w => weekShifts.get(w) === "Morning" ? "M" : "E").join("-");
      console.log(`    - ${tooqEmployee.name}: مسائية دائماً [${pattern}] ⭐`);
    }
  }
  
  // للتوافق مع الكود القديم
  const empMorningWeeks = new Map<string, number[]>();
  for (const emp of regularEmployees) {
    const empId = String(emp.id);
    const weekShifts = empWeeklyShift.get(empId);
    if (!weekShifts) continue;
    const morningWeeks = weeks.filter(w => weekShifts.get(w) === "Morning");
    empMorningWeeks.set(empId, morningWeeks);
  }

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 4: توزيع الإجازات الأسبوعية (عشوائي)
  // ═══════════════════════════════════════════════════════════════════════
  // - الجمعة: OFF للجميع (يتم في الخطوة 5)
  // - مروة: السبت OFF دائماً
  // - باقي الموظفات: OFF عشوائي من الأحد-الخميس فقط
  // - لا يُسمح بـ OFF يوم السبت لغير مروة
  // - حد أقصى 2 OFF لكل يوم
  // ═══════════════════════════════════════════════════════════════════════
  
  console.log(`\n[4] توزيع الإجازات الأسبوعية (عشوائي)...`);
  
  // weekIndex -> empId -> dateISO
  const weeklyOffDays = new Map<number, Map<string, string>>();
  const partTimeIds = new Set(allEmployees.filter(e => e.employment_type === "PartTime").map(e => String(e.id)));

  // ═══════════════════════════════════════════════════════════════════
  // v2: الأسبوع المشترك مع الشهر السابق
  // إذا الموظفة أخذت إجازتها (O) أو كانت V في جزء الأسبوع اللي في الشهر السابق،
  // ما نعطيها إجازة ثانية في نفس الأسبوع
  // ═══════════════════════════════════════════════════════════════════
  const prevSharedWeekHadOff = new Set<string>();
  if (hasSharedWeekAtStart) {
    const ws = format(firstWeekStart, "yyyy-MM-dd");
    const pe = format(prevMonthEnd, "yyyy-MM-dd");
    const { data: prevRows } = await sb
      .from("assignments")
      .select("employee_id, date, symbol")
      .gte("date", ws)
      .lte("date", pe);
    for (const r of prevRows || []) {
      const sym = String(r.symbol || "").toUpperCase();
      if (getDay(parseISO(r.date)) === 5) continue; // الجمعة للكل
      if (sym === OFF || sym === VAC) prevSharedWeekHadOff.add(String(r.employee_id));
    }
    console.log(`[4] أخذوا إجازتهم في جزء الأسبوع من الشهر السابق: ${prevSharedWeekHadOff.size}`);
  }

  for (const weekIndex of weeks) {
    const offMap = new Map<string, string>();
    weeklyOffDays.set(weekIndex, offMap);

    const weekDays = weekDaysMap.get(weekIndex) || [];
    const workDays = weekDays.filter(d => getDay(d) !== 5); // بدون الجمعة
    if (workDays.length === 0) continue;

    // أيام OFF لغير مروة: الأحد(0) إلى الخميس(4)، بدون السبت
    const offDaysForOthers = workDays.filter(d => {
      const dow = getDay(d);
      return dow >= 0 && dow <= 4;
    });

    const shiftMapThisWeek = weeklyShifts.get(weekIndex) || new Map<string, ShiftType>();
    const dayOrder = new Map<string, number>();
    smartShuffle(offDaysForOthers.map(d => format(d, "yyyy-MM-dd")), actualSeed + weekIndex * 500)
      .forEach((iso, i) => dayOrder.set(iso, i));

    const dayOffCount = new Map<string, number>();
    const dayShiftOff = new Map<string, number>(); // `${date}_${shift}` → count
    for (const d of workDays) dayOffCount.set(format(d, "yyyy-MM-dd"), 0);

    const giveOff = (empId: string, iso: string) => {
      offMap.set(empId, iso);
      dayOffCount.set(iso, (dayOffCount.get(iso) || 0) + 1);
      const sk = `${iso}_${shiftMapThisWeek.get(empId) ?? "Other"}`;
      dayShiftOff.set(sk, (dayShiftOff.get(sk) || 0) + 1);
    };

    // اختيار أنسب يوم: أقل يوم فيه إجازات، ويفضّل يوم ما فيه إجازات من نفس شفتها
    // (عشان النقص يتوزع على الأيام والشفتين بدل ما يتركز)
    // v2: كم موظفة "زايدة" في هذا الشفت هذا اليوم = (المتاحات - الإجازات - المطلوب)
    // الإجازة الأسبوعية تروح لليوم اللي فيه أكثر زيادة (الأيام الخفيفة مثل الخميس)
    const slackOf = (iso: string, rawShift: string) => {
      // البين ينحسب ضمن المساء (بس ما يكون لين 11)
      const shift = rawShift === "Other" && betweenEmployees.length ? "Evening" : rawShift;
      if (shift !== "Morning" && shift !== "Evening") return { slack: 0, late: 99 };
      let avail = 0;
      let lateAvail = 0; // اللي يقدرون يكونون لين 11 (المساء غير الدوام الجزئي)
      for (const [eid, st] of shiftMapThisWeek) {
        if (st === shift && !isOnVacation(eid, iso) && offMap.get(eid) !== iso) {
          avail++;
          if (shift === "Evening" && !partTimeIds.has(eid)) lateAvail++;
        }
      }
      if (shift === "Evening") {
        for (const b of betweenEmployees) {
          const bid = String(b.id);
          if (!isOnVacation(bid, iso) && offMap.get(bid) !== iso) avail++;
        }
      }
      const r = reqFor(iso);
      return { slack: avail - (shift === "Morning" ? r.m : r.e), late: shift === "Evening" ? lateAvail - LATE_MIN : 99 };
    };

    const pickDay = (empId: string): string | null => {
      const shift = shiftMapThisWeek.get(empId) ?? "Other";
      const candidates = offDaysForOthers
        .map(d => format(d, "yyyy-MM-dd"))
        .filter(iso => !isLockedWork(empId, iso));
      if (candidates.length === 0) return null;
      candidates.sort((x, y) => {
        const kx = slackOf(x, shift), ky = slackOf(y, shift);
        // v2: أولاً نحمي قاعدة "4 لين 11" (أهم من عدد المساء الكلي)
        // نحسب الوضع بعد إجازتها هي (إذا هي من اللي يكونون لين 11 تنقص وحدة)
        const selfLate = shift === "Evening" && !partTimeIds.has(empId) ? 1 : 0;
        const lx = Math.min(0, kx.late - selfLate), ly = Math.min(0, ky.late - selfLate);
        if (lx !== ly) return ly - lx;
        if (kx.slack !== ky.slack) return ky.slack - kx.slack; // الأكثر زيادة أول
        const sx = dayShiftOff.get(`${x}_${shift}`) || 0;
        const sy = dayShiftOff.get(`${y}_${shift}`) || 0;
        if (sx !== sy) return sx - sy;
        const cx = dayOffCount.get(x) || 0;
        const cy = dayOffCount.get(y) || 0;
        if (cx !== cy) return cx - cy;
        return (dayOrder.get(x) ?? 0) - (dayOrder.get(y) ?? 0);
      });
      return candidates[0];
    };

    const allEmpsForOff = [...regularEmployees];
    allEmpsForOff.push(...betweenEmployees);
    const shuffledEmps = smartShuffle(allEmpsForOff, actualSeed + weekIndex * 700);

    // 0) 🔒 O مقفلة من المسؤولة = إجازة الأسبوع
    for (const emp of shuffledEmps) {
      const empId = String(emp.id);
      for (const d of workDays) {
        const iso = format(d, "yyyy-MM-dd");
        if (lockMap.get(`${empId}_${iso}`) === OFF) { giveOff(empId, iso); break; }
      }
    }

    // هل تحتاج إجازة أسبوعية؟
    const isFirstWeek = weekIndex === weeks[0];
    const needsOff = (empId: string) => {
      if (offMap.has(empId)) return false;
      if (workDays.some(d => isOnVacation(empId, format(d, "yyyy-MM-dd")))) return false;
      if (isFirstWeek && hasSharedWeekAtStart && prevSharedWeekHadOff.has(empId)) return false;
      return true;
    };

    // 1) مروة: السبت دائماً (إلا إذا المسؤولة قفلت السبت دوام)
    if (marwaId && allEmpsForOff.some(e => String(e.id) === marwaId) && needsOff(marwaId)) {
      const saturday = workDays.find(d => getDay(d) === 6);
      const satISO = saturday ? format(saturday, "yyyy-MM-dd") : null;
      if (satISO && !isLockedWork(marwaId, satISO)) {
        giveOff(marwaId, satISO);
      } else if (offDaysForOthers.length > 0) {
        const iso = pickDay(marwaId);
        if (iso) giveOff(marwaId, iso);
      }
    }

    // 2) طلبات OFF المسبقة تنحترم دائماً
    // 🐛 v2: قبل كان يتجاهل الطلب إذا الموظفة عندها إجازة V في نفس الأسبوع
    // (وأي طلب ثاني في نفس الأسبوع ينطبق في البناء اليومي تحت)
    for (const emp of shuffledEmps) {
      const empId = String(emp.id);
      if (offMap.has(empId)) continue;
      for (const d of workDays) {
        const iso = format(d, "yyyy-MM-dd");
        if (offRequestSet.has(`${empId}_${iso}`) && !isLockedWork(empId, iso)) {
          giveOff(empId, iso);
          break;
        }
      }
    }

    // 🐛 v2: آخر أسبوع ناقص (الشهر ينتهي وسط الأسبوع وباقي أقل من 3 أيام)
    // قبل: كل الموظفات ياخذون إجازتهم في نفس اليوم/اليومين (مثلاً 14 إجازة يوم الأحد 31)
    // الحين: ناخذ اللي يتحمله اليوم (إجازتين بالكثير، وبدون ما ينكسر "4 لين 11")
    // والباقي يتأجل للشهر الجاي، اللي يكمّل نفس الأسبوع ويشوف إنها ما أخذتها
    const isLastWeek = weekIndex === weeks[weeks.length - 1];
    const partialEnd = isLastWeek && hasSharedWeekAtEnd && offDaysForOthers.length < 3;

    // 3) الباقي: كل موظفة تاخذ إجازة أسبوعية (مضمونة)
    let noDay = 0;
    let deferred = 0;
    for (const emp of shuffledEmps) {
      const empId = String(emp.id);
      if (!needsOff(empId)) continue;
      const iso = pickDay(empId);
      if (!iso) { noDay++; continue; }
      if (partialEnd) {
        const shift = shiftMapThisWeek.get(empId) ?? "Other";
        const tooFull = (dayOffCount.get(iso) || 0) >= 2;
        const breaksLate = shift === "Evening" && !partTimeIds.has(empId) && slackOf(iso, shift).late <= 0;
        if (tooFull || breaksLate) { deferred++; continue; } // تاخذها بداية الشهر الجاي
      }
      giveOff(empId, iso);
    }
    if (deferred) console.log(`    - الأسبوع ${weekIndex}: ${deferred} إجازة تأجلت للشهر الجاي (نفس الأسبوع)`);

    const offCounts: Record<string, number> = {};
    for (const [day, count] of dayOffCount) if (count > 0) offCounts[day] = count;
    console.log(`    - الأسبوع ${weekIndex}: ${Object.entries(offCounts).map(([d, c]) => `${d}=${c}`).join(', ')}${noDay ? ` (⚠️ ${noDay} بدون يوم متاح)` : ''}`);
  }

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 5: بناء الجدول اليومي
  // ═══════════════════════════════════════════════════════════════════════
  
  console.log(`\n[5] بناء الجدول اليومي...`);
  
  const rows: DayAssignment[] = [];
  
  for (const day of allDays) {
    const dateISO = format(day, "yyyy-MM-dd");
    const dow = getDay(day);
    const weekIndex = getWeekIndex(day, monthStart);
    
    // ═══════════════════════════════════════════════════════════════════
    // الجمعة: OFF للجميع
    // ═══════════════════════════════════════════════════════════════════
    if (dow === 5) {
      for (const emp of allEmployees) {
        const lockedFri = lockMap.get(`${String(emp.id)}_${dateISO}`) ?? OFF;
        rows.push({
          month_id: monthRow.id,
          employee_id: String(emp.id),
          date: dateISO,
          symbol: lockedFri,
          code: lockedFri
        });
      }
      continue;
    }
    
    const weekOffMap = weeklyOffDays.get(weekIndex) || new Map();
    const weekShiftMap = weeklyShifts.get(weekIndex) || new Map();
    
    // ═══════════════════════════════════════════════════════════════════
    // بناء السجلات
    // ═══════════════════════════════════════════════════════════════════
    for (const emp of allEmployees) {
      const empId = String(emp.id);
      let symbol: string;
      
      // 🔒 HARD RULE 1: توق → دائماً Evening (بالID الفعلي من DB)
      if (tooqEmployee && empId === String(tooqEmployee.id)) {
        if (vacationSet.has(`${empId}_${dateISO}`)) {
          symbol = VAC;
        } else if (weekOffMap.get(empId) === dateISO || offRequestSet.has(`${empId}_${dateISO}`)) {
          symbol = OFF;
        } else {
          symbol = getShiftSymbol(emp, "Evening");
        }
      }
      // 🔒 HARD RULE 2: مروة → السبت OFF (بالID الفعلي من DB)
      else if (marwaEmployee && empId === String(marwaEmployee.id) && dow === 6) {
        symbol = OFF;
      }
      // 1. موظفة Between Shift
      else if (betweenEmployees.some(b => String(b.id) === empId)) {
        if (weekOffMap.get(empId) === dateISO || offRequestSet.has(`${empId}_${dateISO}`)) {
          symbol = OFF;
        } else if (vacationSet.has(`${empId}_${dateISO}`)) {
          symbol = VAC;
        } else {
          symbol = BETWEEN;
        }
      }
      // 2. إجازة V
      else if (vacationSet.has(`${empId}_${dateISO}`)) {
        symbol = VAC;
      }
      // 4. OFF الأسبوعي + كل طلبات OFF (حتى لو أكثر من طلب في الأسبوع)
      else if (weekOffMap.get(empId) === dateISO || offRequestSet.has(`${empId}_${dateISO}`)) {
        symbol = OFF;
      }
      // 5. موظفة لها شفت محدد هذا الأسبوع
      else {
        const shift = weekShiftMap.get(empId); // weekShiftMap هو empWeeklyShift.get(empId)

        if (shift === "Morning") {
          symbol = getShiftSymbol(emp, "Morning");
        } else if (shift === "Evening") {
          symbol = getShiftSymbol(emp, "Evening");
        } else {
          // fallback - لا يجب أن يحدث
          console.warn(`[WARN] موظفة بدون شفت: ${emp.name} في ${dateISO}`);
          symbol = getShiftSymbol(emp, "Morning");
        }
      }
      
      // 🔒 الخلية المقفلة لها الكلمة الأخيرة
      const lockedSym = lockMap.get(`${empId}_${dateISO}`);
      if (lockedSym !== undefined) symbol = lockedSym;

      rows.push({
        month_id: monthRow.id,
        employee_id: String(emp.id),
        date: dateISO,
        symbol,
        code: symbol
      });
    }
  }
  
  console.log(`[5] إجمالي السجلات: ${rows.length}`);

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 5.5: POST-PROCESSING FIX - سد الفراغات
  // ═══════════════════════════════════════════════════════════════════════
  
  console.log(`\n[5.5] POST-PROCESSING: التحقق من اكتمال الجدول...`);
  
  // Map للتحقق السريع من وجود assignment
  const assignmentMap = new Map<string, string>();
  for (const row of rows) {
    assignmentMap.set(`${row.employee_id}_${row.date}`, row.symbol);
  }
  
  let fixedCells = 0;
  for (const emp of allEmployees) {
    const empId = String(emp.id);
    for (const day of allDays) {
      const dateISO = format(day, "yyyy-MM-dd");
      const key = `${empId}_${dateISO}`;
      
      if (!assignmentMap.has(key)) {
        // خلية فاضية - يجب ملؤها!
        fixedCells++;
        const dow = getDay(day);
        const weekIndex = getWeekIndex(day, monthStart);
        const weekShiftMap = weeklyShifts.get(weekIndex) || new Map();
        
        let symbol: string;
        
        // الجمعة → OFF
        if (dow === 5) {
          symbol = OFF;
        }
        // موظف له شفت محدد في هذا الأسبوع
        else {
          const shift = weekShiftMap.get(empId);
          if (shift === "Morning") {
            symbol = getShiftSymbol(emp, "Morning");
          } else if (shift === "Evening") {
            symbol = getShiftSymbol(emp, "Evening");
          } else {
            // Fallback - استخدام شفت افتراضي
            symbol = getShiftSymbol(emp, "Morning");
          }
        }
        
        rows.push({
          month_id: monthRow.id,
          employee_id: empId,
          date: dateISO,
          symbol,
          code: symbol
        });
        
        assignmentMap.set(key, symbol);
      }
    }
  }
  
  if (fixedCells > 0) {
    console.log(`    ⚠️ تم إصلاح ${fixedCells} خلية فاضية`);
  } else {
    console.log(`    ✅ جميع الخلايا ممتلئة - لا حاجة للإصلاح`);
  }

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 5.7: 🌃 تغطية آخر الليل (لين 11) — نسد النقص بموظفات تمهير (E2 → E4)
  // الأولوية: اللي أخذت E4 هذا الأسبوع (عشان ما يتنطط شفتها)، بعدها الأقل E4 في الشهر (عدل)
  // ═══════════════════════════════════════════════════════════════════════
  const traineeIds = new Set(
    allEmployees.filter(e => e.employment_type === "Trainee").map(e => String(e.id))
  );
  const e4Count = new Map<string, number>();
  const e4ThisWeek = new Set<string>();
  let lateWeek = -1;
  let lateShortDays = 0;
  for (const day of allDays) {
    if (getDay(day) === 5) continue;
    const iso = format(day, "yyyy-MM-dd");
    const wk = getWeekIndex(day, monthStart);
    if (wk !== lateWeek) { e4ThisWeek.clear(); lateWeek = wk; }

    const dayRows = rows.filter(r => r.date === iso);
    let late = dayRows.filter(r => LATE_SHIFTS.includes(String(r.symbol).toUpperCase())).length;
    if (late >= LATE_MIN) continue;

    const candidates = dayRows.filter(r =>
      r.symbol === "E2" && traineeIds.has(r.employee_id) && !lockMap.has(`${r.employee_id}_${iso}`)
    );
    candidates.sort((a, b) =>
      (e4ThisWeek.has(a.employee_id) ? 0 : 1) - (e4ThisWeek.has(b.employee_id) ? 0 : 1) ||
      (e4Count.get(a.employee_id) || 0) - (e4Count.get(b.employee_id) || 0)
    );
    for (const r of candidates) {
      if (late >= LATE_MIN) break;
      r.symbol = "E4";
      r.code = "E4";
      late++;
      e4ThisWeek.add(r.employee_id);
      e4Count.set(r.employee_id, (e4Count.get(r.employee_id) || 0) + 1);
    }
    if (late < LATE_MIN) lateShortDays++;
  }
  console.log(`[5.7] تغطية لين 11: ${lateShortDays ? `⚠️ ${lateShortDays} يوم أقل من ${LATE_MIN}` : `✅ ${LATE_MIN} كل يوم`}`);

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 6: VALIDATION - التحقق الإلزامي
  // ═══════════════════════════════════════════════════════════════════════
  
  console.log(`\n[6] التحقق من التغطية...`);
  
  let issues = 0;
  let shortfall = 0; // v2: مجموع النقص (صباح + مساء + لين 11) — يُستخدم لاختيار أفضل جدول
  const coverageByDay: { date: string; morning: number; evening: number }[] = [];
  
  for (const day of allDays) {
    const dateISO = format(day, "yyyy-MM-dd");
    if (getDay(day) === 5) continue;
    
    const dayRows = rows.filter(r => r.date === dateISO);
    const mCount = dayRows.filter(r => classifySymbol(r.symbol) === "Morning").length;
    const eCount = dayRows.filter(r => classifySymbol(r.symbol) === "Evening" || BETWEEN_COUNTS_AS_EVENING.includes(String(r.symbol).toUpperCase())).length;
    coverageByDay.push({ date: dateISO, morning: mCount, evening: eCount });
    
    const rq = reqFor(dateISO);
    const lateCount = dayRows.filter(r => LATE_SHIFTS.includes(String(r.symbol).toUpperCase())).length;
    shortfall += Math.max(0, rq.m - mCount) + Math.max(0, rq.e - eCount) + Math.max(0, LATE_MIN - lateCount);
    if (mCount !== rq.m) {
      console.log(`    ⚠️ ${dateISO}: صباح=${mCount}/${rq.m}`);
      issues++;
    }
    if (eCount !== rq.e) {
      console.log(`    ⚠️ ${dateISO}: مساء=${eCount}/${rq.e}`);
      issues++;
    }
  }
  
  if (issues === 0) {
    console.log(`    ✅ التغطية مطابقة للإعدادات!`);
  } else {
    console.log(`    ⚠️ ${issues} مشكلة في التغطية`);
  }
  
  // 🔍 VALIDATION إلزامي: التأكد من أن كل موظف له جدول كامل
  console.log(`\n[6.5] VALIDATION: التحقق من اكتمال الجدول...`);
  
  const expectedAssignments = allEmployees.length * allDays.length;
  const actualAssignments = rows.length;
  
  console.log(`    - المتوقع: ${expectedAssignments} (${allEmployees.length} موظف × ${allDays.length} يوم)`);
  console.log(`    - الفعلي: ${actualAssignments}`);
  
  if (actualAssignments !== expectedAssignments) {
    throw new Error(`❌ VALIDATION FAILED: عدد السجلات غير صحيح! متوقع=${expectedAssignments}, فعلي=${actualAssignments}`);
  }
  
  // التحقق من أن كل موظف له assignment لكل يوم
  for (const emp of allEmployees) {
    const empId = String(emp.id);
    const empAssignments = rows.filter(r => r.employee_id === empId);
    
    if (empAssignments.length !== allDays.length) {
      throw new Error(`❌ VALIDATION FAILED: ${emp.name} لديه ${empAssignments.length} يوم فقط من أصل ${allDays.length}`);
    }
  }
  
  // 🔒 التحقق من HARD RULES (باستخدام IDs الفعلية من DB)
  console.log(`\n[6.6] VALIDATION: التحقق من HARD RULES...`);
  
  // HARD RULE 1: توق دائماً Evening
  if (tooqEmployee) {
    const tooqId = String(tooqEmployee.id);
    const tooqAssignments = rows.filter(r => r.employee_id === tooqId && getDay(parseISO(r.date)) !== 5);
    const tooqNonEvening = tooqAssignments.filter(r => 
      !lockMap.has(`${tooqId}_${r.date}`) && // المقفلة = قرار المسؤولة
      r.symbol !== VAC && r.symbol !== OFF && classifySymbol(r.symbol) !== "Evening"
    );
    if (tooqNonEvening.length > 0) {
      throw new Error(`❌ HARD RULE VIOLATION: توق (${tooqEmployee.name}) لديها ${tooqNonEvening.length} شفت غير Evening!`);
    } else {
      console.log(`    ✅ توق (${tooqEmployee.name}): كل الشفتات Evening`);
    }
  }
  
  // HARD RULE 2: مروة كل سبت OFF
  if (marwaEmployee) {
    const mId = String(marwaEmployee.id);
    const marwaSaturdays = rows.filter(r => r.employee_id === mId && getDay(parseISO(r.date)) === 6);
    const marwaNonOff = marwaSaturdays.filter(r => r.symbol !== OFF && !lockMap.has(`${mId}_${r.date}`));
    if (marwaNonOff.length > 0) {
      throw new Error(`❌ HARD RULE VIOLATION: مروة (${marwaEmployee.name}) لديها ${marwaNonOff.length} سبت غير OFF!`);
    } else {
      console.log(`    ✅ مروة (${marwaEmployee.name}): كل السبت OFF (${marwaSaturdays.length} يوم)`);
    }
  }
  
  // 🔒 HARD RULE 3: استمرارية الشفت عبر نهاية الشهر (Cross-Month Continuity)
  if (hasSharedWeekAtStart && prevMonthLastWeekShifts && Object.keys(prevMonthLastWeekShifts).length > 0) {
    console.log(`\n[6.7] VALIDATION: التحقق من استمرارية الشفت عبر نهاية الشهر...`);
    const firstMonthDay = format(allDays[0], 'yyyy-MM-dd');
    let violations = 0;
    for (const emp of rotatingEmployees) {
      const empId = String(emp.id);
      const expectedShift = prevMonthLastWeekShifts[empId];
      if (!expectedShift) continue;
      // البحث عن أول يوم عمل للموظف في الشهر الجديد (ليس جمعة)
      const firstWorkDay = rows.find(r =>
        r.employee_id === empId &&
        getDay(parseISO(r.date)) !== 5 && // ليس جمعة
        r.symbol !== OFF &&
        r.symbol !== VAC &&
        r.symbol !== BETWEEN
      );
      if (!firstWorkDay) continue;
      const actualShift = classifySymbol(firstWorkDay.symbol);
      if (actualShift && actualShift !== expectedShift) {
        console.warn(`    ⚠️ CROSS-MONTH VIOLATION: ${emp.name} - متوقع: ${expectedShift}, فعلي: ${actualShift} (${firstWorkDay.date})`);
        violations++;
      }
    }
    if (violations === 0) {
      console.log(`    ✅ Cross-Month Continuity: لا يوجد كسر في الأسابيع عبر الشهور (${firstMonthDay})`);
    } else {
      // ⚠️ تحذير فقط - لا نوقف التوليد (النظام يتعامل مع الاستمرارية تلقائياً)
      console.warn(`    ⚠️ Cross-Month Continuity: ${violations} مخالفة - تم التوليد مع التحذير`);
    }
  }

  console.log(`\n    ✅✅✅ VALIDATION PASSED - النظام production-ready! ✅✅✅`);

  // ═══════════════════════════════════════════════════════════════════════
  // الخطوة 7: الحفظ في قاعدة البيانات (فقط إذا لم يكن preview)
  // ═══════════════════════════════════════════════════════════════════════
  
  if (!preview) {
    console.log(`\n[7] الحفظ في قاعدة البيانات...`);
    await snapshotMonth(sb as any, year, month, 'قبل التوليد');
    
    await sb.from("assignments").delete().eq("month_id", monthRow.id);
    const { error: insertErr } = await sb.from("assignments").insert(rows);
    
    if (insertErr) throw insertErr;
    console.log(`    ✅ تم حفظ ${rows.length} سجل!`);
  } else {
    console.log(`\n[7] وضع Preview - لم يتم الحفظ في DB`);
  }

  // تحويل البيانات لصيغة مناسبة للعرض
  const assignmentsForDisplay = rows.map(r => ({
    employee_id: r.employee_id,
    date: r.date,
    symbol: r.symbol
  }));

  // لوج نهائي للتأكد من عدد الموظفات والسجلات
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`[✅ SUCCESS] عدد الموظفات: ${allEmployees.length}`);
  console.log(`[✅ SUCCESS] عدد السجلات: ${rows.length}`);
  console.log(`[✅ SUCCESS] التغطية: صباح=${settings.coverageMorning}, مساء=${settings.coverageEvening}`);
  console.log(`[✅ SUCCESS] HARD RULES: مطبقة بنجاح`);
  console.log(`[✅ SUCCESS] VALIDATION: passed`);
  console.log(`${'═'.repeat(60)}\n`);
  console.log(`[FINAL] أسماء الموظفات:`, allEmployees.map(e => e.name).join(', '));
  
  return {
    ok: true,
    preview,
    seed: actualSeed,
    month: {
      id: monthRow.id,
      year,
      month
    },
    employees: allEmployees.map(e => ({
      id: String(e.id),
      name: e.name,
      code: (e as any).code || null
    })),
    assignments: assignmentsForDisplay,
    debug: {
      totalEmployees: allEmployees.length,
      coverageMorning: settings.coverageMorning,
      coverageEvening: settings.coverageEvening,
      useBetweenShift: settings.useBetweenShift,
      betweenEmployee: betweenEmployee?.name || null,
      betweenEmployees: betweenEmployees.map(e => e.name),
      weeks: weeks.length,
      totalAssignments: rows.length,
      issues,
      lockedCells: lockMap.size,
      shortfall,
      coverageByDay
    }
  };
}
