import { getDb, getBasicSuggestions, getEnhancedSuggestions, flushBatchToDb } from './backend/db.js';
import { HashRing } from './backend/hashRing.js';
import { CacheCluster } from './backend/cache.js';
import { BatchWriter } from './backend/batchWriter.js';
import assert from 'assert';

async function runTests() {
  console.log('🧪 Starting Search Typeahead System Test Suite...\n');

  try {
    // -------------------------------------------------------------
    // Test 1: Consistent Hashing Ring
    // -------------------------------------------------------------
    console.log('--- Test 1: Consistent Hashing Ring ---');
    const nodes = ['node-1', 'node-2', 'node-3'];
    const ring = new HashRing(nodes, 40);

    const keyA = 'suggest:iph';
    const keyB = 'suggest:jav';
    
    const nodeA1 = ring.getNode(keyA);
    const nodeA2 = ring.getNode(keyA);
    const nodeB1 = ring.getNode(keyB);

    assert.strictEqual(nodeA1, nodeA2, 'Routing of keyA must be consistent');
    console.log(`✓ Consistent routing verified: "${keyA}" -> "${nodeA1}"`);
    console.log(`✓ Routing: "${keyB}" -> "${nodeB1}"`);

    // Verify virtual node counts
    assert.strictEqual(ring.ring.length, 120, 'Ring should have 120 virtual nodes (3 physical * 40)');
    console.log('✓ Virtual nodes count verified: 120 virtual nodes on ring.');

    // Verify node addition consistency
    const initialMappings = {};
    const testKeys = Array.from({ length: 100 }, (_, i) => `suggest:prefix-${i}`);
    
    for (const key of testKeys) {
      initialMappings[key] = ring.getNode(key);
    }

    // Add node-4
    ring.addNode('node-4');
    assert.strictEqual(ring.ring.length, 160, 'Ring should have 160 virtual nodes after adding node-4');

    let migratedKeys = 0;
    for (const key of testKeys) {
      const newNode = ring.getNode(key);
      if (newNode !== initialMappings[key]) {
        migratedKeys++;
        assert.strictEqual(newNode, 'node-4', 'Migrated keys must route to the newly added node');
      }
    }
    const migrationPercent = (migratedKeys / testKeys.length) * 100;
    console.log(`✓ Node addition key redistribution verified: ${migratedKeys}/${testKeys.length} keys (${migrationPercent}%) migrated.`);
    assert.ok(migratedKeys < 65, 'Only a fraction of keys should migrate, not all (typical consistent hashing bound)');


    // -------------------------------------------------------------
    // Test 2: Primary SQLite Storage & Ingest
    // -------------------------------------------------------------
    console.log('\n--- Test 2: Database Prefix Suggestions ---');
    const db = getDb();
    
    // Check that we have records
    const countResult = db.prepare('SELECT count(*) as total FROM queries').get();
    console.log(`Database query count: ${countResult.total}`);
    assert.ok(countResult.total >= 100000, 'Database should contain at least 100,000 queries');

    // Test basic suggestions (sorting by count desc)
    const suggestions = getBasicSuggestions('iphone', 5);
    console.log('Basic suggestions for "iphone":', suggestions.map(s => `${s.query} (${s.count})`));
    
    assert.ok(suggestions.length > 0, 'Should return matching suggestions');
    assert.ok(suggestions.length <= 5, 'Should respect limit');
    
    for (let i = 0; i < suggestions.length - 1; i++) {
      assert.ok(suggestions[i].count >= suggestions[i+1].count, 'Suggestions must be sorted by count in descending order');
      assert.ok(suggestions[i].query.startsWith('iphone'), 'All suggestions must start with the prefix');
    }
    console.log('✓ Basic historical suggestion sorting verified.');


    // -------------------------------------------------------------
    // Test 3: Caching Layer & Active Invalidation
    // -------------------------------------------------------------
    console.log('\n--- Test 3: Caching & Active Invalidation ---');
    const cache = new CacheCluster(['cache-node-1', 'cache-node-2', 'cache-node-3'], 40);
    
    const samplePrefix = 'iph';
    const cacheKey = `suggest:${samplePrefix}`;
    const testData = [{ query: 'iphone 15', count: 120, score: 120 }];

    // Initially should be cache miss (returns null)
    const initialGet = cache.get(cacheKey);
    assert.strictEqual(initialGet, null, 'Cache should initially be empty');

    // Set cache
    cache.set(cacheKey, testData, 10000); // 10s TTL
    
    // Read again - should hit
    const hitGet = cache.get(cacheKey);
    assert.deepStrictEqual(hitGet, testData, 'Cache read must return cached value');
    console.log('✓ Cache hit verified.');

    // Perform active invalidation for an update of "iphone 15"
    cache.invalidatePrefixes('iphone 15');
    
    // Now reading "suggest:iph" should miss because it is a prefix of "iphone 15"
    const postInvalidateGet = cache.get(cacheKey);
    assert.strictEqual(postInvalidateGet, null, 'Cache key should be evicted on prefix invalidation');
    console.log('✓ Cache active prefix invalidation verified.');


    // -------------------------------------------------------------
    // Test 4: Batch Writes & Aggregation
    // -------------------------------------------------------------
    console.log('\n--- Test 4: Batch Writer & Write Buffer ---');
    const batchWriter = new BatchWriter(cache, { maxBufferSize: 5, flushIntervalMs: 50000 });
    
    const uniqueQuery = `test-typeahead-query-${Date.now()}`;
    
    // Add multiple searches for the unique query
    batchWriter.addSearch(uniqueQuery);
    batchWriter.addSearch(uniqueQuery);
    batchWriter.addSearch(uniqueQuery);

    // Verify buffer has de-duplicated and aggregated count
    const bufferEntry = batchWriter.buffer.get(uniqueQuery);
    assert.ok(bufferEntry, 'Query should be in buffer');
    assert.strictEqual(bufferEntry.count, 3, 'Counts should be aggregated in buffer');
    console.log(`✓ Buffered writes aggregated successfully: "${uniqueQuery}" count = ${bufferEntry.count}`);

    // Check DB before flushing - should not exist or have 0 count
    const checkDbBefore = db.prepare('SELECT count FROM queries WHERE query = ?').get(uniqueQuery);
    assert.ok(!checkDbBefore, 'Buffer should NOT write to DB synchronously');
    console.log('✓ Deferred write verified (not written to DB yet).');

    // Flush manually
    await batchWriter.flush();
    
    // Check DB after flushing
    const checkDbAfter = db.prepare('SELECT count FROM queries WHERE query = ?').get(uniqueQuery);
    assert.ok(checkDbAfter, 'Query should exist in DB after flush');
    assert.strictEqual(checkDbAfter.count, 3, 'Database count should match the aggregated batch buffer count');
    console.log(`✓ Batched database write transaction verified: DB count = ${checkDbAfter.count}`);


    // -------------------------------------------------------------
    // Test 5: Trending & Recency-Aware Ranking
    // -------------------------------------------------------------
    console.log('\n--- Test 5: Trending & Recency-Aware Ranking ---');
    
    // Let's create two new queries:
    // Query A: high historical count, 0 recent count.
    // Query B: low historical count, but highly searched recently.
    const queryA = 'recency-test-historical-popular';
    const queryB = 'recency-test-new-trending';
    const prefixTest = 'recency-test';

    // Seed historical data:
    // queryA: count = 50000, queryB: count = 100
    db.prepare('INSERT OR REPLACE INTO queries (query, count, last_searched_at) VALUES (?, 50000, ?)')
      .run(queryA, Math.floor(Date.now() / 1000) - 86400);
    db.prepare('INSERT OR REPLACE INTO queries (query, count, last_searched_at) VALUES (?, 100, ?)')
      .run(queryB, Math.floor(Date.now() / 1000) - 86400);

    // 1. Check basic suggestions: queryA should be rank #1, queryB rank #2
    const basicSug = getBasicSuggestions(prefixTest, 10);
    assert.strictEqual(basicSug[0].query, queryA, 'Basic mode must rank historical popular query first');
    console.log('Basic Ranking (Historical count):');
    basicSug.forEach((s, idx) => console.log(`  #${idx+1}: ${s.query} (count: ${s.count}, score: ${s.score})`));

    // 2. Add recent search logs for queryB to make it trend recently
    // We add 15 recent searches for queryB
    const nowSec = Math.floor(Date.now() / 1000);
    const insertRecent = db.prepare('INSERT INTO recent_searches (query, timestamp) VALUES (?, ?)');
    for (let i = 0; i < 15; i++) {
      insertRecent.run(queryB, nowSec);
    }

    // 3. Check enhanced suggestions: queryB should jump to rank #1 due to recency boost!
    // Boost weight is 5000 per search, so queryB score = 100 + (15 * 5000) = 75100, which is > queryA score (50000)
    const enhancedSug = getEnhancedSuggestions(prefixTest, 10, 300, 5000);
    assert.strictEqual(enhancedSug[0].query, queryB, 'Enhanced mode must rank the recent trending query first');
    console.log('Enhanced Ranking (Recency-aware score):');
    enhancedSug.forEach((s, idx) => console.log(`  #${idx+1}: ${s.query} (count: ${s.count}, score: ${s.score})`));
    console.log('✓ Recency-Aware Ranking scoring and sorting verified.');

    // Cleanup test records
    db.prepare('DELETE FROM queries WHERE query LIKE ?').run('recency-test%');
    db.prepare('DELETE FROM recent_searches WHERE query LIKE ?').run('recency-test%');

    console.log('\n🎉 ALL TESTS PASSED SUCCESSFULLY! 🎉');
  } catch (err) {
    console.error('\n❌ TEST SUITE FAILED:', err);
    process.exit(1);
  }
}

runTests();
