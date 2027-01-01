'use client';

/**
 * v2: نسخة الطباعة / PDF — نفس شكل الجدول الرسمي لمركز الاتصالات
 * (صفحة A4 بالعرض، ترويسة المستشفى، صف العدد صباح*مساء، جدول الرموز بالأوقات، خانات التوقيع).
 * تظهر في الطباعة بس (print-only)، والجدول العادي يختفي في الطباعة.
 */

type Emp = { id: string | number; name: string; code?: string | number | null };

const COLORS: Record<string, string> = {
  MA1: '#FEF3C7', MA2: '#FEF3C7', M2: '#FFF2A8', PT4: '#FFE699', PT3: '#FFE699',
  EA1: '#DBEAFE', E1: '#DBEAFE', E2: '#C7DBF5', E3: '#DBEAFE', E4: '#DBEAFE', E5: '#DBEAFE', MA4: '#DBEAFE', EA3: '#DBEAFE', EA5: '#DBEAFE',
  PT5: '#9FC5E8',
  B: '#E3D7F5', B1: '#E3D7F5', BT1: '#CCFBF1', BT2: '#CCFBF1', MA3: '#CCFBF1',
  ED1: '#CCFBF1', ED2: '#CCFBF1', ED3: '#CCFBF1',
  V: '#FEE2E2', O: '#F1F5F9',
};
const FRI = '#BFBFBF';
const DAY_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

// جدول الرموز المعتمد (نفس الملف الرسمي)
const LEGEND: Array<Array<[string, string]>> = [
  [['MA1', '07:00AM - 04:00PM'], ['MA2', '08:00AM - 05:00PM'], ['EA1', '02:00PM - 11:00PM'], ['MA4', '12:00PM - 09:00PM'], ['V', 'Vacation'], ['O', 'OFF']],
  [['PT4', '08:00AM - 12:00PM'], ['PT5', '05:00PM - 09:00PM'], ['EA3', '01:00PM - 10:00PM'], ['B', '11:00AM - 08:00PM'], ['B1', '12:00PM - 09:00PM'], ['EA5', '01:00PM - 10:00PM']],
  [['M2', '07:00AM - 03:00PM'], ['E1', '01:00PM - 09:00PM'], ['E2', '02:00PM - 10:00PM'], ['E3', '12:00PM - 08:00PM'], ['E4', '03:00PM - 11:00PM']],
  [['Ed1', '11:00AM - 07:00PM'], ['Ed2', '01:00PM - 09:00PM'], ['Ed3', '10:00AM - 06:00PM']],
];

