import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDb, dbMetrics, cleanupRecentSearches } from './db.js';
import { CacheCluster } from './cache.js';
import { BatchWriter } from './batchWriter.js';
import { SearchService } from './searchService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.json());

// Enable CORS support
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Serve frontend static files
app.use(express.static(path.join(__dirname, '../frontend')));

// Initialize Services
const cacheCluster = new CacheCluster(['cache-node-1', 'cache-node-2', 'cache-node-3'], 40);
const batchWriter = new BatchWriter(cacheCluster, {
  flushIntervalMs: 5000,
  maxBufferSize: 50
});
batchWriter.start();

const searchService = new SearchService(cacheCluster);

// Latency tracking
const latencyBuffer = [];
let lastLatencyMetrics = { p50: 0, p95: 0, p99: 0, avg: 0 };
let lastMetricCalculationTime = 0;

function recordLatency(ms) {
  latencyBuffer.push(ms);
  if (latencyBuffer.length > 1000) {
    latencyBuffer.shift();
  }
}

function getLatencyMetrics() {
  if (latencyBuffer.length === 0) {
    return { p50: 0, p95: 0, p99: 0, avg: 0 };
  }
  
  const now = Date.now();
  if (now - lastMetricCalculationTime < 2000) {
    return lastLatencyMetrics;
  }

  const sorted = [...latencyBuffer].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const avg = sum / sorted.length;
  
  const p50 = sorted[Math.floor(sorted.length * 0.50)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const p99 = sorted[Math.floor(sorted.length * 0.99)];
  
  lastLatencyMetrics = {
    p50: parseFloat(p50.toFixed(2)),
    p95: parseFloat(p95.toFixed(2)),
    p99: parseFloat(p99.toFixed(2)),
    avg: parseFloat(avg.toFixed(2)),
    count: latencyBuffer.length
  };
  lastMetricCalculationTime = now;
  return lastLatencyMetrics;
}

// Pre-loaded popular queries for mock traffic generation
let mockTrafficQueries = [];
function loadMockTrafficQueries() {
  try {
    const db = getDb();
    const rows = db.prepare('SELECT query FROM queries ORDER BY count DESC LIMIT 300').all();
    mockTrafficQueries = rows.map((r) => r.query);
    console.log(`Loaded ${mockTrafficQueries.length} queries for mock traffic generator.`);
  } catch (err) {
    console.error('Could not pre-load mock traffic queries (DB might not be seeded yet).');
    // Fallback basic list
    mockTrafficQueries = [
      'iphone', 'iphone 15', 'iphone charger', 'java tutorial', 'javascript',
      'python for beginners', 'react components', 'nodejs server', 'macbook pro',
      'sony headphones', 'flights to paris', 'hotels in tokyo', 'easy pasta recipe'
    ];
  }
}

// Initialize DB and load queries after seeding
try {
  getDb();
  loadMockTrafficQueries();
} catch (err) {
  console.log('DB file not ready yet. Server will load connection on demand.');
}

// -------------------------------------------------------------
// API Endpoints
// -------------------------------------------------------------

/**
 * GET /suggest?q=<prefix>&mode=<basic|enhanced>&limit=<number>
 * Fetch prefix-matching typeahead suggestions (checks cache, falls back to DB)
 */
app.get('/suggest', async (req, res) => {
  const prefix = req.query.q || '';
  const mode = req.query.mode || 'basic'; // basic or enhanced (recency-aware)
  const limit = parseInt(req.query.limit) || 10;

  const start = performance.now();
  
  try {
    const result = await searchService.getSuggestions(prefix, mode, limit);
    const duration = performance.now() - start;
    recordLatency(duration);

    res.json({
      prefix,
      mode,
      suggestions: result.suggestions,
      source: result.source,
      latencyMs: parseFloat(duration.toFixed(2))
    });
  } catch (err) {
    console.error('Error fetching suggestions:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /search
 * Submit a search query. Aggregates and buffers the write.
 */
app.post('/search', (req, res) => {
  const { query } = req.body;
  if (!query || typeof query !== 'string') {
    return res.status(400).json({ error: 'Query parameter is required' });
  }

  try {
    batchWriter.addSearch(query);
    res.json({ message: 'Searched' });
  } catch (err) {
    console.error('Error submitting search:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /cache/debug?prefix=<prefix>
 * Inspect which cache node owns a prefix key, hash, status, and cached value.
 */
app.get('/cache/debug', (req, res) => {
  const prefix = req.query.prefix || '';
  const normalizedPrefix = prefix.trim().toLowerCase();
  
  if (!normalizedPrefix) {
    return res.status(400).json({ error: 'Prefix parameter is required' });
  }

  try {
    const cacheKey = `suggest:${normalizedPrefix}`;
    const debugInfo = cacheCluster.getDebugInfo(cacheKey);
    res.json(debugInfo);
  } catch (err) {
    console.error('Error getting cache debug info:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /trending?mode=<basic|enhanced>&limit=<number>
 * Fetch top trending searches.
 */
app.get('/trending', (req, res) => {
  const mode = req.query.mode || 'basic';
  const limit = parseInt(req.query.limit) || 10;

  try {
    const trending = searchService.getTrending(mode, limit);
    res.json({ mode, trending });
  } catch (err) {
    console.error('Error fetching trending searches:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /metrics
 * Fetch system performance and operational metrics
 */
app.get('/metrics', (req, res) => {
  const cacheMetrics = cacheCluster.getMetrics();
  const writerMetrics = batchWriter.getMetrics();
  const latencyMetrics = getLatencyMetrics();

  res.json({
    totalSearchRequests: writerMetrics.searchRequestsReceived,
    totalDbWrites: dbMetrics.writeCount, // Total write transactions
    dbQueriesUpdated: writerMetrics.dbQueriesUpdated, // Total query rows updated
    dbTransactionsExecuted: writerMetrics.dbTransactionsExecuted,
    writeReductionPercent: writerMetrics.writeReductionPercent,
    dbReadsCount: dbMetrics.readCount,
    cacheHits: cacheMetrics.hits,
    cacheMisses: cacheMetrics.misses,
    cacheHitRate: cacheMetrics.hitRate,
    cacheNodeStats: cacheMetrics.nodeStats,
    latency: latencyMetrics
  });
});

/**
 * POST /mock-traffic
 * Generate simulated traffic for demonstration/testing.
 */
app.post('/mock-traffic', (req, res) => {
  const count = parseInt(req.body.count) || 50;
  
  if (mockTrafficQueries.length === 0) {
    loadMockTrafficQueries();
  }

  // Simulate requests asynchronously
  for (let i = 0; i < count; i++) {
    const randomQuery = mockTrafficQueries[Math.floor(Math.random() * mockTrafficQueries.length)];
    // Randomize a small prefix lookup to simulate search suggestion checks
    const prefixLen = Math.floor(Math.random() * 4) + 1;
    const prefix = randomQuery.slice(0, prefixLen);
    
    // Simulate suggestion lookup (randomly basic or enhanced)
    const mode = Math.random() > 0.5 ? 'enhanced' : 'basic';
    searchService.getSuggestions(prefix, mode, 10).catch(() => {});
    
    // Simulate search submission
    if (Math.random() > 0.4) {
      batchWriter.addSearch(randomQuery);
    }
  }

  res.json({ message: `Simulated ${count} search requests & suggested requests.` });
});

/**
 * POST /cache/clear
 * Clear the cache for testing.
 */
app.post('/cache/clear', (req, res) => {
  cacheCluster.clearAll();
  res.json({ message: 'Cache cleared' });
});

// Periodic task to clean up old recency logs and prevent database bloating (every 30 seconds)
setInterval(() => {
  cleanupRecentSearches(300); // cleanup older than 5 minutes
}, 30000);

// Start Server
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  // If database already seeded, load queries
  setTimeout(loadMockTrafficQueries, 2000);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM signal received. Shutting down batch writer...');
  await batchWriter.stop();
  process.exit(0);
});
process.on('SIGINT', async () => {
  console.log('SIGINT signal received. Shutting down batch writer...');
  await batchWriter.stop();
  process.exit(0);
});
