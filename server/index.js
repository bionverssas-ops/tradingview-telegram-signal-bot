require("dotenv").config();

const express = require("express");
const fs = require("fs");
const path = require("path");
const { sendTelegramMessage } = require("./telegram");

const app = express();
const port = Number(process.env.PORT || 3000);
const webhookSecret = process.env.WEBHOOK_SECRET;
const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN;
const telegramChatId = process.env.TELEGRAM_CHAT_ID;

const duplicateWindowMs = 15 * 60 * 1000;
const recentEvents = new Map();
const activeSignals = new Map();
const statsCsvPath = process.env.STATS_CSV_PATH || path.join(__dirname, "stats.csv");
const statsHeader = ["timestamp", "side", "entry", "sl", "tp1", "tp2", "resultado_final", "rr_realizado"];

const signalTypes = new Set(["ENTRY_LONG", "ENTRY_SHORT", "EXIT_LONG", "EXIT_SHORT", "TP1_HIT", "TP2_HIT", "SL_HIT"]);
const entryTypes = new Set(["ENTRY_LONG", "ENTRY_SHORT"]);
const closeTypes = new Set(["EXIT_LONG", "EXIT_SHORT", "TP2_HIT", "SL_HIT"]);

app.use(express.json({ limit: "64kb" }));

function ensureStatsCsv() {
  if (!fs.existsSync(statsCsvPath)) {
    fs.writeFileSync(statsCsvPath, `${statsHeader.join(",")}\n`, "utf8");
  }
}

function csvEscape(value) {
  const text = value === undefined || value === null ? "" : String(value);

  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

function parseCsvLine(line) {
  const values = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"' && inQuotes && next === '"') {
      current += '"';
      index += 1;
      continue;
    }

    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (char === "," && !inQuotes) {
      values.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  values.push(current);
  return values;
}

function statsResultFor(payload) {
  if (payload.type === "TP2_HIT") {
    return {
      resultadoFinal: "WIN",
      rrRealizado: "2"
    };
  }

  if (payload.type === "SL_HIT") {
    return {
      resultadoFinal: "LOSS",
      rrRealizado: "-1"
    };
  }

  if (payload.type === "EXIT_LONG" || payload.type === "EXIT_SHORT") {
    return {
      resultadoFinal: "EXIT",
      rrRealizado: ""
    };
  }

  return {
    resultadoFinal: "",
    rrRealizado: ""
  };
}

function appendStatsEvent(payload) {
  ensureStatsCsv();

  const result = statsResultFor(payload);
  const row = [
    new Date().toISOString(),
    payload.side,
    payload.entry,
    payload.sl,
    payload.tp1,
    payload.tp2,
    result.resultadoFinal,
    result.rrRealizado
  ];

  fs.appendFileSync(statsCsvPath, `${row.map(csvEscape).join(",")}\n`, "utf8");
}

function readStatsRows() {
  ensureStatsCsv();

  const content = fs.readFileSync(statsCsvPath, "utf8").trim();

  if (!content) {
    return [];
  }

  const lines = content.split(/\r?\n/);
  const header = parseCsvLine(lines.shift() || "");

  return lines
    .filter(Boolean)
    .map((line) => {
      const values = parseCsvLine(line);
      return header.reduce((row, key, index) => {
        row[key] = values[index] || "";
        return row;
      }, {});
    });
}

function calculateStats() {
  const rows = readStatsRows();
  const completedRows = rows.filter((row) => row.resultado_final === "WIN" || row.resultado_final === "LOSS");
  const rrValues = completedRows
    .map((row) => Number(row.rr_realizado))
    .filter((value) => Number.isFinite(value));

  const wins = completedRows.filter((row) => row.resultado_final === "WIN").length;
  const losses = completedRows.filter((row) => row.resultado_final === "LOSS").length;
  const totalTrades = wins + losses;
  const grossWinR = rrValues.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const grossLossR = Math.abs(rrValues.filter((value) => value < 0).reduce((sum, value) => sum + value, 0));
  const averageRR = rrValues.length > 0 ? rrValues.reduce((sum, value) => sum + value, 0) / rrValues.length : 0;

  return {
    total_trades: totalTrades,
    wins,
    losses,
    win_rate: totalTrades > 0 ? wins / totalTrades : 0,
    average_rr: averageRR,
    expectancy: averageRR,
    profit_factor: grossLossR > 0 ? grossWinR / grossLossR : grossWinR > 0 ? null : 0
  };
}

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

app.get("/stats", (_request, response) => {
  try {
    return response.json(calculateStats());
  } catch (error) {
    console.error(`[stats] Error: ${error.message}`);
    return response.status(500).json({ ok: false, error: "Could not calculate stats" });
  }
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
    appendStatsEvent(payload);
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
