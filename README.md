# Countycal (saye)

تقویم دوگانه **شمسی / میلادی** فوق‌سبک برای جامعه ۵۰۰۰ نفره، متصل به ربات تلگرام `@Coutrycalbot` و دیتابیس Supabase.

## ساختار پروژه
- `index.html`: مینی‌اپ تلگرام و وب‌اپ استاتیک (بدون فریم‌ورک، ~11.6 KB gzipped)
- `supabase/migrations/001_init.sql`: ساختار جداول، ایندکس‌ها و سیاست‌های RLS
- `supabase/functions/telegram-webhook/index.ts`: وب‌هوک ربات تلگرام (پشتیبانی از تاریخ شمسی و میلادی)
- `supabase/functions/events-api/index.ts`: API احراز هویت‌شده با `Telegram WebApp initData` برای ثبت و حذف رویداد توسط ادمین

## دستورات ربات
- `/start`: شروع و باز کردن تقویم
- `/today`: رویدادهای امروز
- `/events`: رویدادهای پیش‌رو
- `/myid`: دریافت شناسه عددی تلگرام
- `/new`: افزودن رویداد جدید (ادمین)
- `/delete <id>`: حذف رویداد (ادمین)
- `/admins`: لیست ادمین‌ها (ادمین)
- `/addadmin <tg_id> <name>`: افزودن ادمین (owner)
- `/removeadmin <tg_id>`: حذف ادمین (owner)

## میزبانی مینی‌اپ
کافیست فایل `index.html` را روی **GitHub Pages**، **Cloudflare Pages** یا **Vercel** منتشر کنید.
