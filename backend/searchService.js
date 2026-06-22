import { getBasicSuggestions, getEnhancedSuggestions, getDb, dbMetrics } from './db.js';

export class SearchService {
  constructor(cacheCluster) {
    this.cacheCluster = cacheCluster;
    // Default config
    this.windowSeconds = 300; // 5 minutes sliding window
    this.boostWeight = 5000;  // Weight given to recent searches
  }

  /**
   * Fetch typeahead suggestions for a prefix.
   * Checks the distributed cache before querying the database.
   */
  async getSuggestions(prefix, mode = 'basic', limit = 10) {
    if (!prefix || typeof prefix !== 'string') {
      return { suggestions: [], source: 'database' };
    }
    
    const normalized = prefix.trim().toLowerCase();
    if (!normalized) {
      return { suggestions: [], source: 'database' };
    }

    const cacheKey = `suggest:${normalized}`;
    
    // 1. Try to read from Cache Cluster
    const cachedResult = this.cacheCluster.get(cacheKey);
    if (cachedResult !== null) {
      return {
        suggestions: cachedResult,
        source: 'cache'
      };
    }

    // 2. Cache Miss - Query Database
    let suggestions = [];
    if (mode === 'enhanced') {
      suggestions = getEnhancedSuggestions(normalized, limit, this.windowSeconds, this.boostWeight);
    } else {
      suggestions = getBasicSuggestions(normalized, limit);
    }

    // 3. Write back to cache
    this.cacheCluster.set(cacheKey, suggestions, 30000); // 30 seconds TTL

    return {
      suggestions,
      source: 'database'
    };
  }

  /**
   * Fetch global trending searches (no prefix).
   * Does not use cache to ensure trending is always fresh for the dashboard.
   */
  getTrending(mode = 'basic', limit = 10) {
    const conn = getDb();
    dbMetrics.readCount++;

    if (mode === 'enhanced') {
      const cutoffTime = Math.floor(Date.now() / 1000) - this.windowSeconds;
      const stmt = conn.prepare(`
        SELECT q.query, q.count, (q.count + COALESCE(rs.boost, 0)) as score
        FROM queries q
        LEFT JOIN (
          SELECT query, COUNT(*) * ? as boost
          FROM recent_searches
          WHERE timestamp >= ?
          GROUP BY query
        ) rs ON q.query = rs.query
        ORDER BY score DESC, q.count DESC, q.query ASC
        LIMIT ?
      `);
      return stmt.all(this.boostWeight, cutoffTime, limit);
    } else {
      const stmt = conn.prepare(`
        SELECT query, count, count as score
        FROM queries
        ORDER BY count DESC, query ASC
        LIMIT ?
      `);
      return stmt.all(limit);
    }
  }
}
