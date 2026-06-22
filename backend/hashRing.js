/**
 * Consistent Hash Ring implementation.
 * Maps keys to physical nodes using virtual nodes for uniform distribution.
 */
export class HashRing {
  constructor(nodes = [], virtualNodeCount = 40) {
    this.virtualNodeCount = virtualNodeCount;
    this.ring = []; // Array of { hash, node }
    this.nodes = new Set();

    for (const node of nodes) {
      this.addNode(node);
    }
  }

  /**
   * FNV-1a 32-bit non-cryptographic hash (fast and uniform distribution)
   */
  hashKey(key) {
    let hash = 2166136261;
    for (let i = 0; i < key.length; i++) {
      hash ^= key.charCodeAt(i);
      hash = (hash * 16777619) >>> 0; // Force unsigned 32-bit integer
    }
    return hash;
  }

  /**
   * Add a physical node to the ring, generating virtual nodes for it.
   */
  addNode(node) {
    if (this.nodes.has(node)) return;
    this.nodes.add(node);

    for (let i = 0; i < this.virtualNodeCount; i++) {
      const vNodeName = `${node}-v${i}`;
      const hash = this.hashKey(vNodeName);
      this.ring.push({ hash, node });
    }

    // Keep the ring sorted by hash ascending
    this.ring.sort((a, b) => a.hash - b.hash);
  }

  /**
   * Remove a physical node and its virtual nodes from the ring.
   */
  removeNode(node) {
    if (!this.nodes.has(node)) return;
    this.nodes.delete(node);

    this.ring = this.ring.filter((vNode) => vNode.node !== node);
  }

  /**
   * Route a key to the closest physical node clockwise.
   */
  getNode(key) {
    if (this.ring.length === 0) return null;

    const hash = this.hashKey(key);
    
    // Find the first virtual node with a hash >= key's hash
    const idx = this.binarySearch(hash);
    
    // If not found, wrap around to the first node
    const matchedVNode = this.ring[idx % this.ring.length];
    return matchedVNode.node;
  }

  /**
   * Binary search helper to find the index of the first node with hash >= target
   */
  binarySearch(targetHash) {
    let low = 0;
    let high = this.ring.length - 1;

    // If target is larger than all hashes, wrap around (points to index 0)
    if (targetHash > this.ring[high].hash) {
      return 0;
    }

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const midHash = this.ring[mid].hash;

      if (midHash === targetHash) {
        return mid;
      } else if (midHash < targetHash) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    return low;
  }

  /**
   * Get detailed debugging info for a key
   */
  getDebugInfo(key) {
    if (this.ring.length === 0) {
      return { error: 'Ring is empty' };
    }

    const keyHash = this.hashKey(key);
    const idx = this.binarySearch(keyHash);
    const matchedVNode = this.ring[idx % this.ring.length];

    return {
      key,
      keyHash,
      matchedVNodeHash: matchedVNode.hash,
      assignedNode: matchedVNode.node,
      totalVirtualNodes: this.ring.length,
      allPhysicalNodes: Array.from(this.nodes)
    };
  }
}
