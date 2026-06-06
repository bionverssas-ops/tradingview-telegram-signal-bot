async function sendTelegramMessage({ botToken, chatId, text }) {
  if (!botToken) {
    throw new Error("TELEGRAM_BOT_TOKEN is required");
  }

  if (!chatId) {
    throw new Error("TELEGRAM_CHAT_ID is required");
  }

  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true
    })
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const description = data?.description || response.statusText;
    throw new Error(`Telegram API error ${response.status}: ${description}`);
  }

  return data;
}

module.exports = {
  sendTelegramMessage
};
