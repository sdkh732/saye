// Supabase Edge Function: telegram-webhook
// Handles @Coutrycalbot commands, dual Jalali/Gregorian date parsing,
// guided admin event creation, and Mini App launcher button.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";
const WEBHOOK_SECRET = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || "";
const MINI_APP_URL = Deno.env.get("MINI_APP_URL") || "";

const db = createClient(SUPABASE_URL, SERVICE_KEY);

const CATS: Record<string, { label: string; color: string }> = {
  event:    { label: "🔵 رویداد",   color: "#3b82f6" },
  meeting:  { label: "🟣 جلسه",     color: "#8b5cf6" },
  occasion: { label: "🟢 مناسبت",   color: "#10b981" },
  urgent:   { label: "🔴 فوری",     color: "#ef4444" },
  notice:   { label: "🟠 اطلاعیه",  color: "#f59e0b" },
  birthday: { label: "🎂 تولد",     color: "#b5506e" },
};

const J_MONTHS = ["فروردین","اردیبهشت","خرداد","تیر","مرداد","شهریور","مهر","آبان","آذر","دی","بهمن","اسفند"];
const G_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

// ---------------- Jalaali <-> Gregorian integer math ----------------
const div = (a: number, b: number) => ~~(a / b);
const mod = (a: number, b: number) => a - ~~(a / b) * b;

