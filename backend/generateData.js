import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_PATH = path.join(__dirname, 'typeahead.db');

// Core keywords for generating realistic search queries
const SUBJECTS = [
  'iphone', 'samsung galaxy', 'macbook', 'ipad', 'dell xps', 'sony headphones',
  'java', 'python', 'javascript', 'react', 'nodejs', 'typescript', 'rust', 'c++', 'html css',
  'minecraft', 'fortnite', 'elden ring', 'cyberpunk', 'gta 5', 'fifa 24', 'valorant',
  'chicken breast', 'chocolate cookies', 'banana bread', 'pasta carbonara', 'pizza dough',
  'flights to paris', 'hotels in tokyo', 'travel insurance', 'backpacking europe',
  'weather today', 'news update', 'wordle answer', 'how to tie a tie', 'how to screenshot'
];

const MODIFIERS = [
  'tutorial', 'course', 'for beginners', 'vs python', 'free download', 'book',
  'interview questions', 'examples', 'documentation', 'guide', 'jobs', 'salary',
  'projects', 'online free', 'certification', 'price', 'specs', 'deals', 'cheap',
  'review', 'setup', 'error fix', 'alternative', 'github', 'reddit', 'best 2026',
  'latest news', 'how to use', 'installation', 'cheat sheet', 'tips and tricks'
];

// Filler words to generate massive combinations
const NOUNS = [
  'data', 'code', 'web', 'app', 'system', 'network', 'cloud', 'security', 'database', 'server',
  'model', 'algorithm', 'user', 'interface', 'game', 'player', 'console', 'screen', 'keyboard',
  'mouse', 'charger', 'battery', 'camera', 'lens', 'phone', 'laptop', 'tablet', 'watch', 'ring',
  'flight', 'hotel', 'ticket', 'beach', 'mountain', 'road', 'trip', 'bag', 'shoes', 'shirt',
  'recipe', 'sauce', 'cake', 'bread', 'pizza', 'salad', 'soup', 'meat', 'fish', 'fruit', 'vegetable'
];

const ADJECTIVES = [
  'fast', 'smart', 'best', 'easy', 'simple', 'pro', 'ultra', 'max', 'cheap', 'expensive',
  'modern', 'classic', 'vintage', 'hot', 'cold', 'new', 'old', 'popular', 'top', 'local',
  'global', 'digital', 'virtual', 'real', 'secure', 'open', 'private', 'public', 'heavy', 'light'
];

function generateQueries(targetCount) {
  const querySet = new Set();
  
  // 1. Add combinations of subjects and modifiers (gives realistic queries)
  for (const sub of SUBJECTS) {
    querySet.add(sub);
    for (const mod of MODIFIERS) {
      querySet.add(`${sub} ${mod}`);
    }
  }

  // 2. Add combinations of adjectives, nouns, and modifiers with numbers to avoid collisions
  let iteration = 0;
  while (querySet.size < targetCount) {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const noun1 = NOUNS[Math.floor(Math.random() * NOUNS.length)];
    const noun2 = NOUNS[Math.floor(Math.random() * NOUNS.length)];
    const mod = MODIFIERS[Math.floor(Math.random() * MODIFIERS.length)];
    const num = Math.floor(Math.random() * 50) + 1; // 1 to 50
    
    const choice = Math.random();
    if (choice < 0.15) {
      querySet.add(`${adj} ${noun1}`);
    } else if (choice < 0.3) {
      querySet.add(`${noun1} ${noun2}`);
    } else if (choice < 0.6) {
      querySet.add(`${adj} ${noun1} ${noun2}`);
    } else if (choice < 0.8) {
      querySet.add(`${noun1} ${mod}`);
    } else {
      querySet.add(`${adj} ${noun1} ${noun2} ${num}`);
    }
    
    iteration++;
    if (iteration > targetCount * 5 && querySet.size < targetCount) {
      // Emergency escape, force append numbers to ensure uniqueness
      querySet.add(`query ${querySet.size + 1} for simulation`);
    }
  }

  return Array.from(querySet);
}

function run() {
  console.log(`Initializing SQLite database at: ${DB_PATH}`);
  const db = new DatabaseSync(DB_PATH);

  // Create tables
  db.exec(`
    DROP TABLE IF EXISTS queries;
    DROP TABLE IF EXISTS recent_searches;
    
    CREATE TABLE queries (
      query TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0,
      last_searched_at INTEGER NOT NULL
    );
    
    CREATE TABLE recent_searches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      frequency INTEGER NOT NULL DEFAULT 1,
      timestamp INTEGER NOT NULL
    );

    CREATE INDEX idx_queries_query ON queries(query);
    CREATE INDEX idx_queries_count ON queries(count DESC);
    CREATE INDEX idx_recent_query ON recent_searches(query);
    CREATE INDEX idx_recent_timestamp ON recent_searches(timestamp DESC);
  `);

  console.log('Generating 105,000 unique queries...');
  const queries = generateQueries(105000);
  console.log(`Generated ${queries.length} unique queries. Assigning counts...`);

  // Zipf distribution parameters: Count(rank) = C / (rank ^ alpha)
  const C = 1000000;
  const alpha = 0.75;
  const now = Math.floor(Date.now() / 1000);
  const thirtyDaysAgo = now - 30 * 24 * 60 * 60;

  const insertStmt = db.prepare(`
    INSERT INTO queries (query, count, last_searched_at)
    VALUES (?, ?, ?)
  `);

  // We run in a transaction for speed
  db.exec('BEGIN TRANSACTION;');
  try {
    for (let i = 0; i < queries.length; i++) {
      const rank = i + 1;
      const count = Math.max(1, Math.floor(C / Math.pow(rank, alpha)));
      // Random last searched timestamp in the last 30 days
      const lastSearched = Math.floor(thirtyDaysAgo + Math.random() * (now - thirtyDaysAgo));
      
      insertStmt.run(queries[i], count, lastSearched);
      
      if (i > 0 && i % 25000 === 0) {
        console.log(`  Inserted ${i} queries...`);
      }
    }
    db.exec('COMMIT;');
    console.log('Database seeding completed successfully!');
    
    // Check total count
    const result = db.prepare('SELECT count(*) as total FROM queries').get();
    console.log(`Total queries in DB: ${result.total}`);
  } catch (err) {
    db.exec('ROLLBACK;');
    console.error('Error seeding database:', err);
  }
}

run();
