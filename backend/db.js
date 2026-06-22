import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_PATH = path.join(__dirname, 'typeahead.db');

let db = null;

// Metrics track database operations
export const dbMetrics = {
  readCount: 0,
  writeCount: 0
};

export function getDb() {
  if (!db) {
    db = new DatabaseSync(DB_PATH);
  }
  return db;
}

// Escape special characters for SQL LIKE clause
function escapeLike(str) {
  return str.replace(/[%_\\]/g, '\\$&');
}

/**
 * Fetch suggestions based on historical popularity
 */
export function getBasicSuggestions(prefix, limit = 10) {
  const conn = getDb();
  dbMetrics.readCount++;
  
  const searchPattern = `${escapeLike(prefix.toLowerCase())}%`;
  
  const stmt = conn.prepare(`
    SELECT query, count, count as score
    FROM queries
    WHERE query LIKE ? ESCAPE '\\'
    ORDER BY count DESC, query ASC
    LIMIT ?
  `);
  
  return stmt.all(searchPattern, limit);
}

/**
 * Fetch suggestions using recency-aware scoring.
 * Score = historical_count + (recent_search_frequency_sum * boost_weight)
 */
export function getEnhancedSuggestions(prefix, limit = 10, windowSeconds = 300, boostWeight = 5000) {
  const conn = getDb();
  dbMetrics.readCount++;

  const cutoffTime = Math.floor(Date.now() / 1000) - windowSeconds;
  const searchPattern = `${escapeLike(prefix.toLowerCase())}%`;

  const stmt = conn.prepare(`
    SELECT q.query, q.count,
           (q.count + COALESCE(rs.boost, 0)) as score
    FROM queries q
    LEFT JOIN (
      SELECT query, SUM(frequency) * ? as boost
      FROM recent_searches
      WHERE timestamp >= ?
      GROUP BY query
    ) rs ON q.query = rs.query
    WHERE q.query LIKE ? ESCAPE '\\'
    ORDER BY score DESC, q.count DESC, q.query ASC
    LIMIT ?
  `);

  return stmt.all(boostWeight, cutoffTime, searchPattern, limit);
}

/**
 * Batch write search queries into the database.
 * Executes in a single transaction for efficiency and atomicity.
 */
export function flushBatchToDb(batch) {
  if (batch.length === 0) return;
  
  const conn = getDb();
  dbMetrics.writeCount++; // Counts as 1 batch write transaction
  
  const upsertQueryStmt = conn.prepare(`
    INSERT INTO queries (query, count, last_searched_at)
    VALUES (?, ?, ?)
    ON CONFLICT(query) DO UPDATE SET
      count = count + excluded.count,
      last_searched_at = MAX(last_searched_at, excluded.last_searched_at)
  `);

  const insertRecentStmt = conn.prepare(`
    INSERT INTO recent_searches (query, frequency, timestamp)
    VALUES (?, ?, ?)
  `);

  conn.exec('BEGIN TRANSACTION;');
  try {
    for (const item of batch) {
      const lowerQuery = item.query.trim().toLowerCase();
      // Update historical count
      upsertQueryStmt.run(lowerQuery, item.count, item.timestamp);
      // Insert recent log with frequency (no loops)
      insertRecentStmt.run(lowerQuery, item.count, item.timestamp);
    }
    conn.exec('COMMIT;');
  } catch (err) {
    conn.exec('ROLLBACK;');
    console.error('Failed to flush batch to DB:', err);
    throw err;
  }
}

/**
 * Clean up recent searches older than the sliding window to bound DB growth
 */
export function cleanupRecentSearches(maxAgeSeconds = 3600) {
  const conn = getDb();
  const cutoffTime = Math.floor(Date.now() / 1000) - maxAgeSeconds;
  
  try {
    const stmt = conn.prepare('DELETE FROM recent_searches WHERE timestamp < ?');
    const result = stmt.run(cutoffTime);
    if (result.changes > 0) {
      dbMetrics.writeCount++;
    }
  } catch (err) {
    console.error('Failed to cleanup recent searches:', err);
  }
}
