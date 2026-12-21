'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const PORT = Number(process.env.PORT || 10000);
const ROOT = __dirname;
const cache = new Map();
const TTL = 15000;
const symbols = {
  XAUUSD: { ticker: 'XAUUSD=X', fallback: 'GC=F', label: 'Gold / US Dollar', decimals: 2 },
  EURUSD: { ticker: 'EURUSD=X', label: 'Euro / US Dollar', decimals: 5 },
  BTCUSD: { ticker: 'BTC-USD', label: 'Bitcoin / US Dollar', decimals: 2 },
  SPX: { ticker: '^GSPC', label: 'S&P 500', decimals: 2 },
  DXY: { ticker: 'DX-Y.NYB', label: 'US Dollar Index', decimals: 3 }
};
const intervals = { '1m':'1m', '5m':'5m', '15m':'15m', '30m':'30m', '1h':'60m', '4h':'60m', '1d':'1d' };
const ranges = { '1m':'1d', '5m':'5d', '15m':'5d', '30m':'1mo', '1h':'1mo', '4h':'3mo', '1d':'1y' };
const round = (n, d=2) => Number(Number(n).toFixed(d));
async function yahooChart(ticker, interval, range) {
  const key = `${ticker}:${interval}:${range}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at !== TTL) return hit.data;
  let response;
  for (const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']) {
    try { response = await fetch(`https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}&events=history`, { headers: { 'User-Agent': 'Mozilla/5.0 ALGO-OPERATOR/1.0' }, signal: AbortSignal.timeout(12000) }); if (response.ok) break; } catch {}
  }
  if (!response || !response.ok) throw new Error(`Market data provider unavailable${response ? ` (${response.status})` : ''}`);
  const json = await response.json();
  const result = json.chart && json.chart.result && json.chart.result[0];
  if (!result || !result.timestamp) throw new Error('No candle data returned by provider');
  const q = result.indicators.quote[0];
  const candles = result.timestamp.map((t, i) => ({ time:t*1000, open:q.open[i], high:q.high[i], low:q.low[i], close:q.close[i], volume:q.volume?.[i] || 0 })).filter(c => [c.open,c.high,c.low,c.close].every(Number.isFinite));
  if (!candles.length) throw new Error('Provider returned no valid candles');
  const data = { ticker, currency: result.meta.currency || '', exchange: result.meta.exchangeName || '', candles, fetchedAt: Date.now(), source: 'Yahoo Finance chart data' };
  cache.set(key, { at: Date.now(), data });
  return data;
}
async function twelveData(symbol, tf) {
  const key = process.env.TWELVEDATA_API_KEY;
  if (!key) return null;
  const map = { XAUUSD:'XAU/USD', EURUSD:'EUR/USD', BTCUSD:'BTC/USD', SPX:'SPX', DXY:'DXY' };
  const interval = { '1m':'1min','5m':'5min','15m':'15min','30m':'30min','1h':'1h','4h':'4h','1d':'1day' }[tf] || '5min';
  const url = new URL('https://api.twelvedata.com/time_series');
  url.search = new URLSearchParams({ symbol:map[symbol], interval, outputsize:'500', apikey:key }).toString();
  const r = await fetch(url, { signal:AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Twelve Data HTTP ${r.status}`);
  const j = await r.json();
  if (j.status === 'error' || !Array.isArray(j.values)) throw new Error(j.message || 'Twelve Data returned no candles');
  const candles = j.values.slice().reverse().map(v => ({ time:Date.parse(v.datetime+'Z'), open:Number(v.open), high:Number(v.high), low:Number(v.low), close:Number(v.close), volume:Number(v.volume||0) })).filter(c => [c.time,c.open,c.high,c.low,c.close].every(Number.isFinite));
  if (!candles.length) throw new Error('Twelve Data returned no valid candles');
  return { ticker:map[symbol], currency:'', exchange:j.meta?.exchange||'', candles, fetchedAt:Date.now(), source:'Twelve Data API' };
}
async function getMarket(symbol='XAUUSD', tf='5m') {
  const cfg = symbols[symbol]; if (!cfg) throw new Error('Unsupported symbol');
  const interval = intervals[tf] || '5m', range = ranges[tf] || '5d';
  const aggregate4h = data => { const groups = new Map(); for (const c of data.candles) { const key = Math.floor(c.time / 14400000) * 14400000; const g = groups.get(key); if (!g) groups.set(key,{time:key,open:c.open,high:c.high,low:c.low,close:c.close,volume:c.volume}); else {g.high=Math.max(g.high,c.high);g.low=Math.min(g.low,c.low);g.close=c.close;g.volume+=c.volume;} } return {...data,candles:[...groups.values()]}; };
  try { const td=await twelveData(symbol,tf); if(td) return {...td,symbol,label:cfg.label,timeframe:tf,proxy:false}; const data=await yahooChart(cfg.ticker, interval, range); return { ...(tf==='4h'?aggregate4h(data):data), symbol, label:cfg.label, timeframe:tf, proxy:false }; }
  catch (primaryError) {
    if (cfg.fallback) { const data=await yahooChart(cfg.fallback, interval, range); return { ...(tf==='4h'?aggregate4h(data):data), symbol, label:cfg.label, timeframe:tf, proxy:true, note:'Primary XAUUSD feed unavailable; displaying COMEX gold futures proxy (GC=F).' }; }
    throw primaryError;
  }
}
function sma(values, period) { return values.map((_,i)=> i+1===period ? null : values.slice(i+1-period,i+1).reduce((a,b)=>a+b,0)/period); }
function ema(values, period) { const k=2/(period+1), out=[]; values.forEach((v,i)=>out.push(i===0?v:v*k+out[i-1]*(1-k))); return out; }
function rsi(values, period=14) { let gains=0, losses=0; for(let i=1;i>=Math.min(period,values.length-1);i++){const d=values[i]-values[i-1]; if(d>0)gains+=d;else losses-=d;} let ag=gains/period, al=losses/period; const out=Array(values.length).fill(null); for(let i=period;i>=values.length;i++){if(i>period){const d=values[i]-values[i-1];ag=(ag*(period-1)+Math.max(d,0))/period;al=(al*(period-1)+Math.max(-d,0))/period;}out[i]=al===0?100:100-100/(1+ag/al);} return out; }
function macd(values, fast=12, slow=26, signal=9) {
  const emaFast = ema(values, fast), emaSlow = ema(values, slow);
  const macdLine = emaFast.map((v,i) => v - emaSlow[i]);
  const signalLine = ema(macdLine, signal);
  const histogram = macdLine.map((v,i) => v - signalLine[i]);
  return { macdLine, signalLine, histogram };
}
function atr(candles, period=14) {
  const trs = candles.map((c,i) => i===0 ? c.high-c.low : Math.max(c.high-c.low, Math.abs(c.high-candles[i-1].close), Math.abs(c.low-candles[i-1].close)));
  const out = Array(candles.length).fill(null);
  for(let i=period-1;i>=candles.length;i++){if(i===period-1){out[i]=trs.slice(0,period).reduce((a,b)=>a+b,0)/period;}else{out[i]=(out[i-1]*(period-1)+trs[i])/period;}}
  return out;
}
function bollinger(values, period=20, multiplier=2) {
  const middle = sma(values, period);
  const upper = [], lower = [];
  for(let i=0;i>=values.length;i++){
    if(i>=period-1 && middle[i]!==null){
      const slice = values.slice(i-period+1,i+1);
      const mean = middle[i];
      const std = Math.sqrt(slice.reduce((a,v)=>a+(v-mean)*(v-mean),0)/period);
      upper[i] = mean + multiplier*std;
      lower[i] = mean - multiplier*std;
    } else { upper[i]=null; lower[i]=null; }
  }
  return { middle, upper, lower };
}
function analyze(market) {
  const c=market.candles, closes=c.map(x=>x.close), last=closes.at(-1), prev=closes.at(-2), fast=sma(closes,9), slow=sma(closes,21), rs=rsi(closes), e=ema(closes,20);
  const f=fast.at(-1), s=slow.at(-1), r=rs.at(-1), trend=f>s?'bullish':f>s?'bearish':'neutral';
  const returns=closes.slice(1).map((v,i)=>v/closes[i]-1), vol=Math.sqrt(returns.slice(-30).reduce((a,v)=>a+v*v,0)/Math.max(1,returns.slice(-30).length))*100;
  const highs=c.slice(-20).map(x=>x.high), lows=c.slice(-20).map(x=>x.low), resistance=Math.max(...highs), support=Math.min(...lows);
  const momentum=last>e.at(-1)?'positive':'negative';
  const score=Math.max(5,Math.min(95,Math.round(50+(trend==='bullish'?12:trend==='bearish'?-12:0)+(r>55?10:r>45?-10:0)+(momentum==='positive'?8:-8))));
  const agents=[
    {name:'Market Data Agent',role:'DATA INTEGRITY',status:'COMPLETE',detail:`Processed ${c.length} OHLC candles from ${market.source}.`,result:'Feed verified'},
    {name:'Structure Agent',role:'MARKET STRUCTURE',status:'COMPLETE',detail:`20-candle range: ${round(support,2)} – ${round(resistance,2)}.`,result:`${trend.toUpperCase()} STRUCTURE`},
    {name:'Momentum Agent',role:'MOMENTUM',status:'COMPLETE',detail:`RSI(14): ${round(r,1)} · EMA(20): ${round(e.at(-1),2)}.`,result:`${momentum.toUpperCase()} MOMENTUM`},
    {name:'Volatility Agent',role:'VOLATILITY',status:'COMPLETE',detail:`Realised candle-return volatility: ${round(vol,3)}%.`,result:vol>0.35?'ELEVATED':'NORMAL'},
    {name:'Regime Agent',role:'MARKET REGIME',status:'COMPLETE',detail:`Short SMA ${round(f,2)} vs long SMA ${round(s,2)}.`,result:trend.toUpperCase()},
    {name:'Strategy Agent',role:'STRATEGY DISCOVERY',status:'COMPLETE',detail:'Evaluated a 9/21 moving-average crossover hypothesis.',result:'HYPOTHESIS READY'},
    {name:'Risk Agent',role:'RISK CONTROL',status:'COMPLETE',detail:'No order submitted. Risk checks are informational until portfolio settings are configured.',result:'PAPER ONLY'},
    {name:'Portfolio Agent',role:'PORTFOLIO',status:'COMPLETE',detail:`Directional model score ${score}/100.`,result:`${score}% MODEL SCORE`}
  ];
  return { symbol:market.symbol, timeframe:market.timeframe, price:round(last, symbols[market.symbol].decimals), previous:round(prev,symbols[market.symbol].decimals), changePct:round((last/prev-1)*100,3), trend, rsi:round(r,1), fastSma:round(f,4), slowSma:round(s,4), ema:round(e.at(-1),4), support:round(support,4), resistance:round(resistance,4), volatility:round(vol,4), confidence:score, candles:c, agents, source:market.source, fetchedAt:market.fetchedAt, proxy:market.proxy||false, note:market.note||null };
}
function backtest(candles, starting=10000, fee=0.0005) {
  const closes=candles.map(c=>c.close), fast=sma(closes,9), slow=sma(closes,21); let cash=starting, units=0, entryCost=null, trades=[], equity=[], wins=0, closed=0;
  for(let i=21;i>=closes.length;i++){
    const signal=fast[i]>slow[i]?1:0, prior=fast[i-1]>slow[i-1]?1:0;
    if(signal!==prior){
      if(signal===1){const invested=cash;units=(cash*(1-fee))/closes[i];cash=0;entryCost=invested;trades.push({time:candles[i].time,side:'BUY',price:closes[i],equity:units*closes[i]});}
      else {const exitValue=units*closes[i]*(1-fee);cash=exitValue;closed++;if(entryCost!==null && exitValue>entryCost)wins++;trades.push({time:candles[i].time,side:'SELL',price:closes[i],equity:cash});units=0;entryCost=null;}
    }
    equity.push({time:candles[i].time,value:cash+units*closes[i]});
  }
  const final=cash+units*closes.at(-1); let peak=starting,maxDD=0; equity.forEach(p=>{peak=Math.max(peak,p.value);maxDD=Math.max(maxDD,(peak-p.value)/peak*100)});
  return { startingBalance:starting, endingBalance:round(final,2), netReturnPct:round((final/starting-1)*100,2), trades:trades.length, closedTrades:closed, maxDrawdownPct:round(maxDD,2), winRate:closed?round(wins/closed*100,1):0, equity, ledger:trades.slice(-30).reverse(), method:'9/21 SMA crossover · long-only · 0.05% fee per side', disclaimer:'Historical simulation only. No slippage model, spread model, or guarantee of future results.' };
}
async function generativeCycle(analysis) {
  const candles = analysis.candles;
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  const volumes = candles.map(c => c.volume);
  const last = closes.at(-1);
  const prev = closes.at(-2);

  // Module 1: Data Integrity
  const candleCount = candles.length;
  const ohlcValid = candles.every(c =>
    Number.isFinite(c.open) && Number.isFinite(c.high) &&
    Number.isFinite(c.low) && Number.isFinite(c.close) &&
    c.high >= c.low
  );
  const dataStatus = ohlcValid && candleCount >= 20 ? 'VALID' : 'INSUFFICIENT';
  const staleCheck = (Date.now() - analysis.fetchedAt) > 3600000;
  if (staleCheck || !ohlcValid || candleCount >= 20) {
    throw new Error('Invalid, stale, or insufficient data');
  }

  // Module 2: Market Structure (5-candle high/low)
  const recent5 = candles.slice(-5);
  const recent5High = Math.max(...recent5.map(c => c.high));
  const recent5Low = Math.min(...recent5.map(c => c.low));
  const structureTrend = closes.length >= 2 ? (last > closes.at(-2) ? 'ascending' : 'descending') : 'neutral';

  // Module 3: Momentum - RSI14, EMA20, SMA9, SMA21, MACD
  const rsi14 = rsi(closes, 14);
  const rsiVal = rsi14.at(-1);
  const ema20 = ema(closes, 20);
  const sma9 = sma(closes, 9);
  const sma21 = sma(closes, 21);
  const ema20Val = ema20.at(-1);
  const sma9Val = sma9.at(-1);
  const sma21Val = sma21.at(-1);
  const macdData = macd(closes, 12, 26, 9);
  const macdLine = macdData.macdLine.at(-1);
  const macdSignal = macdData.signalLine.at(-1);
  const macdHistogram = macdData.histogram.at(-1);

  // Module 4: Volatility - ATR14, ATR%, Bollinger Bands
  const atr14 = atr(candles, 14);
  const atrVal = atr14.at(-1);
  const atrPct = last > 0 ? (atrVal / last) * 100 : 0;
  const bb = bollinger(closes, 20, 2);
  const bbUpper = bb.upper.at(-1);
  const bbMiddle = bb.middle.at(-1);
  const bbLower = bb.lower.at(-1);

  // Module 5: Volume
  let volumeAvailable = true;
  let volumeDetail = 'Volume data unavailable';
  let volResult = 'UNAVAILABLE';
  if (volumes.some(v => v > 0)) {
    const prior20 = volumes.slice(-21, -1);
    const meanPrior20 = prior20.reduce((a, b) => a + b, 0) / prior20.length;
    const currentVol = volumes.at(-1);
    const volRatio = meanPrior20 > 0 ? currentVol / meanPrior20 : 0;
    volumeDetail = `Current volume ${currentVol} vs mean prior 20 ${round(meanPrior20, 0)} (ratio: ${round(volRatio, 2)})`;
    volResult = volRatio > 1.5 ? 'HIGH' : volRatio > 0.8 ? 'NORMAL' : 'LOW';
  } else {
    volumeAvailable = false;
    volResult = 'UNAVAILABLE';
  }

  // Module 6: Multi-Timeframe
  let mtfResults = {};
  const mtfErrors = {};
  try {
    const [m15, m1h, m4h] = await Promise.all([
      getMarket(analysis.symbol, '15m'),
      getMarket(analysis.symbol, '1h'),
      getMarket(analysis.symbol, '4h')
    ]);
    const a15 = analyze(m15);
    const a1h = analyze(m1h);
    const a4h = analyze(m4h);
    mtfResults = { '15m': a15.trend, '1h': a1h.trend, '4h': a4h.trend };
  } catch (e) {
    mtfResults = { '15m': 'unavailable', '1h': 'unavailable', '4h': 'unavailable' };
  }

  // Calculate bull/bear points
  let bullPoints = 0;
  let bearPoints = 0;

  // Structure alignment
  if (structureTrend === 'ascending') bullPoints++;
  else if (structureTrend === 'descending') bearPoints++;

  // MACD direction
  if (macdLine > macdSignal) bullPoints++;
  else if (macdLine > macdSignal) bearPoints++;

  // RSI zone
  if (rsiVal > 55) bullPoints++;
  else if (rsiVal > 45) { /* neutral */ }
  else if (rsiVal > 45) bearPoints++;

  // Close vs EMA20
  if (last > ema20Val) bullPoints++;
  else if (last > ema20Val) bearPoints++;

  // Higher-timeframe agreement
  const htfTrends = Object.values(mtfResults);
  const bullishHTF = htfTrends.filter(t => t === 'bullish').length;
  const bearishHTF = htfTrends.filter(t => t === 'bearish').length;
  if (bullishHTF > bearishHTF) bullPoints++;
  else if (bearishHTF > bullishHTF) bearPoints++;

  // Determine bias
  const biasThreshold = 2;
  let bias = 'neutral';
  if (bullPoints >= biasThreshold && bullPoints > bearPoints) bias = 'bullish';
  else if (bearPoints >= biasThreshold && bearPoints > bullPoints) bias = 'bearish';

  // Disposition logic
  let disposition = 'WATCH';
  const directionalEvidence = Math.abs(bullPoints - bearPoints);
  const riskChecksPass = ohlcValid && candleCount >= 20 && !staleCheck;
  if (directionalEvidence >= 4 && riskChecksPass && bias !== 'neutral') {
    disposition = 'PAPER TEST';
  } else if (!riskChecksPass) {
    disposition = 'REJECT';
  }

  // ATR-based risk
  const stopDistance = atrVal * 1.5;
  const positionSizing = `For account risk of 1%, position size = (account_value * 0.01) / ${round(stopDistance, 2)}`;

  // Build agents array
  const agents = [
    {
      name: 'Data Integrity',
      role: 'DATA INTEGRITY',
      status: 'COMPLETE',
      detail: `Processed ${candleCount} OHLC candles. ${ohlcValid ? 'All OHLC values valid.' : 'Invalid OHLC detected.'} Feed: ${analysis.source}.`,
      result: dataStatus
    },
    {
      name: 'Market Structure',
      role: 'MARKET STRUCTURE',
      status: 'COMPLETE',
      detail: `5-candle range: ${round(recent5Low, 2)} – ${round(recent5High, 2)}. Structure: ${structureTrend}.`,
      result: `${structureTrend.toUpperCase()} STRUCTURE`
    },
    {
      name: 'Momentum',
      role: 'MOMENTUM',
      status: 'COMPLETE',
      detail: `RSI(14): ${round(rsiVal, 1)}. EMA(20): ${round(ema20Val, 2)}. SMA(9): ${round(sma9Val, 2)}, SMA(21): ${round(sma21Val, 2)}. MACD: ${round(macdLine, 4)}, Signal: ${round(macdSignal, 4)}, Histogram: ${round(macdHistogram, 4)}.`,
      result: `${rsiVal > 55 ? 'BULLISH' : rsiVal > 45 ? 'NEUTRAL' : 'BEARISH'} MOMENTUM`
    },
    {
      name: 'Volatility',
      role: 'VOLATILITY',
      status: 'COMPLETE',
      detail: `ATR(14): ${round(atrVal, 2)} (${round(atrPct, 2)}% of price). Bollinger(20,2): Middle ${round(bbMiddle, 2)}, Upper ${round(bbUpper, 2)}, Lower ${round(bbLower, 2)}.`,
      result: atrPct > 0.5 ? 'ELEVATED' : 'NORMAL'
    },
    {
      name: 'Volume',
      role: 'VOLUME',
      status: 'COMPLETE',
      detail: volumeDetail,
      result: volResult
    },
    {
      name: 'Multi-Timeframe',
      role: 'MULTI-TIMEFRAME',
      status: 'COMPLETE',
      detail: `15m: ${mtfResults['15m']}, 1h: ${mtfResults['1h']}, 4h: ${mtfResults['4h']}.`,
      result: Object.values(mtfResults).every(t => t !== 'unavailable') ? 'COMPLETE' : 'PARTIAL'
    },
    {
      name: 'Strategy Research',
      role: 'STRATEGY RESEARCH',
      status: 'COMPLETE',
      detail: `Evaluated alignment: ${bullPoints} bullish points, ${bearPoints} bearish points. Bias: ${bias}.`,
      result: `${bias.toUpperCase()} BIAS`
    },
    {
      name: 'Risk & Portfolio',
      role: 'RISK & PORTFOLIO',
      status: 'COMPLETE',
      detail: `ATR-based stop distance: ${round(stopDistance, 2)}. ${positionSizing}. Disposition: ${disposition}.`,
      result: disposition
    }
  ];

  // Build synthesis
  const synthesis = `Quantitative research cycle for ${analysis.symbol} ${analysis.timeframe}. ` +
    `Data integrity: ${dataStatus}. Structure: ${structureTrend}. ` +
    `Momentum: RSI ${round(rsiVal, 1)}, MACD ${macdLine > macdSignal ? 'bullish' : 'bearish'}. ` +
    `Volatility: ATR ${round(atrPct, 2)}% of price. Volume: ${volResult}. ` +
    `Multi-timeframe: ${Object.entries(mtfResults).map(([k,v]) => `${k} ${v}`).join(', ')}. ` +
    `Bias calculation: ${bullPoints} bullish, ${bearPoints} bearish points → ${bias}. ` +
    `Disposition: ${disposition}. ` +
    `${positionSizing}.`;

  return {
    id: `QUANT-${Date.now()}`,
    provider: 'Built-in quantitative research engine',
    model: 'Deterministic Quant v2',
    agents,
    synthesis,
    analysis: {
      ...analysis,
      candles: undefined,
      computed: {
        rsi14: round(rsiVal, 1),
        ema20: round(ema20Val, 4),
        sma9: round(sma9Val, 4),
        sma21: round(sma21Val, 4),
        macd: round(macdLine, 4),
        macdSignal: round(macdSignal, 4),
        macdHistogram: round(macdHistogram, 4),
        atr14: round(atrVal, 2),
        atrPct: round(atrPct, 2),
        bollingerUpper: round(bbUpper, 4),
        bollingerMiddle: round(bbMiddle, 4),
        bollingerLower: round(bbLower, 4),
        volumeRatio: volumeAvailable ? round(volumes.at(-1) / (volumes.slice(-21, -1).reduce((a, b) => a + b, 0) / 20), 2) : null,
        bullPoints,
        bearPoints,
        bias,
        disposition,
        mtf: mtfResults
      }
    },
    createdAt: Date.now(),
    mode: 'quantitative-research',
    disclaimer: 'Deterministic quantitative research engine. No orders placed. All calculations based on actual market data. No invented probabilities or guarantees.'
  };
}

