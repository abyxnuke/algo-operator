# ALGO OPERATOR — Research Terminal

A full-stack market-research and historical-testing application inspired by the supplied ALGO OPERATOR reference video. The interface is intentionally restrained: near-black terminal styling, compact research panels, an eight-node agent topology, event stream, market chart, pipeline, and trade ledger.

## Run locally

Requires Node.js 20+ (no third-party packages required):

```bash
npm start
```

Open http://localhost:10000.

## What is functional

- Server-side market-data retrieval using Yahoo Finance chart endpoints.
- Instruments: XAUUSD (with a clearly disclosed COMEX gold futures fallback), EURUSD, BTCUSD, S&P 500, and DXY.
- Timeframes: 1m, 5m, 15m, 30m, 1h, 4h (hourly candles aggregated only by provider availability; current 4h selection uses 60m data), and 1d.
- Eight deterministic analytical modules: feed integrity, market structure, momentum, volatility, regime, strategy hypothesis, risk guard, and portfolio score.
- 9/21 simple-moving-average crossover historical simulation, including starting/ending equity, trade events, and maximum drawdown. The simulation charges 0.05% per side.
- Market watchlist, agent event stream, health endpoint, and responsive UI.
- Render deployment blueprint (`render.yaml`).

## Live data and generative AI

- Market data: Twelve Data is used when `TWELVEDATA_API_KEY` is configured; otherwise Yahoo Finance chart endpoints are used. The XAUUSD Yahoo fallback is COMEX gold futures and is explicitly marked as a proxy.
- Generative research: set `OPENAI_API_KEY` to enable eight concurrent specialist agents plus an AI orchestrator through the OpenAI Responses API. Set `OPENAI_MODEL` to override the default `gpt-4.1-mini`. Keys are read server-side and are never sent to the browser.
- Configure these variables in Render → service → Environment. No API keys are bundled in this repository.
- AI reports are research-only; they do not place orders or guarantee accuracy.

## API

- `GET /api/health`
- `GET /api/ai/status`
- `POST /api/ai/cycle?symbol=XAUUSD&tf=5m`
- `GET /api/market?symbol=XAUUSD&tf=5m`
- `GET /api/cycle?symbol=XAUUSD&tf=5m`
- `GET /api/backtest?symbol=XAUUSD&tf=1h`

Supported symbols: `XAUUSD`, `EURUSD`, `BTCUSD`, `SPX`, `DXY`. Supported timeframes: `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`.

## Important limitations

This is now a real data-connected research and backtesting application, but the eight agents are deterministic analytical modules, not independent generative-AI agents. The backtest uses available provider candles and a simple long-only moving-average crossover; it is not proof of a profitable strategy. It does not yet model broker spreads, realistic slippage, financing, swaps, market impact, or out-of-sample walk-forward validation. Yahoo Finance endpoints are unofficial and may throttle or change. Market feeds can be delayed or unavailable. XAUUSD may fall back to COMEX futures and the interface flags that proxy.

No broker is connected and no live orders can be placed. Live execution is intentionally excluded. Do not use these research outputs as standalone trading instructions.

## Deploy to Render

Push this folder to a GitHub repository and create a new Render Web Service from that repository. Render can detect `render.yaml`; the service starts with `npm start` and exposes `/api/health` as its health check.