export default function PrintSheet({
  year, month, employees, grid, counts,
}: {
  year: number;
  month: number;
  employees: Emp[];
  grid: Record<string, Record<string, string>>;
  counts: Record<string, { m: number; e: number }>;
}) {
  const days = new Date(year, month, 0).getDate();
  const iso = (d: number) => `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const dow = (d: number) => new Date(year, month - 1, d).getDay();
  const dayList = Array.from({ length: days }, (_, i) => i + 1);
  const today = new Date();
  const issued = `${today.getDate()} ${today.toLocaleDateString('en-US', { month: 'long' })} ${today.getFullYear()}`;

  // خلايا صف الموظفة: إجازة V متصلة (3 أيام أو أكثر) تنعرض خلية وحدة مكتوب فيها Vacation
  const rowCells = (empId: string) => {
    const out: Array<{ d: number; span: number; sym: string }> = [];
    let d = 1;
    while (d <= days) {
      const sym = String(grid[empId]?.[iso(d)] ?? '').toUpperCase();
      if (sym === 'V') {
        let e = d;
        while (e + 1 <= days && String(grid[empId]?.[iso(e + 1)] ?? '').toUpperCase() === 'V') e++;
        const span = e - d + 1;
        if (span >= 3) { out.push({ d, span, sym: 'Vacation' }); d = e + 1; continue; }
      }
      out.push({ d, span: 1, sym });
      d++;
    }
    return out;
  };

  return (
    <div className="print-only print-sheet" dir="ltr">
      {/* الترويسة */}
      <div className="ps-head">
        <div className="ps-side">
          <div className="ps-en">MAKKAH MEDICAL CENTER</div>
          <table className="ps-info">
            <tbody>
              <tr><td className="ps-k">Department</td><td colSpan={3}>CALL CENTER</td></tr>
              <tr><td className="ps-k">Month</td><td>{month}</td><td className="ps-k">year</td><td>{year}</td></tr>
            </tbody>
          </table>
        </div>
        <div className="ps-center">
          <div className="ps-logo-ar">مركز مكة الطبي</div>
          <div className="ps-logo-en">Makkah Medical Center</div>
        </div>
        <div className="ps-side ps-right">
          <div className="ps-ar">مستشفى مركز مكة الطبي</div>
          <table className="ps-info" dir="rtl">
            <tbody>
              <tr><td className="ps-k">القسم</td><td colSpan={3}>مركز الاتصالات</td></tr>
              <tr><td className="ps-k">الشهر</td><td>{month}</td><td className="ps-k">السنة</td><td>{year}</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* الجدول */}
      <table className="ps-grid">
        <colgroup>
          <col style={{ width: '30mm' }} />
          <col style={{ width: '9mm' }} />
          {dayList.map(d => <col key={d} />)}
        </colgroup>
        <thead>
          <tr>
            <th className="ps-name-h">DAYS &amp; DATE</th>
            <th rowSpan={3} className="ps-id-h">ID</th>
            {dayList.map(d => <th key={d} style={dow(d) === 5 ? { background: FRI } : undefined}>{DAY_EN[dow(d)]}</th>)}
          </tr>
          <tr>
            <th rowSpan={2} className="ps-name-h">NAME</th>
            {dayList.map(d => <th key={d} style={dow(d) === 5 ? { background: FRI } : undefined}>{d}</th>)}
          </tr>
          <tr>
            {dayList.map(d => {
              const c = counts[iso(d)];
              const off = dow(d) === 5 || !c;
              return <th key={d} className={off ? 'ps-count ps-off' : 'ps-count'} style={dow(d) === 5 ? { background: FRI } : undefined}>{off ? 'O' : `${c.m}*${c.e}`}</th>;
            })}
          </tr>
        </thead>
        <tbody>
          {employees.map(emp => (
            <tr key={emp.id}>
              <td className="ps-name">{emp.name}</td>
              <td className="ps-id">{emp.code ?? ''}</td>
              {rowCells(String(emp.id)).map(({ d, span, sym }) => {
                const bg = sym === 'Vacation' ? '#fff' : dow(d) === 5 && (sym === 'O' || sym === '') ? FRI : COLORS[sym];
                return (
                  <td key={d} colSpan={span} className={sym === 'Vacation' ? 'ps-vac' : undefined} style={bg ? { background: bg } : undefined}>
                    {sym === 'O' ? '*' : sym}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      {/* جدول الرموز + توقيع رئيس القسم */}
      <div className="ps-legend-row">
        <table className="ps-sign-small">
          <tbody>
            <tr><td className="ps-k">رئيس القسم</td></tr>
            <tr><td className="ps-sign-space" /></tr>
          </tbody>
        </table>
        {LEGEND.map((block, i) => (
          <table key={i} className="ps-legend">
            <tbody>
              {block.map(([code, time]) => (
                <tr key={code}>
                  <td className="ps-code" style={{ background: COLORS[code.toUpperCase()] }}>{code}</td>
                  <td>{time}</td>
                </tr>
              ))}
              {i === 2 && <tr><td className="ps-code" /><td>8 Hours</td></tr>}
            </tbody>
          </table>
        ))}
      </div>

      {/* التوقيع والصادر */}
      <div className="ps-foot">
        <table className="ps-sign">
          <tbody>
            <tr><td className="ps-k">مدير الموارد البشرية<br />Director of Human Resources</td></tr>
            <tr><td className="ps-sign-space" /></tr>
          </tbody>
        </table>
        <table className="ps-sign ps-issue">
          <tbody>
            <tr><td className="ps-k">Number - رقم الصادر</td></tr>
            <tr><td className="ps-sign-space-sm" /></tr>
            <tr><td className="ps-k">Issued - محرر في</td></tr>
            <tr><td>{issued}</td></tr>
          </tbody>
        </table>
        <div className="ps-note" dir="rtl">* الرجاء الالتزام بالحضور والانصراف</div>
      </div>
    </div>
  );
}