function jalCal(jy: number) {
  const breaks = [-61,9,38,199,426,686,756,818,1111,1181,1210,1635,2060,2097,2192,2262,2324,2394,2456,3178];
  const gy = jy + 621;
  let leapJ = -14, jp = breaks[0], jm = 0, jump = 0, leap = 0, n = 0;
  for (let i = 1; i < breaks.length; i++) {
    jm = breaks[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ += div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  n = jy - jp;
  leapJ += div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ++;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

function g2d(gy: number, gm: number, gd: number) {
  let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4)
    + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn: number) {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy: number, jm: number, jd: number) {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

function d2j(jdn: number) {
  const gy = d2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy);
  const jdn1f = g2d(gy, 3, r.march);
  let k = jdn - jdn1f;
  if (k >= 0) {
    if (k <= 185) return { jy, jm: 1 + div(k, 31), jd: mod(k, 31) + 1 };
    k -= 186;
  } else {
    jy -= 1;
    k += 179;
    if (r.leap === 1) k += 1;
  }
  return { jy, jm: 7 + div(k, 30), jd: mod(k, 30) + 1 };
}

function toJalali(gy: number, gm: number, gd: number) { return d2j(g2d(gy, gm, gd)); }
function toGregorian(jy: number, jm: number, jd: number) { return d2g(j2d(jy, jm, jd)); }
function toISO(gy: number, gm: number, gd: number) {
  return `${gy}-${String(gm).padStart(2, "0")}-${String(gd).padStart(2, "0")}`;
}

function normalizeDigits(s: string): string {
  return s
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

function formatDualDate(iso: string): string {
  const [gy, gm, gd] = iso.split("-").map(Number);
  const j = toJalali(gy, gm, gd);
  return `${j.jd} ${J_MONTHS[j.jm - 1]} ${j.jy} (${gd} ${G_MONTHS[gm - 1]} ${gy})`;
}

// Accepts Jalali (1405/10/02, 1405-10-02) OR Gregorian (2026-12-23, 2026/12/23)
function parseFlexibleDate(input: string): string | null {
  const clean = normalizeDigits(input.trim()).replace(/[.]/g, "/");
  const m = clean.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (y >= 1300 && y <= 1500) {
    // Jalali
    const g = toGregorian(y, mo, d);
    return toISO(g.gy, g.gm, g.gd);
  }
  if (y >= 1900 && y <= 2200) {
    // Gregorian
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) return null;
    return toISO(y, mo, d);
  }
  return null;
}

// ---------------- Telegram helpers ----------------
async function tgCall(method: string, payload: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

function sendMessage(chatId: number, text: string, extra: Record<string, unknown> = {}) {
  return tgCall("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...extra,
  });
}

function escapeHtml(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function todayISO(): string {
  const now = new Date();
  return now.toISOString().slice(0, 10);
}

async function getAdmin(tgId: number) {
  const { data } = await db
    .from("admins")
    .select("telegram_id, role, display_name, username")
    .eq("telegram_id", tgId)
    .maybeSingle();
  return data;
}

function appButtonMarkup() {
  if (!MINI_APP_URL) return undefined;
  return {
    inline_keyboard: [[{ text: "📅 باز کردن تقویم (Mini App)", web_app: { url: MINI_APP_URL } }]],
  };
}

function formatEventLine(ev: Record<string, unknown>): string {
  const cat = CATS[String(ev.category)] || CATS.event;
  const time = ev.event_time ? ` — 🕒 ${String(ev.event_time).slice(0, 5)}` : "";
  const desc = ev.description ? `\n   ${escapeHtml(String(ev.description))}` : "";
  const link = ev.source_link ? `\n   🔗 <a href="${escapeHtml(String(ev.source_link))}">پیام مرتبط</a>` : "";
  return `${cat.label} <b>#${ev.id}</b> — <b>${escapeHtml(String(ev.title))}</b>${time}\n   📆 ${formatDualDate(String(ev.event_date))}${desc}${link}`;
}

function extractForwardLink(message: Record<string, unknown>): string | null {
  const fChat = message.forward_from_chat as Record<string, unknown> | undefined;
  const fMsgId = message.forward_from_message_id as number | undefined;
  if (fChat && fMsgId) {
    if (fChat.username) return `https://t.me/${fChat.username}/${fMsgId}`;
    const rawId = String(fChat.id || "").replace(/^-100/, "");
    if (rawId) return `https://t.me/c/${rawId}/${fMsgId}`;
  }
  const fo = message.forward_origin as Record<string, unknown> | undefined;
  if (fo && fo.type === "channel" && fo.chat && fo.message_id) {
    const ch = fo.chat as Record<string, unknown>;
    if (ch.username) return `https://t.me/${ch.username}/${fo.message_id}`;
    const rawId = String(ch.id || "").replace(/^-100/, "");
    if (rawId) return `https://t.me/c/${rawId}/${fo.message_id}`;
  }
  return null;
}

async function notifyAllAdmins(ev: Record<string, unknown>) {
  const { data: admins } = await db.from("admins").select("telegram_id");
  if (!admins || !admins.length) return;
  const byLine = ev.submitted_by_name ? `\n👤 ارسال‌کننده: ${escapeHtml(String(ev.submitted_by_name))}` : "";
  const text = `📩 <b>درخواست رویداد جدید (#${ev.id})</b>\n\n${formatEventLine(ev)}${byLine}`;
  const markup = {
    inline_keyboard: [[
      { text: "✅ تایید و انتشار", callback_data: `approve:${ev.id}` },
      { text: "❌ رد", callback_data: `reject:${ev.id}` },
    ]],
  };
  await Promise.allSettled(admins.map((a) => sendMessage(Number(a.telegram_id), text, { reply_markup: markup })));
}

// ---------------- Finalize event creation ----------------
async function saveDraftEvent(
  chatId: number,
  userId: number,
  senderName: string,
  draft: Record<string, unknown>,
  asPending = false,
) {
  const category = CATS[String(draft.category)] ? String(draft.category) : "event";
  const isYearly = category === "birthday" ? true : Boolean(draft.is_yearly);
  const { data, error } = await db
    .from("events")
    .insert({
      title: String(draft.title),
      event_date: String(draft.event_date),
      event_time: draft.event_time ? String(draft.event_time) : null,
      category,
      color: CATS[category].color,
      is_yearly: isYearly,
      status: asPending ? "pending" : "approved",
      source_link: draft.source_link ? String(draft.source_link) : null,
      description: draft.description ? String(draft.description) : null,
      submitted_by_tg_id: asPending ? userId : null,
      submitted_by_name: asPending ? senderName : null,
      created_by_tg_id: asPending ? null : userId,
      created_by_name: asPending ? null : senderName,
    })
    .select()
    .single();

  await db.from("bot_sessions").delete().eq("telegram_id", userId);

  if (error || !data) {
    await sendMessage(chatId, `❌ خطا در ثبت رویداد: ${escapeHtml(error?.message || "unknown")}`);
    return;
  }

  if (asPending) {
    await notifyAllAdmins(data);
    await sendMessage(chatId, `📩 <b>درخواست شما برای ادمین‌ها ارسال شد!</b>\nپس از تایید نهایی، روی تقویم همه نمایش داده می‌شود.\n\n${formatEventLine(data)}`);
    return;
  }

  await sendMessage(
    chatId,
    `✅ <b>رویداد با موفقیت ثبت شد!</b>\n\n${formatEventLine(data)}`,
    appButtonMarkup() ? { reply_markup: appButtonMarkup() } : {},
  );
}

// ---------------- Main Handler ----------------
Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Stalendar Bot OK", { status: 200 });

  if (WEBHOOK_SECRET) {
    const incoming = req.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    if (incoming !== WEBHOOK_SECRET) return new Response("Unauthorized", { status: 401 });
  }

  let update: Record<string, unknown>;
  try {
    update = await req.json();
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  // ---------- Callback Query Handling ----------
  if (update.callback_query) {
    const cq = update.callback_query as Record<string, unknown>;
    const cqId = String(cq.id);
    const from = cq.from as Record<string, unknown>;
    const msg = cq.message as Record<string, unknown>;
    const userId = Number(from.id);
    const chatId = Number((msg.chat as Record<string, unknown>).id);
    const data = String(cq.data || "");

    await tgCall("answerCallbackQuery", { callback_query_id: cqId });

    const admin = await getAdmin(userId);

    // Admin approve / reject pending community SKETCH submission
    if ((data.startsWith("sk_approve:") || data.startsWith("sk_reject:")) && admin) {
      const subId = Number(data.split(":")[1]);
      const approve = data.startsWith("sk_approve:");
      const approverName = admin.display_name || String(from.first_name || "Admin");
      const { data: sub } = await db
        .from("sketch_submissions")
        .select("*")
        .eq("id", subId)
        .maybeSingle();

      if (!sub) {
        await tgCall("editMessageCaption", {
          chat_id: chatId,
          message_id: msg.message_id,
          caption: "⚠️ این درخواست نقاشی پیدا نشد.",
        });
        return new Response("ok");
      }

      await db
        .from("sketch_submissions")
        .update({
          status: approve ? "approved" : "rejected",
          reviewed_by_tg_id: userId,
          reviewed_by_name: approverName,
          reviewed_at: new Date().toISOString(),
        })
        .eq("id", subId);

      if (approve) {
        await db.from("day_sketches").upsert({
          event_date: sub.event_date,
          image_data: sub.image_data,
          updated_by_tg_id: userId,
          updated_by_name: sub.submitted_by_name || approverName,
          updated_at: new Date().toISOString(),
        });
      }

      const cap =
        `🎨 نقاشی روز (#${sub.id}) — ${sub.event_date}\n` +
        `👤 ارسال‌کننده: ${sub.submitted_by_name || "-"}\n\n` +
        (approve ? `✅ تایید و روی تقویم همه منتشر شد توسط ${approverName}` : `❌ رد شد توسط ${approverName}`);

      await tgCall("editMessageCaption", {
        chat_id: chatId,
        message_id: msg.message_id,
        caption: cap,
      });
      return new Response("ok");
    }

    // Admin approve / reject pending community event request
    if ((data.startsWith("approve:") || data.startsWith("reject:")) && admin) {
      const evId = Number(data.split(":")[1]);
      const newStatus = data.startsWith("approve:") ? "approved" : "rejected";
      const approverName = admin.display_name || String(from.first_name || "Admin");
      const { data: updated } = await db
        .from("events")
        .update({
          status: newStatus,
          created_by_tg_id: newStatus === "approved" ? userId : null,
          created_by_name: newStatus === "approved" ? approverName : null,
        })
        .eq("id", evId)
        .select()
        .maybeSingle();

      const label = newStatus === "approved"
        ? `✅ تایید و منتشر شد توسط ${escapeHtml(approverName)}`
        : `❌ رد شد توسط ${escapeHtml(approverName)}`;
      await tgCall("editMessageText", {
        chat_id: chatId,
        message_id: msg.message_id,
        text: `${updated ? formatEventLine(updated) + "\n\n" : ""}${label}`,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      return new Response("ok");
    }

    const { data: sess } = await db
      .from("bot_sessions")
      .select("step, draft")
      .eq("telegram_id", userId)
      .maybeSingle();

    if (data === "cancel") {
      await db.from("bot_sessions").delete().eq("telegram_id", userId);
      await sendMessage(chatId, "لغو شد.");
      return new Response("ok");
    }

    if (!sess) return new Response("ok");
    const draft = (sess.draft || {}) as Record<string, unknown>;
    const isPendingFlow = Boolean(draft._pending);

    if (data === "skip_time" && sess.step === "time") {
      draft.event_time = null;
      await db.from("bot_sessions").update({ step: "category", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(chatId, "دسته‌بندی رویداد را انتخاب کنید:", {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔵 رویداد", callback_data: "cat:event" }, { text: "🟣 جلسه", callback_data: "cat:meeting" }],
            [{ text: "🟢 مناسبت", callback_data: "cat:occasion" }, { text: "🔴 فوری", callback_data: "cat:urgent" }],
            [{ text: "🟠 اطلاعیه", callback_data: "cat:notice" }, { text: "🎂 تولد (سالانه)", callback_data: "cat:birthday" }],
          ],
        },
      });
      return new Response("ok");
    }

    if (data.startsWith("cat:") && sess.step === "category") {
      const cat = data.slice(4);
      if (CATS[cat]) {
        draft.category = cat;
        const nextStep = draft.source_link ? "description" : "source_link";
        await db.from("bot_sessions").update({ step: nextStep, draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
        if (nextStep === "source_link") {
          await sendMessage(chatId, "🔗 اگر پیام مرتبط در کانال یا گروه دارید، <b>لینکش را بفرستید</b> یا <b>همان پیام را فوروارد کنید</b>:", {
            reply_markup: { inline_keyboard: [[{ text: "رد کردن (بدون لینک)", callback_data: "skip_link" }]] },
          });
        } else {
          await sendMessage(chatId, "توضیحات رویداد را بنویسید (یا دکمه رد کردن را بزنید):", {
            reply_markup: { inline_keyboard: [[{ text: "رد کردن (بدون توضیحات)", callback_data: "skip_desc" }]] },
          });
        }
      }
      return new Response("ok");
    }

    if (data === "skip_link" && sess.step === "source_link") {
      await db.from("bot_sessions").update({ step: "description", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(chatId, "توضیحات رویداد را بنویسید (یا دکمه رد کردن را بزنید):", {
        reply_markup: { inline_keyboard: [[{ text: "رد کردن (بدون توضیحات)", callback_data: "skip_desc" }]] },
      });
      return new Response("ok");
    }

    if (data.startsWith("bc:") && sess.step === "bc_channel" && admin) {
      const channel = data.slice(3);
      if (!["bot", "app", "both"].includes(channel)) return new Response("ok");
      const bcText = String(draft.bc_text || "").trim();
      if (!bcText) {
        await db.from("bot_sessions").delete().eq("telegram_id", userId);
        await sendMessage(chatId, "متن خالی بود، لغو شد.");
        return new Response("ok");
      }

      let delivered = 0;
      if (channel === "bot" || channel === "both") {
        const { data: users } = await db.from("bot_users").select("telegram_id");
        const list = (users || []).map((u) => Number(u.telegram_id));
        const formatted = `📢 <b>اطلاعیه Stalendar</b>\n\n${escapeHtml(bcText)}`;
        const markup = appButtonMarkup() ? { reply_markup: appButtonMarkup() } : {};
        for (let i = 0; i < list.length; i += 20) {
          const chunk = list.slice(i, i + 20);
          const results = await Promise.allSettled(chunk.map((tid) => sendMessage(tid, formatted, markup)));
          for (const r of results) {
            if (r.status === "fulfilled" && (r.value as { ok?: boolean })?.ok) delivered++;
          }
        }
      }

      const senderName = admin.display_name || String(from.first_name || "Admin");
      await db.from("broadcasts").insert({
        body: bcText,
        channel,
        sent_by_tg_id: userId,
        sent_by_name: senderName,
        delivered_count: delivered,
      });
      await db.from("bot_sessions").delete().eq("telegram_id", userId);

      const chLabel = channel === "bot" ? "فقط بات" : channel === "app" ? "فقط وب‌اپ (نوتیفیکیشن)" : "هر دو (بات + وب‌اپ)";
      await sendMessage(
        chatId,
        `✅ <b>اطلاع‌رسانی ارسال شد!</b>\n\n• کانال: ${chLabel}` +
          (channel === "bot" || channel === "both" ? `\n• ارسال موفق در بات: <b>${delivered}</b> نفر` : "") +
          (channel === "app" || channel === "both" ? `\n• نوتیفیکیشن وب‌اپ برای همه کاربران فعال شد.` : ""),
      );
      return new Response("ok");
    }

    if (data === "skip_desc" && sess.step === "description") {
      draft.description = draft.description ?? null;
      await saveDraftEvent(chatId, userId, admin?.display_name || String(from.first_name || "کاربر"), draft, isPendingFlow || !admin);
      return new Response("ok");
    }

    return new Response("ok");
  }

  // ---------- Message Handling ----------
  const message = update.message as Record<string, unknown> | undefined;
  if (!message) return new Response("ok");

  const text = String(message.text || message.caption || "").trim();
  const chatId = Number((message.chat as Record<string, unknown>).id);
  const from = message.from as Record<string, unknown>;
  const userId = Number(from.id);
  const firstName = String(from.first_name || "کاربر");
  const fwdLink = extractForwardLink(message);
  if (!text && !fwdLink) return new Response("ok");

  // Track subscriber for future broadcasts (best-effort)
  db.from("bot_users").upsert({
    telegram_id: userId,
    username: from.username ? String(from.username) : null,
    first_name: firstName,
    last_seen_at: new Date().toISOString(),
  }).then(() => {});

  const cmd = text ? text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, "") : "";
  const argStr = text ? text.slice(text.split(/\s+/)[0].length).trim() : "";

  // Public commands
  if (cmd === "/start") {
    // Handle Web App Bot Login deep-link: /start login_<token>
    if (argStr.startsWith("login_")) {
      const loginToken = argStr.slice(6).trim();
      const { data: pending } = await db
        .from("login_sessions")
        .select("token, status")
        .eq("token", loginToken)
        .maybeSingle();
      if (!pending || pending.status !== "pending") {
        await sendMessage(chatId, "⚠️ این لینک ورود منقضی یا قبلاً استفاده شده است. لطفاً دوباره از وب‌اپ دکمه ورود را بزنید.");
        return new Response("ok");
      }
      const randBytes = new Uint8Array(24);
      crypto.getRandomValues(randBytes);
      const sessionToken = Array.from(randBytes).map((b) => b.toString(16).padStart(2, "0")).join("");
      const username = from.username ? String(from.username) : null;
      const { error: uErr } = await db
        .from("login_sessions")
        .update({
          session_token: sessionToken,
          status: "verified",
          telegram_id: userId,
          username,
          display_name: firstName,
          verified_at: new Date().toISOString(),
        })
        .eq("token", loginToken);
      if (uErr) {
        await sendMessage(chatId, "❌ خطا در تایید ورود. لطفاً دوباره تلاش کنید.");
        return new Response("ok");
      }
      await sendMessage(
        chatId,
        `✅ <b>ورود شما با موفقیت تایید شد!</b>\n\nهویت: ${escapeHtml(firstName)}${username ? ` (@${escapeHtml(username)})` : ""}\nشناسه: <code>${userId}</code>\n\nالان می‌توانید به مرورگر/وب‌اپ تقویم برگردید.`,
        appButtonMarkup() ? { reply_markup: appButtonMarkup() } : {},
      );
      return new Response("ok");
    }

    const admin = await getAdmin(userId);
    const adminLines = admin
      ? `\n\n🔐 <b>دستورات ادمین:</b>\n/broadcast — اطلاع‌رسانی همگانی 📢\n/new — ثبت مستقیم رویداد\n/birthday — ثبت تولد سالانه 🎂\n/pending — بررسی درخواست‌های در انتظار تایید\n/delete &lt;id&gt; — حذف رویداد\n/admins — لیست ادمین‌ها`
      : "";
    await sendMessage(
      chatId,
      `سلام ${escapeHtml(firstName)} 👋\nبه تقویم جمعی <b>Stalendar</b> ⭐ خوش آمدید.\n\n` +
        `📌 <b>دستورات عمومی:</b>\n` +
        `/submit — درخواست ثبت رویداد جدید (یا یک پیام را فوروارد کنید!)\n` +
        `/today — رویدادها و تولدهای امروز\n` +
        `/events — رویدادهای پیش‌رو\n` +
        `/myid — دریافت شناسه تلگرام شما` +
        adminLines,
      appButtonMarkup() ? { reply_markup: appButtonMarkup() } : {},
    );
    return new Response("ok");
  }

  // Public event request command (anyone can submit!)
  if (cmd === "/submit") {
    await db.from("bot_sessions").upsert({
      telegram_id: userId,
      step: "title",
      draft: { _pending: true },
      updated_at: new Date().toISOString(),
    });
    await sendMessage(chatId, "📩 <b>درخواست ثبت رویداد جدید</b>\n\nعنوان رویداد را بنویسید (مثلاً: یه نفر سنگ خورد):\n(برای انصراف: /cancel)");
    return new Response("ok");
  }

  if (cmd === "/myid") {
    await sendMessage(chatId, `🆔 شناسه عددی تلگرام شما:\n<code>${userId}</code>`);
    return new Response("ok");
  }

  if (cmd === "/today") {
    const t = todayISO();
    const mmdd = t.slice(5);
    const { data: rows } = await db
      .from("events")
      .select("*")
      .eq("event_date", t)
      .eq("status", "approved")
      .order("event_time", { ascending: true, nullsFirst: false });
    const { data: yearlyRows } = await db
      .from("events")
      .select("*")
      .eq("is_yearly", true)
      .eq("status", "approved");
    const existingIds = new Set((rows || []).map((r) => r.id));
    const recurringToday = (yearlyRows || []).filter((r) => String(r.event_date).slice(5) === mmdd && !existingIds.has(r.id));
    const allToday = [...(rows || []), ...recurringToday];

    if (allToday.length === 0) {
      await sendMessage(chatId, `📅 امروز (${formatDualDate(t)})\nرویدادی ثبت نشده است.`);
    } else {
      await sendMessage(chatId, `📅 <b>رویدادهای امروز</b>\n${formatDualDate(t)}\n\n` + allToday.map(formatEventLine).join("\n\n"));
    }
    return new Response("ok");
  }

  if (cmd === "/events") {
    const t = todayISO();
    const { data: rows } = await db
      .from("events")
      .select("*")
      .eq("status", "approved")
      .gte("event_date", t)
      .order("event_date", { ascending: true })
      .order("event_time", { ascending: true, nullsFirst: false })
      .limit(10);

    if (!rows || rows.length === 0) {
      await sendMessage(chatId, "✨ رویداد پیش‌رویی ثبت نشده است.");
    } else {
      await sendMessage(chatId, `🗓 <b>رویدادهای پیش‌رو</b>\n\n` + rows.map(formatEventLine).join("\n\n"));
    }
    return new Response("ok");
  }

  // Cancel any active flow
  if (cmd === "/cancel") {
    await db.from("bot_sessions").delete().eq("telegram_id", userId);
    await sendMessage(chatId, "فرآیند لغو شد.");
    return new Response("ok");
  }

  // Admin-only commands
  const admin = await getAdmin(userId);
  if (["/new", "/birthday", "/broadcast", "/pending", "/delete", "/admins", "/addadmin", "/removeadmin"].includes(cmd)) {
    if (!admin) {
      await sendMessage(chatId, "⛔ این دستور فقط برای ادمین‌های مجاز فعال است.\nشناسه شما: <code>" + userId + "</code>");
      return new Response("ok");
    }

    if (cmd === "/broadcast") {
      await db.from("bot_sessions").upsert({
        telegram_id: userId,
        step: "bc_text",
        draft: {},
        updated_at: new Date().toISOString(),
      });
      await sendMessage(chatId, "📢 <b>اطلاع‌رسانی همگانی</b>\n\nمتن پیام دلخواه را بنویسید:\n(برای انصراف: /cancel)");
      return new Response("ok");
    }

    if (cmd === "/pending") {
      const { data: pend } = await db
        .from("events")
        .select("*")
        .eq("status", "pending")
        .order("created_at", { ascending: true })
        .limit(10);
      if (!pend || !pend.length) {
        await sendMessage(chatId, "✅ درخواست در انتظار تاییدی وجود ندارد.");
        return new Response("ok");
      }
      for (const ev of pend) {
        const byLine = ev.submitted_by_name ? `\n👤 ارسال‌کننده: ${escapeHtml(String(ev.submitted_by_name))}` : "";
        await sendMessage(chatId, `📩 <b>در انتظار تایید (#${ev.id})</b>\n\n${formatEventLine(ev)}${byLine}`, {
          reply_markup: {
            inline_keyboard: [[
              { text: "✅ تایید و انتشار", callback_data: `approve:${ev.id}` },
              { text: "❌ رد", callback_data: `reject:${ev.id}` },
            ]],
          },
        });
      }
      return new Response("ok");
    }

    if (cmd === "/birthday") {
      await db.from("bot_sessions").upsert({
        telegram_id: userId,
        step: "bday_name",
        draft: { category: "birthday", is_yearly: true },
        updated_at: new Date().toISOString(),
      });
      await sendMessage(chatId, "🎂 <b>ثبت تولد سالانه</b>\n\nنام شخص را بنویسید:\n(مثال: تولد سارا)\nبرای انصراف: /cancel");
      return new Response("ok");
    }

    if (cmd === "/new") {
      await db.from("bot_sessions").upsert({
        telegram_id: userId,
        step: "title",
        draft: {},
        updated_at: new Date().toISOString(),
      });
      await sendMessage(chatId, "📝 <b>ثبت رویداد جدید</b>\n\nعنوان رویداد را بنویسید:\n(برای انصراف: /cancel)");
      return new Response("ok");
    }

    if (cmd === "/delete") {
      const id = Number(normalizeDigits(argStr));
      if (!id) {
        await sendMessage(chatId, "استفاده صحیح: <code>/delete 12</code>");
        return new Response("ok");
      }
      const { error } = await db.from("events").delete().eq("id", id);
      if (error) {
        await sendMessage(chatId, `❌ خطا: ${escapeHtml(error.message)}`);
      } else {
        await sendMessage(chatId, `🗑 رویداد <b>#${id}</b> حذف شد.`);
      }
      return new Response("ok");
    }

    if (cmd === "/admins") {
      const { data: list } = await db.from("admins").select("*").order("added_at", { ascending: true });
      const lines = (list || []).map((a) => `• <code>${a.telegram_id}</code> — ${escapeHtml(a.display_name || a.username || "-")} (${a.role})`);
      await sendMessage(chatId, `👥 <b>لیست ادمین‌ها:</b>\n\n${lines.join("\n") || "خالی"}`);
      return new Response("ok");
    }

    if (cmd === "/addadmin") {
      if (admin.role !== "owner") {
        await sendMessage(chatId, "⛔ فقط مالک (owner) می‌تواند ادمین اضافه کند.");
        return new Response("ok");
      }
      const parts = argStr.split(/\s+/);
      const newId = Number(normalizeDigits(parts[0] || ""));
      const newName = parts.slice(1).join(" ") || "Admin";
      if (!newId) {
        await sendMessage(chatId, "استفاده صحیح: <code>/addadmin 123456789 نام</code>");
        return new Response("ok");
      }
      const { error } = await db.from("admins").upsert({
        telegram_id: newId,
        display_name: newName,
        role: "admin",
      });
      await sendMessage(chatId, error ? `❌ ${escapeHtml(error.message)}` : `✅ ادمین <code>${newId}</code> (${escapeHtml(newName)}) اضافه شد.`);
      return new Response("ok");
    }

    if (cmd === "/removeadmin") {
      if (admin.role !== "owner") {
        await sendMessage(chatId, "⛔ فقط مالک (owner) می‌تواند ادمین حذف کند.");
        return new Response("ok");
      }
      const targetId = Number(normalizeDigits(argStr));
      if (!targetId || targetId === userId) {
        await sendMessage(chatId, "شناسه معتبر وارد کنید (نمی‌توانید خودتان را حذف کنید).");
        return new Response("ok");
      }
      await db.from("admins").delete().eq("telegram_id", targetId);
      await sendMessage(chatId, `🗑 ادمین <code>${targetId}</code> حذف شد.`);
      return new Response("ok");
    }
  }

  // ---------- Active conversation steps (ALL users for /submit, Admins for /new & /birthday) ----------
  const { data: sess } = await db
    .from("bot_sessions")
    .select("step, draft")
    .eq("telegram_id", userId)
    .maybeSingle();

  if (sess) {
    const draft = (sess.draft || {}) as Record<string, unknown>;
    const asPending = Boolean(draft._pending) || !admin;

    if (sess.step === "bc_text" && admin) {
      draft.bc_text = text.slice(0, 1500);
      await db.from("bot_sessions").update({ step: "bc_channel", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(
        chatId,
        `📝 متن شما:\n«${escapeHtml(String(draft.bc_text))}»\n\n<b>این اطلاع‌رسانی از چه طریقی ارسال شود؟</b>`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "🤖 فقط بات تلگرام", callback_data: "bc:bot" }],
              [{ text: "📲 فقط وب‌اپ (نوتیفیکیشن)", callback_data: "bc:app" }],
              [{ text: "📢 هر دو (بات + وب‌اپ)", callback_data: "bc:both" }],
              [{ text: "لغو", callback_data: "cancel" }],
            ],
          },
        },
      );
      return new Response("ok");
    }

    if (sess.step === "bday_name") {
      draft.title = text.startsWith("تولد") ? text.slice(0, 140) : `تولد ${text}`.slice(0, 140);
      await db.from("bot_sessions").update({ step: "bday_date", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(
        chatId,
        "📆 تاریخ تولد را بفرستید (شمسی یا میلادی):\nمثال شمسی: <code>1380/04/15</code>\nمثال میلادی: <code>2001-07-06</code>",
      );
      return new Response("ok");
    }

    if (sess.step === "bday_date") {
      const iso = parseFlexibleDate(text);
      if (!iso) {
        await sendMessage(chatId, "⚠️ فرمت تاریخ معتبر نیست.\nمثال شمسی: <code>1380/04/15</code> یا میلادی: <code>2001-07-06</code>");
        return new Response("ok");
      }
      draft.event_date = iso;
      draft.category = "birthday";
      draft.is_yearly = true;
      await db.from("bot_sessions").update({ step: "description", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(chatId, `✅ تاریخ تولد: ${formatDualDate(iso)}\n(هر سال به‌صورت خودکار در تقویم نمایش داده می‌شود)\n\nاگر یادداشتی دارید بنویسید یا رد کنید:`, {
        reply_markup: { inline_keyboard: [[{ text: "رد کردن (ثبت تولد)", callback_data: "skip_desc" }]] },
      });
      return new Response("ok");
    }

    if (sess.step === "title") {
      draft.title = text.slice(0, 140);
      await db.from("bot_sessions").update({ step: "date", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(
        chatId,
        "📆 تاریخ رویداد را بفرستید (شمسی یا میلادی):\nمثال شمسی: <code>1405/10/02</code>\nمثال میلادی: <code>2026-12-23</code>",
      );
      return new Response("ok");
    }

    if (sess.step === "date") {
      const iso = parseFlexibleDate(text);
      if (!iso) {
        await sendMessage(chatId, "⚠️ فرمت تاریخ معتبر نیست.\nمثال شمسی: <code>1405/10/02</code> یا میلادی: <code>2026-12-23</code>");
        return new Response("ok");
      }
      draft.event_date = iso;
      await db.from("bot_sessions").update({ step: "time", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(chatId, `✅ تاریخ: ${formatDualDate(iso)}\n\n🕒 ساعت را بفرستید (مثال: <code>18:30</code>) یا دکمه رد کردن را بزنید:`, {
        reply_markup: { inline_keyboard: [[{ text: "رد کردن (بدون ساعت)", callback_data: "skip_time" }]] },
      });
      return new Response("ok");
    }

    if (sess.step === "time") {
      const normalized = normalizeDigits(text);
      if (normalized === "-") {
        draft.event_time = null;
      } else if (/^([01]?\d|2[0-3]):([0-5]\d)$/.test(normalized)) {
        const [h, m] = normalized.split(":");
        draft.event_time = `${h.padStart(2, "0")}:${m}:00`;
      } else {
        await sendMessage(chatId, "⚠️ فرمت ساعت نامعتبر است. مثال: <code>18:30</code> یا برای رد کردن <code>-</code> بفرستید.");
        return new Response("ok");
      }
      await db.from("bot_sessions").update({ step: "category", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(chatId, "دسته‌بندی رویداد را انتخاب کنید:", {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔵 رویداد", callback_data: "cat:event" }, { text: "🟣 جلسه", callback_data: "cat:meeting" }],
            [{ text: "🟢 مناسبت", callback_data: "cat:occasion" }, { text: "🔴 فوری", callback_data: "cat:urgent" }],
            [{ text: "🟠 اطلاعیه", callback_data: "cat:notice" }, { text: "🎂 تولد (سالانه)", callback_data: "cat:birthday" }],
          ],
        },
      });
      return new Response("ok");
    }

    if (sess.step === "source_link") {
      if (fwdLink) draft.source_link = fwdLink;
      else if (/^https?:\/\/\S+$/i.test(text)) draft.source_link = text.slice(0, 400);
      else if (text !== "-") {
        await sendMessage(chatId, "⚠️ لینک معتبر نیست. لینک <code>https://t.me/...</code> بفرستید، پیام را فوروارد کنید یا <code>-</code> بفرستید.");
        return new Response("ok");
      }
      await db.from("bot_sessions").update({ step: "description", draft, updated_at: new Date().toISOString() }).eq("telegram_id", userId);
      await sendMessage(chatId, "توضیحات رویداد را بنویسید (یا دکمه رد کردن را بزنید):", {
        reply_markup: { inline_keyboard: [[{ text: "رد کردن (بدون توضیحات)", callback_data: "skip_desc" }]] },
      });
      return new Response("ok");
    }

    if (sess.step === "description") {
      draft.description = text === "-" ? (draft.description ?? null) : text.slice(0, 1000);
      await saveDraftEvent(chatId, userId, admin?.display_name || firstName, draft, asPending);
      return new Response("ok");
    }
  }

  // ---------- Auto-detect forwarded channel/group message to start /submit ----------
  if (fwdLink) {
    await db.from("bot_sessions").upsert({
      telegram_id: userId,
      step: "title",
      draft: {
        _pending: !admin,
        source_link: fwdLink,
        description: text ? text.slice(0, 600) : null,
      },
      updated_at: new Date().toISOString(),
    });
    await sendMessage(
      chatId,
      `🔗 لینک پیام مرتبط دریافت شد!\n\nحالا <b>عنوان کوتاه رویداد</b> را بنویسید (مثلاً: یه نفر سنگ خورد):\n(برای انصراف: /cancel)`,
    );
    return new Response("ok");
  }

  return new Response("ok");
});
