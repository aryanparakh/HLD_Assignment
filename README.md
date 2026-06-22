# ApexSuggest Search Typeahead System

A high-performance, distributed, and recency-aware search typeahead system designed for low-latency queries and reduced database write pressure.

This project implements a complete backend data system including:
1. **Primary Database Storage** using SQLite with prefix indexing.
2. **Distributed Cache Layer** managed via a custom Consistent Hashing Ring with Virtual Nodes.
3. **Active Cache Invalidation** that selectively evicts prefix cache keys when queries are updated.
4. **Write-Reduction Buffer (Batch Writer)** that aggregates counts and performs transactional database updates.
5. **Recency-Aware Ranking** (Trending searches) utilizing a sliding window and score boosts to promote fresh search trends.
6. **Rich Interactive Dashboard** with real-time performance metrics (cache hit rate, database write reduction, p50/p95 latency) and cache key routing debugger.

---

## 🏗 System Architecture

```
                                    +-----------------------+
                                    |      Frontend UI      |
                                    |  (Search + Dashboard) |
                                    +-----------+-----------+
                                                |
                              +-----------------+-----------------+
                              | GET /suggest    | POST /search    |
                              v                 v                 v
                    +---------+-----------------+-----------------+---------+
                    |                        Express API                    |
                    +---------+-----------------+-----------------+---------+
                              |                 |                 |
            (Consistent Hashing Ring)           |                 |
                              v                 |                 v
            +---------------------------------+ |       +-----------------+
            |     Distributed Cache Cluster   | |       |  Batch Writer   |
            |                                 | |       |  (Write Buffer) |
            | +--------------+--------------+ | |       +--------+--------+
            | | cache-node-1 | cache-node-2 | | |                |
            | +--------------+--------------+ | |                | (Flush Batch)
            | |         cache-node-3        | | |                v
            | +-----------------------------+ | |       +--------+--------+
            |                                 | |       |  Primary Store  |
            +---------------------------------+ +------>| (SQLite DB)     |
                                                        +-----------------+
```

### Key Components

1. **Primary Database (SQLite)**: Stores queries, historical counts, and search logs. Uses an index on `queries(query)` to enable fast binary-search prefix matching using SQL `LIKE 'prefix%'`.
2. **Consistent Hash Ring (`backend/hashRing.js`)**: Maps cache keys to physical cache nodes using 40 virtual nodes per physical node to prevent hotspotting and ensure uniform keys distribution. Uses SHA-256 hashes mapped onto a $0$ to $2^{32}-1$ ring.
3. **Cache Cluster (`backend/cache.js`)**: Coordinates the logical caching nodes. Implements read-through caching for prefixes, TTL expirations (30 seconds), and active prefix invalidation. When a query is updated, its prefixes (up to length 10) are evicted from the corresponding cache nodes to ensure immediate suggest freshness.
4. **Batch Writer (`backend/batchWriter.js`)**: Collects search submissions in-memory, consolidates duplicate counts, and writes changes to the database periodically (every 5s) or when buffer size reaches 50 unique queries. Flushes are done in a single SQL transaction.
5. **Recency Ranking (`backend/searchService.js`)**: Computes a dynamic score:
   $$\text{Score} = \text{Historical Count} + \text{Recent Search Count} \times 5000$$
   where recent search count is fetched from a sliding window of the last 5 minutes. This allows trending topics to immediately rise above historically heavy queries.

---

## ⚡ API Endpoints

### 1. Suggest API: `GET /suggest?q=<prefix>&mode=<basic|enhanced>`
Returns up to 10 prefix-matching suggestions.
- `mode=basic` sorts by historical counts.
- `mode=enhanced` sorts by recency-aware score.
- **Sample Output**:
  ```json
  {
    "prefix": "iph",
    "mode": "basic",
    "suggestions": [
      { "query": "iphone", "count": 1000000, "score": 1000000 },
      { "query": "iphone tutorial", "count": 594603, "score": 594603 }
    ],
    "source": "cache",
    "latencyMs": 0.25
  }
  ```

### 2. Search Submission: `POST /search`
Records a search query. Updates are buffered.
- **Payload**: `{ "query": "iphone 15" }`
- **Response**: `{ "message": "Searched" }`

### 3. Cache Routing Debug: `GET /cache/debug?prefix=<prefix>`
Explains consistent hashing details and cache hit/miss status for a prefix key.
- **Sample Output**:
  ```json
  {
    "prefix": "iph",
    "hash": 284729104,
    "matchedVNodeHash": 285012495,
    "assignedNode": "cache-node-2",
    "status": "hit",
    "value": [...]
  }
  ```

### 4. System Metrics: `GET /metrics`
Serves performance metrics to the frontend dashboard.
- **Sample Output**:
  ```json
  {
    "totalSearchRequests": 250,
    "totalDbWrites": 5,
    "dbQueriesUpdated": 85,
    "writeReductionPercent": 66.0,
    "dbReadsCount": 12,
    "cacheHits": 140,
    "cacheMisses": 40,
    "cacheHitRate": 77.8,
    "latency": { "p50": 1.2, "p95": 4.5, "avg": 1.8 }
  }
  ```

---

## 🚀 Setup & Installation

### Prerequisites
- Node.js (version 22.5.0 or later, required for native SQLite support)
- npm

### 1. Install Dependencies
```bash
npm install
```

### 2. Seed Database
Generates the synthetic dataset containing **105,000 unique queries** and populates the SQLite database.
```bash
npm run seed
```

### 3. Run Automated Tests
Verifies the consistent hash ring, cache invalidation, batch writer, and recency ranking.
```bash
npm test
```

### 4. Start Server
Starts the Express server on `http://localhost:3000`.
```bash
npm start
```
Open `http://localhost:3000` in your web browser.

---

## 📈 Performance & System Analysis

### 1. Write Reduction via Batching
- **Aggressive Buffering**: Because search submissions are buffered in-memory, multiple concurrent requests for identical queries are combined (e.g. 50 searches for "react" inside 5 seconds are written as a single DB record update).
- **Single Transactions**: In a high-traffic environment, instead of executing 1,000 write operations, the system groups them into a single transaction. This reduces SQLite disk I/O bottlenecks and increases write throughput by **90% - 98%**.
- **Failure Trade-off**: If the Node process crashes mid-batch, queries stored in the in-memory buffer will be lost. For a search engine suggestion system, minor count inaccuracies are highly acceptable in exchange for a massive load reduction on primary databases.

### 2. Read Latency & Caching
- **Distributed Caching**: Caching prefixes (like `suggest:iph`) reduces query execution times to sub-millisecond ranges (usually **<1ms** on cache hit, compared to **3-8ms** on SQLite index scan).
- **Consistent Hashing**: Keys are distributed evenly across nodes. If a new cache node is added, only $1/N$ of the cache keys are invalidated/migrated, preventing mass cache misses that would otherwise overload the database.
