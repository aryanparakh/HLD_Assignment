// ApexSuggest Frontend Application Logic

// App State
let currentMode = 'basic'; // basic or enhanced
let selectedSuggestionIndex = -1;
let currentSuggestions = [];
let debounceTimer = null;
let metricsInterval = null;

// DOM Elements
const searchInput = document.getElementById('search-input');
const clearBtn = document.getElementById('clear-btn');
const searchSubmitBtn = document.getElementById('search-submit-btn');
const suggestionsDropdown = document.getElementById('suggestions-dropdown');
const searchResponseBanner = document.getElementById('search-response-banner');
const searchResponseMessage = document.getElementById('search-response-message');

// Mode toggle buttons
const modeBasicBtn = document.getElementById('mode-basic-btn');
const modeEnhancedBtn = document.getElementById('mode-enhanced-btn');
const trendingModeLabel = document.getElementById('trending-mode-label');

// Debugger elements
const debugKey = document.getElementById('debug-key');
const debugHash = document.getElementById('debug-hash');
const debugNode = document.getElementById('debug-node');
const debugStatus = document.getElementById('debug-status');
const debugVNode = document.getElementById('debug-vnode');

// SVG Ring Elements
const svgRingPointer = document.getElementById('ring-pointer');
const ringKeyLabel = document.getElementById('ring-key-label');
const ringNode1 = document.getElementById('ring-node-1');
const ringNode2 = document.getElementById('ring-node-2');
const ringNode3 = document.getElementById('ring-node-3');

// Trending list
const trendingList = document.getElementById('trending-list');

// Metrics elements
const metricHitRate = document.getElementById('metric-hit-rate');
const metricHitRateProgress = document.getElementById('metric-hit-rate-progress');
const metricHits = document.getElementById('metric-hits');
const metricMisses = document.getElementById('metric-misses');

const metricWriteReduction = document.getElementById('metric-write-reduction');
const metricWriteReductionProgress = document.getElementById('metric-write-reduction-progress');
const metricApiSearches = document.getElementById('metric-api-searches');
const metricDbWrites = document.getElementById('metric-db-writes');

const metricLatencyP50 = document.getElementById('metric-latency-p50');
const metricLatencyP95 = document.getElementById('metric-latency-p95');
const metricLatencyAvg = document.getElementById('metric-latency-avg');

const metricDbReads = document.getElementById('metric-db-reads');
const metricBuffer = document.getElementById('metric-buffer');

// Cache node key counts
const nodeKeys1 = document.getElementById('node-keys-cache-node-1');
const nodeKeys2 = document.getElementById('node-keys-cache-node-2');
const nodeKeys3 = document.getElementById('node-keys-cache-node-3');

// Simulator elements
const sim50Btn = document.getElementById('sim-50-btn');
const sim250Btn = document.getElementById('sim-250-btn');
const simStatus = document.getElementById('sim-status');
const simStatusText = document.getElementById('sim-status-text');
const resetMetricsBtn = document.getElementById('reset-metrics-btn');

// Base URL configuration (same-origin)
const API_BASE = window.location.origin;

// -------------------------------------------------------------
// Initialization
// -------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  fetchMetrics();
  fetchTrending();
  resetSvgRing();
  
  // Poll metrics every 1.5 seconds
  metricsInterval = setInterval(fetchMetrics, 1500);
});

// Cleanup on page leave
window.addEventListener('beforeunload', () => {
  if (metricsInterval) {
    clearInterval(metricsInterval);
  }
});

// -------------------------------------------------------------
// Event Listeners Setup
// -------------------------------------------------------------
function setupEventListeners() {
  // Input Typing (Debounced)
  searchInput.addEventListener('input', (e) => {
    const val = e.target.value;
    
    // Toggle clear button
    clearBtn.style.display = val.length > 0 ? 'block' : 'none';
    
    // Reset selection index
    selectedSuggestionIndex = -1;

    if (!val.trim()) {
      hideSuggestions();
      resetDebugger();
      resetSvgRing();
      return;
    }

    // Debounce backend suggestion calls (150ms)
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      fetchSuggestions(val.trim());
      fetchCacheDebug(val.trim());
    }, 150);
  });

  // Input Keyboard Navigation
  searchInput.addEventListener('keydown', handleKeyboardNavigation);

  // Clear Input button
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    clearBtn.style.display = 'none';
    hideSuggestions();
    resetDebugger();
    resetSvgRing();
    searchInput.focus();
  });

  // Submit Search on click
  searchSubmitBtn.addEventListener('click', () => {
    submitSearch(searchInput.value);
  });

  // Toggle Mode to Basic
  modeBasicBtn.addEventListener('click', () => {
    setMode('basic');
  });

  // Toggle Mode to Enhanced
  modeEnhancedBtn.addEventListener('click', () => {
    setMode('enhanced');
  });

  // Simulator Buttons
  sim50Btn.addEventListener('click', () => runSimulation(50));
  sim250Btn.addEventListener('click', () => runSimulation(250));

  // Reset/Clear Cache Button
  resetMetricsBtn.addEventListener('click', clearCache);

  // Close dropdown on click outside
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-form-container') && !e.target.closest('.suggestions-dropdown')) {
      hideSuggestions();
    }
  });
}

