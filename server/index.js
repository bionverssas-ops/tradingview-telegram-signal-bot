require("dotenv").config();

const express = require("express");
const { sendTelegramMessage } = require("./telegram");

const app = express();
const port = Number(process.env.PORT || 3000);
const webhookSecret = process.env.WEBHOOK_SECRET;
const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN;
const telegramChatId = process.env.TELEGRAM_CHAT_ID;

const duplicateWindowMs = 15 * 60 * 1000;
const recentEvents = new Map();
const activeSignals = new Map();

const signalTypes = new Set(["ENTRY_LONG", "ENTRY_SHORT", "EXIT_LONG", "EXIT_SHORT", "TP1_HIT", "TP2_HIT", "SL_HIT"]);
const entryTypes = new Set(["ENTRY_LONG", "ENTRY_SHORT"]);
const closeTypes = new Set(["EXIT_LONG", "EXIT_SHORT", "TP2_HIT", "SL_HIT"]);

app.use(express.json({ limit: "64kb" }));

function cleanupDuplicates() {
  const now = Date.now();

  for (const [key, createdAt] of recentEvents.entries()) {
    if (now - createdAt > duplicateWindowMs) {
      recentEvents.delete(key);
    }
  }
}

function normalizePayload(payload) {
  return {
    ...payload,
    symbol: String(payload.symbol || "").toUpperCase(),
    timeframe: String(payload.timeframe || ""),
    type: String(payload.type || "").toUpperCase(),
    side: String(payload.side || "").toUpperCase()
  };
}

function activeKey(payload) {
  return `${payload.symbol}::${payload.timeframe}`;
}

function eventKey(payload) {
  return `${payload.symbol}::${payload.timeframe}::${payload.type}::${payload.side}`;
}

function isDuplicateEvent(payload) {
  cleanupDuplicates();

  const key = eventKey(payload);
  const now = Date.now();
  const previous = recentEvents.get(key);

  if (previous && now - previous < duplicateWindowMs) {
    return true;
  }

  recentEvents.set(key, now);
  return false;
}

function validateSignal(payload) {
  const requiredFields = ["secret", "symbol", "timeframe", "type", "side", "entry", "sl", "tp1", "tp2", "exit", "rr", "reason"];
  const missingFields = requiredFields.filter((field) => payload[field] === undefined || payload[field] === null || payload[field] === "");

  if (missingFields.length > 0) {
    return {
      valid: false,
      error: `Missing required fields: ${missingFields.join(", ")}`
    };
  }

  if (!signalTypes.has(payload.type)) {
    return {
      valid: false,
      error: `Invalid type. Expected one of: ${Array.from(signalTypes).join(", ")}.`
    };
  }

  if (!["LONG", "SHORT"].includes(payload.side)) {
    return {
      valid: false,
      error: "Invalid side. Expected LONG or SHORT."
    };
  }

  if (payload.type.endsWith("_LONG") && payload.side !== "LONG") {
    return {
      valid: false,
      error: "Type and side mismatch. LONG event requires side LONG."
    };
  }

  if (payload.type.endsWith("_SHORT") && payload.side !== "SHORT") {
    return {
      valid: false,
      error: "Type and side mismatch. SHORT event requires side SHORT."
    };
  }

  return {
    valid: true
  };
}

function applySignalState(payload) {
  const key = activeKey(payload);
  const previous = activeSignals.get(key);
  const directionChange = entryTypes.has(payload.type) && previous && previous.side !== payload.side;

  if (entryTypes.has(payload.type)) {
    activeSignals.set(key, {
      symbol: payload.symbol,
      timeframe: payload.timeframe,
      side: payload.side,
      entry: payload.entry,
      sl: payload.sl,
      tp1: payload.tp1,
      tp2: payload.tp2,
      rr: payload.rr,
      tp1Hit: false,
      openedAt: new Date().toISOString()
    });
  }

  if (payload.type === "TP1_HIT" && previous) {
    activeSignals.set(key, {
      ...previous,
      tp1Hit: true,
      lastUpdateAt: new Date().toISOString()
    });
  }

  if (closeTypes.has(payload.type)) {
    activeSignals.delete(key);
  }

  return {
    directionChange,
    previous
  };
}

function eventTitle(payload, context) {
  if (context.directionChange) {
    return "🔁 Cambio de dirección";
  }

  if (entryTypes.has(payload.type)) {
    return "🚨 Nueva entrada";
  }

  if (payload.type === "TP1_HIT" || payload.type === "TP2_HIT") {
    return "🎯 Take Profit tocado";
  }

  if (payload.type === "SL_HIT") {
    return "🛑 Stop Loss tocado";
  }

  return "⚠️ Salida sugerida";
}

