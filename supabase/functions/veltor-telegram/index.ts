import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const WEBHOOK_SECRET = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") ?? "";
const API_URL = "https://pjmtccayvqklizanjwcz.supabase.co/functions/v1/veltor-api";
const SITE_URL = "https://bingowesh-beep.github.io/moya-garantia-247/";

const cors = { "Content-Type": "application/json; charset=utf-8" };

async function telegram(method: string, payload: Record<string, unknown>) {
  if (!BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || "Telegram API error");
  return data;
}

async function sendMenu(chatId: number, firstName = "", userId = 0) {
  try {
    const isOwner = userId === 7573920899;
    await telegram("setChatMenuButton", {
      chat_id: chatId,
      menu_button: {
        type: "web_app",
        text: isOwner ? "Войти" : "VELTOR",
        web_app: { url: SITE_URL + (isOwner ? "?admin=1" : "") },
      },
    });
    await telegram("setMyName", { name: "VELTOR само занятость" });
    await telegram("setMyDescription", { description: "VELTOR — ремонт и монтаж. Просмотр персональных гарантийных документов и связь с мастером." });
  } catch (error) { console.error("BOT_PROFILE_UPDATE", error); }
  const greeting = firstName ? `, ${firstName}` : "";
  return await telegram("sendMessage", {
    chat_id: chatId,
    text: `Здравствуйте${greeting}!\n\nДобро пожаловать в VELTOR.\nСамозанятость · Ремонт и монтаж\nУчёт работ и гарантий.\n\nВыберите нужный раздел:`,
    reply_markup: {
      inline_keyboard: [
        [{ text: userId === 7573920899 ? "⚙️ Управление VELTOR" : "🔧 Открыть VELTOR", web_app: { url: SITE_URL + (userId === 7573920899 ? "?admin=1" : "") } }],
        [{ text: "Открыть через браузер", url: SITE_URL }],
        [{ text: "📋 Как посмотреть гарантию", callback_data: "how_warranty" }],
        [{ text: "☎️ Связаться с мастером", callback_data: "contact" }],
      ],
    },
  });
}

async function showWarranty(chatId: number, token: string) {
  const response = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "client_jobs", share_token: token }),
  });
  const data = await response.json();
  if (!response.ok || !data.ok || !data.jobs?.length) {
    await telegram("sendMessage", { chat_id: chatId, text: "Гарантийная запись не найдена. Проверьте код или обратитесь к мастеру." });
    return;
  }
  const job = data.jobs[0];
  const materialLines = (job.materials ?? []).map((m: any) =>
    `• ${m.material_name}: ${m.quantity} × ${Number(m.price || 0).toLocaleString("ru-RU")} сум`
  );
  const history = (job.warranty_history ?? []).map((h: any) => `• ${String(h.created_at ?? "").slice(0, 10)} — ${h.event_description}`);
  const text = [
    "📋 ГАРАНТИЙНАЯ ЗАПИСЬ VELTOR",
    `Работа: ${job.job_title}`,
    `Дата начала: ${job.start_date ?? "—"}`,
    `Гарантия до: ${job.warranty_end ?? "—"}`,
    `Срок: ${job.warranty_days ?? job.warranty_months ?? "—"} дней/мес.`,
    `Стоимость работы: ${Number(job.labor_cost || 0).toLocaleString("ru-RU")} сум`,
    `Материалы всего: ${Number(job.materials_cost || 0).toLocaleString("ru-RU")} сум`,
    "",
    "Материалы:",
    ...(materialLines.length ? materialLines : ["Не указаны"]),
    "",
    "История:",
    ...(history.length ? history : ["Пока нет записей"]),
    "",
    "Подробности, фотографии и условия гарантии доступны по персональной ссылке от мастера.",
  ].join("\n");
  await telegram("sendMessage", { chat_id: chatId, text, reply_markup: { inline_keyboard: [[{ text: "Открыть полный гарантийный документ", url: `${SITE_URL}?share=${token}` }]] } });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return new Response(JSON.stringify({ ok: false, error: "Method not allowed" }), { status: 405, headers: cors });
  if (!WEBHOOK_SECRET || req.headers.get("x-telegram-bot-api-secret-token") !== WEBHOOK_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!BOT_TOKEN) return new Response(JSON.stringify({ ok: false, error: "Telegram bot token is not configured" }), { status: 503, headers: cors });

  try {
    const update = await req.json();
    if (update.callback_query) {
      const q = update.callback_query;
      const chatId = q.message?.chat?.id;
      await telegram("answerCallbackQuery", { callback_query_id: q.id });
      if (chatId && q.data === "how_warranty") {
        await telegram("sendMessage", { chat_id: chatId, text: "Чтобы открыть гарантию, отправьте сюда персональный 32-значный код или откройте ссылку, которую вам выдал мастер." });
      } else if (chatId && q.data === "contact") {
        await telegram("sendMessage", { chat_id: chatId, text: "Для связи с мастером используйте контакт, указанный в вашем договоре или гарантийной записи." });
      }
      return new Response(JSON.stringify({ ok: true }), { headers: cors });
    }

    const message = update.message;
    if (!message?.chat?.id || !message.text) return new Response(JSON.stringify({ ok: true }), { headers: cors });
    const chatId = message.chat.id as number;
    const text = String(message.text).trim();
    const firstName = String(message.from?.first_name ?? "");

    if (/^\/(start|menu)(?:@\w+)?(?:\s|$)/i.test(text)) {
      const match = text.match(/^\/start(?:@\w+)?\s+([a-f0-9]{32})$/i);
      if (match) await showWarranty(chatId, match[1].toLowerCase());
      else await sendMenu(chatId, firstName, Number(message.from?.id||0));
    } else if (/^\/(help)(?:@\w+)?$/i.test(text)) {
      await sendMenu(chatId, firstName, Number(message.from?.id||0));
    } else if (/^[a-f0-9]{32}$/i.test(text)) {
      await showWarranty(chatId, text.toLowerCase());
    } else {
      await telegram("sendMessage", { chat_id: chatId, text: "Используйте /start для главного меню VELTOR или отправьте персональный код гарантии." });
    }
    return new Response(JSON.stringify({ ok: true }), { headers: cors });
  } catch (error) {
    console.error("VELTOR_TELEGRAM_ERROR", error);
    return new Response(JSON.stringify({ ok: false }), { status: 200, headers: cors });
  }
});