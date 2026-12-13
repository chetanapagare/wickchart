const api = (window as unknown as { Wickchart: typeof import('../src') }).Wickchart;
const container = document.getElementById('chart');
if (container === null) throw new Error('Missing #chart');

const chart = api.createChart(container, { symbol: 'BTC/USD', timeframe: '1m' });
chart.setHistory('1m', [
  { time: 1_700_000_000, open: 100, high: 105, low: 95, close: 102 },
  { time: 1_700_000_060, open: 102, high: 108, low: 99, close: 106 },
]);
