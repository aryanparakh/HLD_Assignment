import { flushBatchToDb } from './db.js';
import fs from 'fs';

export class BatchWriter {
  constructor(cacheCluster, options = {}) {
    this.cacheCluster = cacheCluster;
    this.flushIntervalMs = options.flushIntervalMs || 5000;
    this.maxBufferSize = options.maxBufferSize || 50;
    
    this.buffer = new Map(); // query -> { count, timestamp }
    this.isFlushing = false;
    this.intervalId = null;

    // Metrics
    this.searchRequestsReceived = 0;
    this.dbQueriesUpdated = 0;
    this.dbTransactionsExecuted = 0;
  }

  /**
   * Queue a search query. Aggregates counts for identical queries.
   */
  addSearch(query) {
    if (!query || typeof query !== 'string') return;
    const normalized = query.trim().toLowerCase();
    if (!normalized) return;

    this.searchRequestsReceived++;

    const now = Math.floor(Date.now() / 1000);
    const existing = this.buffer.get(normalized);

    if (existing) {
      existing.count += 1;
      existing.timestamp = now;
    } else {
      this.buffer.set(normalized, { count: 1, timestamp: now });
    }

    // Flush immediately if buffer size limit reached
    if (this.buffer.size >= this.maxBufferSize) {
      this.flush();
    }
  }

  /**
   * Flush all buffered query updates to the database.
   */
  async flush() {
    if (this.isFlushing || this.buffer.size === 0) return;
    this.isFlushing = true;

    // Snapshot buffer and clear it to accept new writes immediately
    const snapshot = Array.from(this.buffer.entries()).map(([query, data]) => ({
      query,
      count: data.count,
      timestamp: data.timestamp
    }));
    this.buffer.clear();

    try {
      // 1. Perform database batch update (upsert queries + insert logs)
      flushBatchToDb(snapshot);
      
      // Update metrics
      this.dbTransactionsExecuted++;
      this.dbQueriesUpdated += snapshot.length;

      // 2. Actively invalidate cache prefixes for updated queries
      for (const item of snapshot) {
        this.cacheCluster.invalidatePrefixes(item.query);
      }
    } catch (err) {
      console.error('BatchWriter: Error during DB flush:', err);
      
      // Put items back into the buffer if they failed, preserving counts
      for (const item of snapshot) {
        const existing = this.buffer.get(item.query);
        if (existing) {
          existing.count += item.count;
          existing.timestamp = Math.max(existing.timestamp, item.timestamp);
        } else {
          this.buffer.set(item.query, { count: item.count, timestamp: item.timestamp });
        }
      }

      // Emergency Backup: Write to failed_flushes.json to prevent hard data loss
      try {
        fs.appendFileSync('failed_flushes.json', JSON.stringify({ timestamp: Date.now(), snapshot }) + '\n');
      } catch (fsErr) {
        console.error('BatchWriter: Critical failure writing emergency backup file:', fsErr);
      }
    } finally {
      this.isFlushing = false;
    }
  }

  /**
   * Start the periodic flush interval.
   */
  start() {
    if (this.intervalId) return;
    this.intervalId = setInterval(() => this.flush(), this.flushIntervalMs);
    console.log(`BatchWriter started. Flushing every ${this.flushIntervalMs / 1000}s or at ${this.maxBufferSize} items.`);
  }

  /**
   * Stop the interval and flush any remaining entries.
   */
  async stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    await this.flush();
    console.log('BatchWriter stopped.');
  }

  getMetrics() {
    const writeReduction = this.searchRequestsReceived > 0
      ? ((this.searchRequestsReceived - this.dbQueriesUpdated) / this.searchRequestsReceived) * 100
      : 0;
    
    return {
      searchRequestsReceived: this.searchRequestsReceived,
      dbQueriesUpdated: this.dbQueriesUpdated,
      dbTransactionsExecuted: this.dbTransactionsExecuted,
      writeReductionPercent: parseFloat(writeReduction.toFixed(1)),
      bufferSize: this.buffer.size
    };
  }
}
