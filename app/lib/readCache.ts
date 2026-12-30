/**
 * v2: نسخة من عميل Supabase تحفظ نتائج القراءة داخل الطلب الواحد.
 *
 * "توليد جدول جديد" يجرّب عدة جداول. بدون هذا، كل محاولة تقرأ الموظفات والإعدادات
 * والطلبات والشهر السابق من قاعدة البيانات من جديد (46 استعلام بدل 11 ≈ 4 أضعاف الوقت).
 *
 * - القراءات (select) تنحفظ بحسب الجدول + الفلاتر، وأول محاولة بس تروح لقاعدة البيانات.
 * - الكتابة (insert / update / delete / upsert) تروح مباشرة بدون حفظ،
 *   إلا upsert على الجداول المذكورة في idempotentUpserts (مثل months، نفس النتيجة كل مرة).
 * - تُستخدم لطلب واحد بس، ما تُشارك بين الطلبات.
 */
const WRITE_OPS = new Set(['insert', 'update', 'delete', 'upsert']);

export function withReadCache<T extends { from: (table: string) => any }>(
  sb: T,
  opts: { idempotentUpserts?: string[] } = {},
): T {
  const cache = new Map<string, Promise<any>>();
  const idempotent = new Set(opts.idempotentUpserts ?? []);

  const makeChain = (table: string, ops: [string, any[]][]): any =>
    new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === 'then') {
            const run = () => {
              let q: any = sb.from(table);
              for (const [name, args] of ops) q = q[name](...args);
              return q;
            };
            const isWrite = ops.some(([n]) => WRITE_OPS.has(n));
            const cacheable = !isWrite || (ops[0]?.[0] === 'upsert' && idempotent.has(table));
            if (!cacheable) {
              const p = Promise.resolve(run());
              return p.then.bind(p);
            }
            const key = table + ':' + JSON.stringify(ops);
            if (!cache.has(key)) cache.set(key, Promise.resolve(run()));
            const p = cache.get(key)!;
            return p.then.bind(p);
          }
          return (...args: any[]) => makeChain(table, [...ops, [prop, args]]);
        },
      },
    );

  return new Proxy(sb, {
    get(target, prop, receiver) {
      if (prop === 'from') return (table: string) => makeChain(table, []);
      return Reflect.get(target, prop, receiver);
    },
  });
}