// -------------------------------------------------------------
// Suggestions & Caching Calls
// -------------------------------------------------------------
async function fetchSuggestions(prefix) {
  try {
    const res = await fetch(`${API_BASE}/suggest?q=${encodeURIComponent(prefix)}&mode=${currentMode}`);
    const data = await res.json();
    
    currentSuggestions = data.suggestions || [];
    renderSuggestions();
  } catch (err) {
    console.error('Error fetching suggestions:', err);
  }
}

async function fetchCacheDebug(prefix) {
  try {
    const res = await fetch(`${API_BASE}/cache/debug?prefix=${encodeURIComponent(prefix)}`);
    if (!res.ok) return;
    const data = await res.json();
    
    renderDebugger(data);
    updateSvgRing(data);
  } catch (err) {
    console.error('Error fetching cache debug info:', err);
  }
}

function renderSuggestions() {
  if (currentSuggestions.length === 0) {
    suggestionsDropdown.innerHTML = '<div class="status">No prefix matches</div>';
    suggestionsDropdown.style.display = 'block';
    return;
  }

  let html = '';
  currentSuggestions.forEach((item, idx) => {
    const isSelected = idx === selectedSuggestionIndex ? 'selected' : '';
    html += `
      <div class="suggestion-item ${isSelected}" data-index="${idx}" data-query="${item.query}">
        <span class="suggestion-text">${escapeHtml(item.query)}</span>
        <span class="suggestion-count">${item.score.toLocaleString()}</span>
      </div>
    `;
  });

  suggestionsDropdown.innerHTML = html;
  suggestionsDropdown.style.display = 'block';

  // Add click listeners to items
  const items = suggestionsDropdown.querySelectorAll('.suggestion-item');
  items.forEach(item => {
    item.addEventListener('click', () => {
      const query = item.getAttribute('data-query');
      searchInput.value = query;
      clearBtn.style.display = 'block';
      hideSuggestions();
      submitSearch(query);
    });
  });
}

function hideSuggestions() {
  suggestionsDropdown.style.display = 'none';
  selectedSuggestionIndex = -1;
}

// -------------------------------------------------------------
// Keyboard Navigation Support
// -------------------------------------------------------------
function handleKeyboardNavigation(e) {
  const items = suggestionsDropdown.querySelectorAll('.suggestion-item');
  
  if (suggestionsDropdown.style.display === 'none' || items.length === 0) {
    if (e.key === 'Enter') {
      submitSearch(searchInput.value);
    }
    return;
  }

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    selectedSuggestionIndex = (selectedSuggestionIndex + 1) % items.length;
    updateHighlightedSuggestion(items);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    selectedSuggestionIndex = (selectedSuggestionIndex - 1 + items.length) % items.length;
    updateHighlightedSuggestion(items);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (selectedSuggestionIndex >= 0 && selectedSuggestionIndex < items.length) {
      const selectedItem = items[selectedSuggestionIndex];
      const query = selectedItem.getAttribute('data-query');
      searchInput.value = query;
      clearBtn.style.display = 'block';
      hideSuggestions();
      submitSearch(query);
    } else {
      submitSearch(searchInput.value);
    }
  } else if (e.key === 'Escape') {
    hideSuggestions();
  }
}

function updateHighlightedSuggestion(items) {
  items.forEach((item, idx) => {
    if (idx === selectedSuggestionIndex) {
      item.classList.add('selected');
      item.scrollIntoView({ block: 'nearest' });
      // Set input text to selection temporarily
      searchInput.value = item.getAttribute('data-query');
    } else {
      item.classList.remove('selected');
    }
  });
  
  // Refresh debug info for currently selected value
  if (selectedSuggestionIndex >= 0) {
    const query = items[selectedSuggestionIndex].getAttribute('data-query');
    fetchCacheDebug(query);
  }
}

