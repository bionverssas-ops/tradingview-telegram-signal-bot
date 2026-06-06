# TradingView Telegram Signal Bot

Servidor Express para recibir alertas de TradingView por webhook y reenviarlas a Telegram.

Este bot solo envia senales informativas. No abre operaciones reales, no usa Binance, Bybit, MEXC ni ninguna API de exchange, y no necesita llaves de exchange.

## Deploy En Render

Render debe ejecutar este proyecto como Web Service desde la carpeta `server`.

El script compatible con Render ya esta configurado:

```json
{
  "scripts": {
    "start": "node index.js",
    "dev": "nodemon index.js"
  }
}
```

El servidor escucha el puerto asignado por Render con:

```js
const port = Number(process.env.PORT || 3000);
```

No configures `PORT` manualmente en Render. Render lo inyecta automaticamente.

## Variables De Entorno

Configura estas variables en Render:

```env
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
WEBHOOK_SECRET=
```

Descripcion:

- `TELEGRAM_BOT_TOKEN`: token del bot creado con BotFather.
- `TELEGRAM_CHAT_ID`: chat o grupo donde llegaran las senales.
- `WEBHOOK_SECRET`: secreto compartido entre TradingView y el servidor.

Usa el mismo `WEBHOOK_SECRET` en el input `Webhook Secret` del Pine Script.

## Subir A GitHub

Desde la carpeta raiz del proyecto:

```bash
cd "tradingview-telegram-signal-bot"
git init
git add .
git commit -m "initial tradingview telegram signal bot"
```

Crea un repositorio vacio en GitHub y luego ejecuta:

```bash
git branch -M main
git remote add origin https://github.com/TU_USUARIO/tradingview-telegram-signal-bot.git
git push -u origin main
```

No subas tu archivo `.env` con tokens reales. Usa `.env.example` como referencia.

## Desplegar En Render Como Web Service

1. Entra a `https://render.com`.
2. Crea una cuenta o inicia sesion.
3. Conecta tu cuenta de GitHub.
4. Haz clic en `New`.
5. Selecciona `Web Service`.
6. Elige el repositorio `tradingview-telegram-signal-bot`.
7. Configura:

```text
Name: tradingview-telegram-signal-bot
Runtime: Node
Root Directory: server
Build Command: npm install
Start Command: npm start
```

8. En `Environment`, agrega:

```text
TELEGRAM_BOT_TOKEN
TELEGRAM_CHAT_ID
WEBHOOK_SECRET
```

9. Haz clic en `Deploy Web Service`.
10. Cuando Render termine, abre:

```text
https://mi-bot.onrender.com/health
```

Debe responder algo similar a:

```json
{
  "ok": true,
  "service": "tradingview-telegram-signal-bot",
  "exchangeTradingEnabled": false,
  "activeSignals": 0
}
```

## URL Final Para TradingView

Cuando Render te entregue tu dominio, la URL del webhook sera:

```text
https://mi-bot.onrender.com/webhook/tradingview
```

Ejemplo real:

```text
https://tradingview-telegram-signal-bot.onrender.com/webhook/tradingview
```

Usa esa URL en TradingView:

1. Abre el grafico.
2. Agrega el indicador `Range Liquidity Signals`.
3. Crea una alerta.
4. En `Condition`, selecciona `Range Liquidity Signals`.
5. Elige `Any alert() function call`.
6. Activa `Webhook URL`.
7. Pega:

```text
https://mi-bot.onrender.com/webhook/tradingview
```

8. Guarda la alerta.

Desde ese momento Render recibira las alertas y enviara mensajes a Telegram aunque tu PC este apagada.

## Crear Bot De Telegram Con BotFather

1. Abre Telegram.
2. Busca `@BotFather`.
3. Envia `/newbot`.
4. Escribe el nombre visible del bot.
5. Escribe un username que termine en `bot`.
6. BotFather entregara un token.
7. Guarda ese token como `TELEGRAM_BOT_TOKEN`.

## Obtener TELEGRAM_CHAT_ID

1. Abre conversacion con tu bot.
2. Envia cualquier mensaje.
3. Abre en el navegador:

```text
https://api.telegram.org/botTU_TOKEN/getUpdates
```

4. Busca:

```json
"chat": { "id": 123456789 }
```

5. Copia ese numero en `TELEGRAM_CHAT_ID`.

Para grupos, agrega el bot al grupo, envia un mensaje en el grupo y revisa `getUpdates`. El `chat.id` del grupo suele ser negativo.

## Uso Local

Instala dependencias:

```bash
npm install
```

Copia `.env.example` como `.env`:

```bash
copy .env.example .env
```

Completa:

```env
TELEGRAM_BOT_TOKEN=tu_token_de_botfather
TELEGRAM_CHAT_ID=tu_chat_id
WEBHOOK_SECRET=un_secreto_largo_y_privado
PORT=3000
```

Modo desarrollo:

```bash
npm run dev
```

Modo produccion local:

```bash
npm start
```

Verifica:

```bash
curl http://localhost:3000/health
```

## Ngrok Solo Para Desarrollo Local

Ngrok puede servir para pruebas locales, pero no es la solucion final.

La solucion final es Render porque el bot queda en la nube y puede recibir alertas aunque tu PC este apagada.

## Pine Script

1. Abre TradingView.
2. Abre `Pine Editor`.
3. Copia el contenido de:

```text
../pine/range-liquidity-signals.pine
```

4. Pegalo en TradingView.
5. Haz clic en `Add to chart`.
6. Configura el input `Webhook Secret` con el mismo valor de `WEBHOOK_SECRET`.
7. Crea alerta con `Any alert() function call`.

## Probar Webhook

En PowerShell:

```powershell
$body = @{
  secret = "TU_WEBHOOK_SECRET"
  symbol = "BTCUSDT"
  timeframe = "15m"
  type = "ENTRY_LONG"
  side = "LONG"
  entry = "65000"
  sl = "64500"
  tp1 = "66000"
  tp2 = "67500"
  exit = "65000"
  rr = "2.00"
  reason = "Liquidity sweep below range low, discount reclaim, momentum recovery."
} | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri "https://mi-bot.onrender.com/webhook/tradingview" `
  -ContentType "application/json" `
  -Body $body
```

## Endpoints

```text
GET /health
POST /webhook/tradingview
GET /telegram-updates
GET /test-telegram
```

`/telegram-updates` y `/test-telegram` son rutas temporales de diagnostico. Puedes eliminarlas antes de produccion si no las necesitas.

## Seguridad

- Mantén `WEBHOOK_SECRET` privado.
- No publiques `TELEGRAM_BOT_TOKEN`.
- No subas `.env` al repositorio.
- Este bot no ejecuta operaciones.
- Este bot no se conecta a exchanges.
- Este bot solo envia senales informativas a Telegram.
