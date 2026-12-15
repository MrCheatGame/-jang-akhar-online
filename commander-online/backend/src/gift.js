// کد هدیه — همهٔ کدها و استفاده‌ها فقط در دیتابیس سرور (D1) نگهداری می‌شوند، نه در فایل بازی
import { ApiError, now } from './util.js';

export const GIFT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS gift_codes (
    code TEXT PRIMARY KEY, coins INTEGER NOT NULL CHECK (coins > 0),
    max_uses INTEGER NOT NULL DEFAULT 0,      -- 0 = نامحدود (هر حساب فقط یک‌بار)
    used INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
    expires_at INTEGER NOT NULL DEFAULT 0,    -- 0 = بدون انقضا
    created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS gift_redemptions (
    code TEXT NOT NULL, account_id INTEGER NOT NULL, coins INTEGER NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (code, account_id))`,
];
let ready = false;
async function ensure(db) {
  if (ready) return;
  await db.batch([...GIFT_SCHEMA.map(q => db.prepare(q)),
    db.prepare('INSERT OR IGNORE INTO gift_codes(code,coins,max_uses,used,active,expires_at,created_at) VALUES(?,?,?,?,?,?,?)').bind('AMIN', 1000000, 0, 0, 1, 0, now())]);
  ready = true;
}
export const normCode = s => String(s || '').normalize('NFKC').replace(/[\s\-_]/g, '').toUpperCase().slice(0, 32);

export async function redeemGift(db, accId, raw) {
  const code = normCode(raw);
  if (!/^[A-Z0-9؀-ۿ]{3,32}$/.test(code)) throw new ApiError(400, 'bad_code', 'کد هدیه نامعتبر است');
  await ensure(db);
  const g = await db.prepare('SELECT * FROM gift_codes WHERE code=?').bind(code).first();
  if (!g || !g.active) throw new ApiError(404, 'invalid_code', 'این کد هدیه وجود ندارد یا غیرفعال است');
  const t = now();
  if (g.expires_at && g.expires_at < t) throw new ApiError(410, 'expired_code', 'مهلت استفاده از این کد تمام شده است');
  if (await db.prepare('SELECT 1 x FROM gift_redemptions WHERE code=? AND account_id=?').bind(code, accId).first()) throw new ApiError(409, 'already_used', 'شما قبلاً از این کد استفاده کرده‌اید');
  if (g.max_uses && g.used >= g.max_uses) throw new ApiError(410, 'exhausted_code', 'ظرفیت استفاده از این کد تمام شده است');
  // اتمیک: اگر هر مرحله رد شود هیچ‌چیز تغییر نمی‌کند (تکراری → UNIQUE کل batch را برمی‌گرداند)
  let res;
  try {
    res = await db.batch([
      db.prepare('UPDATE gift_codes SET used=used+1 WHERE code=? AND active=1 AND (max_uses=0 OR used<max_uses) AND (expires_at=0 OR expires_at>=?)').bind(code, t),
      db.prepare('INSERT INTO gift_redemptions(code,account_id,coins,created_at) SELECT ?,?,?,? WHERE changes()=1').bind(code, accId, g.coins, t),
      db.prepare(`INSERT INTO transactions(account_id,kind,amount,balance_after,title,meta,idem_key,created_at)
        SELECT id,'gift',?,coins+?,?,?,?,? FROM accounts WHERE id=? AND banned=0 AND changes()=1`).bind(g.coins, g.coins, 'کد هدیه ' + code, JSON.stringify({ code }), `gift:${code}:${accId}`, t, accId),
      db.prepare('UPDATE accounts SET coins=coins+? WHERE id=? AND banned=0 AND changes()=1').bind(g.coins, accId),
    ]);
  } catch (e) {
    if (/UNIQUE|constraint/i.test(String(e && (e.message || e)))) throw new ApiError(409, 'already_used', 'شما قبلاً از این کد استفاده کرده‌اید');
    throw e;
  }
  if (!res[3].meta.changes) throw new ApiError(409, 'not_redeemed', 'کد قابل استفاده نیست؛ دوباره تلاش کنید');
  return { code, coins: g.coins };
}
