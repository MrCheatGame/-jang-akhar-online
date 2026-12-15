# فرمانده جهان — بخش آنلاین (Cloudflare)

## ساختار
- `backend/` — Cloudflare Worker + D1 (دیتابیس) + Durable Objects (مچ‌میکینگ، لابی، اتاق بازی)
- `client/online.js`, `online.css` — رابط آنلاین که داخل بازی تزریق می‌شود
- `dist/index.html` — بازی شما + بخش آنلاین (ساخته‌شده با `tools/build.py`)
- `tools/extract-catalog.mjs` — کشورها/شهرها را از index.html می‌خواند و `backend/src/gamedata.js` را می‌سازد

## استقرار (یک‌بار)
```bash
cd backend && npm install
npx wrangler login
npx wrangler d1 create commander-db          # database_id را در wrangler.toml بگذارید
npm run db:init                               # ساخت جدول‌ها روی دیتابیس واقعی
# فایل‌های جانبی بازی (three.min.js، logo.png و ...) را کنار dist/index.html بگذارید
npx wrangler deploy
```
بازی و API روی یک دامنه سرو می‌شوند (`/api/*` = Worker، بقیه = فایل‌های `dist`).

## تغییر بازی و ساخت دوباره
```bash
python3 tools/build.py مسیر/index-اصلی.html dist/index.html
```
(اگر کشورها یا شهرهای بازی عوض شد: `node tools/extract-catalog.mjs مسیر/index-اصلی.html`)

## اقتصاد (همه در `backend/src/catalog.js`)
سکهٔ شروع ۵۰۰ · اتحاد ۱۰۰۰ · جایزه دوئل ۱۰۰ / تیمی ۳۰۰ · کشور رایگان = یک شهر و قدرت ۳۰ تا ۵۰ · قیمت کشور بر اساس قدرت · قیمت یگان‌های ویژه · بسته‌های سکه.

## ذخیرهٔ اطلاعات (ضد پریدن سکه)
- همهٔ تغییرات سکه فقط سمت سرور و داخل یک batch اتمیک D1 انجام می‌شود (کسر سکه + تراکنش + آیتم). موجودی هرگز منفی نمی‌شود (`CHECK`).
- هر تغییر یک ردیف در `transactions` دارد (دفتر کل). کلید یکتای `idem_key` از ثبت دوبارهٔ خرید/جایزه جلوگیری می‌کند.
- خریدها (`owned_items`)، برد/باخت/آمار، تنظیمات، دوستان، اتحاد، تاریخچهٔ بازی‌ها همه در D1 هستند و با ورود هر دستگاه برمی‌گردند.
- D1 به‌صورت خودکار Time Travel (بازگردانی تا ۳۰ روز) دارد: `wrangler d1 time-travel info commander-db`.

## اتصال مایکت (وقتی طرح را تأیید کردید)
1. در `wrangler.toml`: `IAP_ENABLED = "1"` و `MYKET_PACKAGE = "نام.پکیج.شما"`
2. `npx wrangler secret put MYKET_ACCESS_TOKEN` (توکن توسعه‌دهنده از پنل مایکت)
3. `sku`های `COIN_PACKS` در `catalog.js` را با شناسهٔ محصولات درون‌برنامه‌ای مایکت یکی کنید.
4. در اپ اندروید (WebView) تابع زیر را به صفحه بدهید:
   `window.CommanderPay = { purchase: sku => Promise<{ purchaseToken }> }`
   کلاینت توکن را به `POST /api/iap/verify` می‌فرستد؛ سرور با مایکت راستی‌آزمایی می‌کند و سکه را فقط یک‌بار واریز می‌کند.
5. `window.ONLINE_RATE_URL` را برای دکمهٔ «امتیاز دهی» به لینک مایکت بگذارید.
⚠️ آدرس API راستی‌آزمایی مایکت در `backend/src/iap.js` باید با مستند رسمی مایکت تطبیق داده شود (با سرور واقعی آزمایش نشده).

## تست
```bash
cd backend && npm test        # ۱۹ تست منطق سرور (SQLite به‌جای D1)
```