function formatSignalMessage(payload, context) {
  const lines = [
    `${eventTitle(payload, context)} - ${payload.symbol}`,
    "",
    `Tipo: ${payload.type}`,
    `Dirección: ${payload.side}`,
    `Timeframe: ${payload.timeframe}`,
    `Entrada: ${payload.entry}`,
    `Stop Loss: ${payload.sl}`,
    `TP1: ${payload.tp1}`,
    `TP2: ${payload.tp2}`,
    `Salida / precio evento: ${payload.exit}`,
    `Risk/Reward: ${payload.rr}`,
    `Razón: ${payload.reason}`
  ];

  if (context.directionChange && context.previous) {
    lines.splice(2, 0, `Dirección anterior: ${context.previous.side}`);
  }

  lines.push("", "⚠️ Señal informativa. Entrada manual.");
  return lines.join("\n");
}

app.get("/health", (_request, response) => {
  response.json({
    ok: true,
    service: "tradingview-telegram-signal-bot",
    exchangeTradingEnabled: false,
    activeSignals: activeSignals.size
  });
});

app.get("/telegram-updates", async (_request, response) => {
  try {
    if (!telegramBotToken) {
      return response.status(500).json({ ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" });
    }

    const telegramResponse = await fetch(`https://api.telegram.org/bot${telegramBotToken}/getUpdates`);
    const data = await telegramResponse.json();

    return response.status(telegramResponse.status).json(data);
  } catch (error) {
    console.error(`[telegram] getUpdates error: ${error.message}`);
    return response.status(500).json({ ok: false, error: "Could not fetch Telegram updates" });
  }
});

app.get("/test-telegram", async (_request, response) => {
  try {
    await sendTelegramMessage({
      botToken: telegramBotToken,
      chatId: telegramChatId,
      text: "✅ ProfitScan Signals conectado correctamente."
    });

    return response.json({ ok: true, sent: true });
  } catch (error) {
    console.error(`[telegram] test message error: ${error.message}`);
    return response.status(500).json({ ok: false, error: "Could not send Telegram test message" });
  }
});

app.post("/webhook/tradingview", async (request, response) => {
  try {
    const payload = normalizePayload(request.body);
    console.log(`[webhook] Received ${payload.type || "UNKNOWN"} at ${new Date().toISOString()}`);

    if (!webhookSecret) {
      console.error("[webhook] WEBHOOK_SECRET is not configured");
      return response.status(500).json({ ok: false, error: "Server secret is not configured" });
    }

    const validation = validateSignal(payload);

    if (!validation.valid) {
      console.warn(`[webhook] Invalid payload: ${validation.error}`);
      return response.status(400).json({ ok: false, error: validation.error });
    }

    if (String(payload.secret) !== webhookSecret) {
      console.warn(`[webhook] Invalid secret for ${payload.symbol} ${payload.type}`);
      return response.status(401).json({ ok: false, error: "Invalid secret" });
    }

    if (isDuplicateEvent(payload)) {
      console.log(`[webhook] Duplicate skipped for ${payload.symbol} ${payload.timeframe} ${payload.type} ${payload.side}`);
      return response.status(200).json({ ok: true, duplicate: true });
    }

    const context = applySignalState(payload);
    const message = formatSignalMessage(payload, context);

    await sendTelegramMessage({
      botToken: telegramBotToken,
      chatId: telegramChatId,
      text: message
    });

    console.log(`[telegram] Signal sent: ${payload.symbol} ${payload.timeframe} ${payload.type}`);
    return response.status(200).json({
      ok: true,
      sent: true,
      activeSignals: activeSignals.size,
      directionChange: Boolean(context.directionChange)
    });
  } catch (error) {
    console.error(`[webhook] Error: ${error.message}`);
    return response.status(500).json({ ok: false, error: "Internal server error" });
  }
});

app.use((error, _request, response, _next) => {
  if (error instanceof SyntaxError && "body" in error) {
    return response.status(400).json({ ok: false, error: "Invalid JSON body" });
  }

  console.error(`[server] Error: ${error.message}`);
  return response.status(500).json({ ok: false, error: "Internal server error" });
});

app.listen(port, () => {
  console.log(`TradingView Telegram Signal Bot listening on port ${port}`);
  console.log("Trading is disabled. This server only forwards alerts to Telegram.");
});