// -------------------------------------------------------------
// Search Submission
// -------------------------------------------------------------
async function submitSearch(query) {
  if (!query || !query.trim()) return;
  const trimmed = query.trim();

  try {
    const res = await fetch(`${API_BASE}/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query: trimmed })
    });
    
    const data = await res.json();
    
    // Hide dropdown
    hideSuggestions();
    
    // Display dummy response banner
    searchResponseMessage.innerText = `Searched: "${trimmed}" -> DB response: "${data.message}"`;
    searchResponseBanner.style.display = 'block';
    
    // Fade out response banner after 3 seconds
    setTimeout(() => {
      searchResponseBanner.style.display = 'none';
    }, 4000);
    
    // Refresh trending immediately
    fetchTrending();
  } catch (err) {
    console.error('Error submitting search:', err);
  }
}

// -------------------------------------------------------------
// Mode Switching
// -------------------------------------------------------------
function setMode(mode) {
  currentMode = mode;
  
  if (mode === 'basic') {
    modeBasicBtn.classList.add('active');
    modeEnhancedBtn.classList.remove('active');
    trendingModeLabel.innerText = 'Basic (All-Time)';
    trendingModeLabel.className = 'badge secondary';
  } else {
    modeBasicBtn.classList.remove('active');
    modeEnhancedBtn.classList.add('active');
    trendingModeLabel.innerText = 'Enhanced (Recency)';
    trendingModeLabel.className = 'badge';
  }
  
  // Re-fetch suggestions if something is typed
  if (searchInput.value.trim()) {
    fetchSuggestions(searchInput.value.trim());
  }
  
  // Refresh trending
  fetchTrending();
}

// -------------------------------------------------------------
// Debugger & Stats Rendering
// -------------------------------------------------------------
function renderDebugger(data) {
  debugKey.innerText = data.prefix || '-';
  debugHash.innerText = data.hash ? data.hash.toString(10) : '-';
  
  const node = data.assignedNode || '-';
  debugNode.innerText = node;
  debugNode.className = `debug-val node-badge node-${node}`;

  const status = data.status || '-';
  debugStatus.innerText = status;
  debugStatus.className = `debug-val status-badge status-${status}`;

  debugVNode.innerText = data.matchedVNodeHash 
    ? `Virtual Node: ${data.matchedVNodeHash}` 
    : '-';
}

function resetDebugger() {
  debugKey.innerText = '-';
  debugHash.innerText = '-';
  debugNode.innerText = '-';
  debugNode.className = 'debug-val node-badge';
  debugStatus.innerText = '-';
  debugStatus.className = 'debug-val status-badge';
  debugVNode.innerText = '-';
}

// -------------------------------------------------------------
// Interactive SVG Hash Ring Math & Animators
// -------------------------------------------------------------
function updateSvgRing(data) {
  if (!data || !data.hash) {
    resetSvgRing();
    return;
  }

  // Consistent Hash ring mathematical representation:
  // Hash maps to [0, 2^32 - 1]. Angle = (hash / 2^32) * 2 * PI
  const hashVal = parseFloat(data.hash);
  const maxHash = Math.pow(2, 32);
  const angle = (hashVal / maxHash) * 2 * Math.PI;

  // Track radius is 75, circle center is (100, 100)
  const radius = 75;
  const cx = 100 + radius * Math.cos(angle);
  const cy = 100 + radius * Math.sin(angle);

  // Position pointer dot and animate
  svgRingPointer.setAttribute('cx', cx.toFixed(1));
  svgRingPointer.setAttribute('cy', cy.toFixed(1));
  svgRingPointer.setAttribute('r', '6');

  // Set inner hub prefix text (limit to 6 chars)
  const cleanPrefix = (data.prefix || '').substring(0, 6).toUpperCase();
  ringKeyLabel.textContent = cleanPrefix || 'NONE';

  // Highlight physical cache nodes active states
  const assigned = data.assignedNode || '';
  ringNode1.classList.remove('active-node');
  ringNode2.classList.remove('active-node');
  ringNode3.classList.remove('active-node');

  if (assigned === 'cache-node-1') {
    ringNode1.classList.add('active-node');
  } else if (assigned === 'cache-node-2') {
    ringNode2.classList.add('active-node');
  } else if (assigned === 'cache-node-3') {
    ringNode3.classList.add('active-node');
  }
}

function resetSvgRing() {
  svgRingPointer.setAttribute('r', '0');
  ringKeyLabel.textContent = 'NONE';
  ringNode1.classList.remove('active-node');
  ringNode2.classList.remove('active-node');
  ringNode3.classList.remove('active-node');
}

// -------------------------------------------------------------
// Metrics & Dashboard Updates
// -------------------------------------------------------------
async function fetchMetrics() {
  try {
    const res = await fetch(`${API_BASE}/metrics`);
    const data = await res.json();
    
    // Update Hit Rate
    const hitRate = data.cacheHitRate || 0;
    if (metricHitRate) metricHitRate.innerText = `${hitRate.toFixed(1)}%`;
    if (metricHitRateProgress) metricHitRateProgress.style.width = `${hitRate}%`;
    if (metricHits) metricHits.innerText = data.cacheHits;
    if (metricMisses) metricMisses.innerText = data.cacheMisses;

    // Update Write Reduction
    const writeReduction = data.writeReductionPercent || 0;
    if (metricWriteReduction) metricWriteReduction.innerText = `${writeReduction.toFixed(1)}%`;
    if (metricWriteReductionProgress) metricWriteReductionProgress.style.width = `${writeReduction}%`;
    if (metricApiSearches) metricApiSearches.innerText = data.totalSearchRequests;
    if (metricDbWrites) metricDbWrites.innerText = data.totalDbWrites;

    // Update Latencies
    if (metricLatencyP50) metricLatencyP50.innerHTML = `${data.latency.p50.toFixed(1)}<span class="unit">ms</span>`;
    if (metricLatencyP95) metricLatencyP95.innerHTML = `${data.latency.p95.toFixed(1)}<span class="unit">ms</span>`;
    if (metricLatencyAvg) metricLatencyAvg.innerHTML = `${data.latency.avg.toFixed(1)}<span class="unit">ms</span>`;

    // Update summary labels
    if (metricDbReads) metricDbReads.innerText = data.dbReadsCount;
    if (metricBuffer) metricBuffer.innerText = data.bufferSize || 0;

    // Update node key capacities
    const nodes = data.cacheNodeStats || [];
    nodes.forEach(node => {
      const el = document.getElementById(`node-keys-${node.name}`);
      if (el) {
        el.innerText = node.totalKeys;
      }
      
      const cardEl = document.getElementById(`node-card-${node.name}`);
      if (cardEl) {
        if (node.totalKeys > 0) {
          cardEl.classList.add('active');
        } else {
          cardEl.classList.remove('active');
        }
      }
    });

  } catch (err) {
    console.error('Error fetching metrics:', err);
  }
}

async function fetchTrending() {
  try {
    const res = await fetch(`${API_BASE}/trending?mode=${currentMode}&limit=5`);
    const data = await res.json();
    
    renderTrending(data.trending || []);
  } catch (err) {
    console.error('Error fetching trending searches:', err);
  }
}

function renderTrending(items) {
  if (items.length === 0) {
    trendingList.innerHTML = '<div class="loading-placeholder">No trending searches found yet</div>';
    return;
  }

  let html = '';
  items.forEach((item, index) => {
    html += `
      <div class="trending-item" data-query="${item.query}">
        <span class="trending-rank">#${index + 1}</span>
        <span class="trending-term text-truncate">${escapeHtml(item.query)}</span>
        <span class="trending-score">${item.score.toLocaleString()}</span>
      </div>
    `;
  });

  trendingList.innerHTML = html;

  // Add click handler to trending terms
  const elItems = trendingList.querySelectorAll('.trending-item');
  elItems.forEach(el => {
    el.addEventListener('click', () => {
      const query = el.getAttribute('data-query');
      searchInput.value = query;
      clearBtn.style.display = 'block';
      submitSearch(query);
    });
  });
}

// -------------------------------------------------------------
// Traffic Simulation Driver
// -------------------------------------------------------------
async function runSimulation(count) {
  toggleSimLoading(true, `Simulating ${count} requests...`);
  
  try {
    const res = await fetch(`${API_BASE}/mock-traffic`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ count })
    });
    
    await res.json();
    
    // Let the simulation settle, then fetch updates
    setTimeout(() => {
      fetchMetrics();
      fetchTrending();
      toggleSimLoading(false);
    }, 850);

  } catch (err) {
    console.error('Simulation failed:', err);
    toggleSimLoading(false);
  }
}

function toggleSimLoading(isLoading, text = '') {
  if (isLoading) {
    sim50Btn.disabled = true;
    sim250Btn.disabled = true;
    simStatusText.innerText = text;
    simStatus.style.display = 'flex';
  } else {
    sim50Btn.disabled = false;
    sim250Btn.disabled = false;
    simStatus.style.display = 'none';
  }
}

// -------------------------------------------------------------
// Clear Cache Operations
// -------------------------------------------------------------
async function clearCache() {
  try {
    const res = await fetch(`${API_BASE}/cache/clear`, { method: 'POST' });
    await res.json();
    fetchMetrics();
    resetSvgRing();
    alert('Cache evicted across all logical nodes!');
  } catch (err) {
    console.error('Error clearing cache:', err);
  }
}

// Helper: Escape HTML strings to prevent XSS in demo
function escapeHtml(unsafe) {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
