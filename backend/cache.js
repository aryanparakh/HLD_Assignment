import { HashRing } from './hashRing.js';

/**
 * A single logical cache node storing keys in memory with expiration.
 */
class CacheNode {
  constructor(name) {
    this.name = name;
    this.store = new Map(); // key -> { value, expiryTime }
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    
    // Check expiration
    if (Date.now() > entry.expiryTime) {
      this.store.delete(key);
      return null;
    }
    
    return entry.value;
  }

  set(key, value, ttlMs) {
    this.store.set(key, {
      value,
      expiryTime: Date.now() + ttlMs
    });
  }

  delete(key) {
    return this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }

  /**
   * Scan Map and remove expired entries to free memory (avoids memory leak)
   */
  evictExpired() {
    const now = Date.now();
    for (const [key, entry] of this.store.entries()) {
      if (now > entry.expiryTime) {
        this.store.delete(key);
      }
    }
  }

  getStats() {
    // Return count of non-expired keys
    const now = Date.now();
    let activeKeysCount = 0;
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiryTime > now) {
        activeKeysCount++;
      }
    }
    return {
      name: this.name,
      totalKeys: this.store.size,
      activeKeys: activeKeysCount
    };
  }
}

/**
 * Cache Cluster coordinating multiple logical cache nodes using a Consistent Hash Ring.
 */
export class CacheCluster {
  constructor(nodeNames = ['cache-node-1', 'cache-node-2', 'cache-node-3'], virtualNodeCount = 40) {
    this.hashRing = new HashRing(nodeNames, virtualNodeCount);
    this.nodes = new Map();
    this.hits = 0;
    this.misses = 0;

    for (const name of nodeNames) {
      this.nodes.set(name, new CacheNode(name));
    }

    // Start background memory cleaner (janitor) every 30 seconds
    this.startJanitor(30000);
  }

  /**
   * Get cached suggestions for a key, tracking hits/misses.
   */
  get(key) {
    const nodeName = this.hashRing.getNode(key);
    if (!nodeName) return null;

    const node = this.nodes.get(nodeName);
    const value = node.get(key);

    if (value !== null) {
      this.hits++;
    } else {
      this.misses++;
    }

    return value;
  }

  /**
   * Set cached suggestions with an optional TTL (defaults to 30 seconds).
   */
  set(key, value, ttlMs = 30000) {
    const nodeName = this.hashRing.getNode(key);
    if (!nodeName) return;

    const node = this.nodes.get(nodeName);
    node.set(key, value, ttlMs);
  }

  /**
   * Delete a cached key.
   */
  delete(key) {
    const nodeName = this.hashRing.getNode(key);
    if (!nodeName) return false;

    const node = this.nodes.get(nodeName);
    return node.delete(key);
  }

  /**
   * Actively evict cache prefixes for a query that has been updated.
   * E.g., if "iphone 15" was searched, invalidates "i", "ip", "iph", "ipho", etc.
   */
  invalidatePrefixes(query) {
    const maxLen = Math.min(query.length, 10); // Check up to length 10 prefixes
    for (let i = 1; i <= maxLen; i++) {
      const prefix = query.slice(0, i);
      const cacheKey = `suggest:${prefix}`;
      this.delete(cacheKey);
    }
  }

  /**
   * Clear all cache stores in all nodes.
   */
  clearAll() {
    for (const node of this.nodes.values()) {
      node.clear();
    }
    this.hits = 0;
    this.misses = 0;
  }

  /**
   * Start periodic memory scanning task
   */
  startJanitor(intervalMs = 30000) {
    this.janitorId = setInterval(() => {
      for (const node of this.nodes.values()) {
        node.evictExpired();
      }
    }, intervalMs);
    
    // Allow Node.js process to exit even if this interval is active
    if (this.janitorId && typeof this.janitorId.unref === 'function') {
      this.janitorId.unref();
    }
  }

  getMetrics() {
    const total = this.hits + this.misses;
    const hitRate = total > 0 ? (this.hits / total) * 100 : 0;
    
    const nodeStats = [];
    for (const node of this.nodes.values()) {
      nodeStats.push(node.getStats());
    }

    return {
      hits: this.hits,
      misses: this.misses,
      hitRate: parseFloat(hitRate.toFixed(1)),
      nodeStats
    };
  }

  getDebugInfo(key) {
    const debug = this.hashRing.getDebugInfo(key);
    if (debug.error) return debug;

    const node = this.nodes.get(debug.assignedNode);
    const rawVal = node.store.get(key);
    
    let status = 'miss';
    if (rawVal) {
      if (Date.now() > rawVal.expiryTime) {
        status = 'expired';
      } else {
        status = 'hit';
      }
    }

    return {
      prefix: key.replace(/^suggest:/, ''),
      hash: debug.keyHash,
      matchedVNodeHash: debug.matchedVNodeHash,
      assignedNode: debug.assignedNode,
      status,
      value: status === 'hit' ? rawVal.value : null
    };
  }
}