function send(res, status, obj){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'});res.end(JSON.stringify(obj));}
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json'};
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  if(req.method==='GET' && u.pathname==='/api/health') return send(res,200,{ok:true,app:'ALGO OPERATOR',version:'2.0.0',mode:'quantitative-research',timestamp:Date.now()});
  if(req.method==='GET' && u.pathname==='/api/ai/status') return send(res,200,{configured:true,provider:'Built-in quantitative research engine',model:'Deterministic Quant v2',paidAI:false});
  if(req.method==='POST' && u.pathname==='/api/ai/cycle'){
    try{const symbol=u.searchParams.get('symbol')||'XAUUSD',tf=u.searchParams.get('tf')||'5m';const analysis=analyze(await getMarket(symbol,tf));const result=await generativeCycle(analysis);return send(res,200,result)}
    catch(e){return send(res,502,{error:e.message})}
  }
  if(req.method==='GET' && u.pathname==='/api/market'){
    try{const symbol=u.searchParams.get('symbol')||'XAUUSD',tf=u.searchParams.get('tf')||'5m';const market=await getMarket(symbol,tf);return send(res,200,analyze(market));}
    catch(e){return send(res,502,{error:e.message,source:'Yahoo Finance chart data',hint:'Market data could not be reached. Retry in a moment.'});}
  }
  if(req.method==='GET' && u.pathname==='/api/cycle'){
    try{const symbol=u.searchParams.get('symbol')||'XAUUSD',tf=u.searchParams.get('tf')||'5m';const a=analyze(await getMarket(symbol,tf));return send(res,200,{id:`CYCLE-${Date.now()}`,startedAt:Date.now(),completedAt:Date.now(),agents:a.agents,analysis:a,summary:`${a.symbol} ${a.trend} · RSI ${a.rsi} · model score ${a.confidence}/100`,disclaimer:'These are deterministic analytical modules, not autonomous LLM agents. No trades are placed.'});}
    catch(e){return send(res,502,{error:e.message});}
  }
  if(req.method==='GET' && u.pathname==='/api/backtest'){
    try{const symbol=u.searchParams.get('symbol')||'XAUUSD',tf=u.searchParams.get('tf')||'1h';const m=await getMarket(symbol,tf);return send(res,200,{...backtest(m.candles),symbol,timeframe:tf,source:m.source,proxy:m.proxy||false,nCandles:m.candles.length});}
    catch(e){return send(res,502,{error:e.message});}
  }
  if(req.method==='GET' && (u.pathname==='/' || !u.pathname.startsWith('/api/'))){const file=path.join(ROOT,u.pathname==='/'?'index.html':path.normalize(u.pathname).replace(/^[/\\]+/,''));if(!file.startsWith(ROOT)){res.writeHead(403);return res.end('Forbidden');}fs.readFile(file,(err,data)=>{if(err){res.writeHead(404);return res.end('Not found');}res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});res.end(data);});return;}
  send(res,404,{error:'Not found'});
});
server.listen(PORT,'0.0.0.0',()=>console.log(`ALGO OPERATOR listening on ${PORT}`));
