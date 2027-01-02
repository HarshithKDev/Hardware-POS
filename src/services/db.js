import { openDB } from 'idb';
import { ilikeAny } from '../utils';
import { tidyProduct } from './batchStock';
import { chunk, fetchAllRows } from './fetchAll';
import { supabase } from '../supabaseClient';

const DB_NAME = 'HardwarePOSDB';
const DB_VERSION = 4;

let cachedInventory = null;

let dbPromise = null;

export const initDB = async () => {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion) {
        if (oldVersion < 4) {
          if (db.objectStoreNames.contains('product_master')) {
            db.deleteObjectStore('product_master');
          }
        }
        
        if (!db.objectStoreNames.contains('product_master')) {
          db.createObjectStore('product_master', { keyPath: ['shop_id', 'barcode'] });
        }
        if (!db.objectStoreNames.contains('offline_queue')) {
          db.createObjectStore('offline_queue', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('sync_status')) {
          db.createObjectStore('sync_status', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
};

// Set when the local catalog was filled with just the first page from the server (cold start).
// The next background sync must then be a full one, not a "changes since last time" one.
const PARTIAL_CATALOG_KEY = 'pos_local_catalog_partial';
export const markLocalCatalogPartial = () => { try { localStorage.setItem(PARTIAL_CATALOG_KEY, '1'); } catch { /* storage unavailable */ } };
export const isLocalCatalogPartial = () => { try { return localStorage.getItem(PARTIAL_CATALOG_KEY) === '1'; } catch { return false; } };
export const clearLocalCatalogPartial = () => { try { localStorage.removeItem(PARTIAL_CATALOG_KEY); } catch { /* storage unavailable */ } };

export const saveInventoryBatch = async (items) => {
  if (typeof indexedDB === 'undefined') {
    cachedInventory = items ? [...items] : [];
    return;
  }
  const currentShopId = localStorage.getItem('shop_id');
  const db = await initDB();
  const tx = db.transaction('product_master', 'readwrite');
  items.forEach(item => {
    // Ensure shop_id is present to match keyPath ['shop_id', 'barcode']
    const normalized = {
      ...item,
      shop_id: item.shop_id || currentShopId || 'default',
      barcode: String(item.barcode)
    };
    tx.store.put(normalized);
  });
  await tx.done;
  cachedInventory = null;
};

const isOwnerSession = () => typeof window !== 'undefined' && (
  sessionStorage.getItem('posUserRole') === 'owner' ||
  localStorage.getItem('posUserRole') === 'owner'
);

/**
 * Queries remote product + active batch tables, preferring full tables for owners
 * (preserving cost_price & purchase_cost) and falling back to public views if needed.
 */
const fetchRemoteProductsAndBatches = async ({ shopId, configureProductQuery, limit = null, single = false }) => {
  const owner = isOwnerSession();
  const prodTable = owner ? 'product_master' : 'product_master_public';
  let prodQ = configureProductQuery(supabase.from(prodTable).select('*'));
  if (shopId) prodQ = prodQ.eq('shop_id', shopId);

  let prodRes = single ? await prodQ.maybeSingle() : await (limit ? prodQ.limit(limit) : prodQ);
  let products = single ? (prodRes?.data ? [prodRes.data] : []) : (prodRes?.data || []);
  let readError = prodRes?.error || null;

  if (owner && (prodRes?.error || products.length === 0)) {
    let pubQ = configureProductQuery(supabase.from('product_master_public').select('*'));
    if (shopId) pubQ = pubQ.eq('shop_id', shopId);
    const pubRes = single ? await pubQ.maybeSingle() : await (limit ? pubQ.limit(limit) : pubQ);
    if (!pubRes?.error) {
      products = single ? (pubRes?.data ? [pubRes.data] : []) : (pubRes?.data || []);
      readError = null;
    }
  }
  // A failed read is an error, not "no products" (callers tell the two apart)
  if (readError) throw readError;

  if (products.length === 0) return [];

  const bcs = products.map(r => r.barcode);
  const batchTable = owner ? 'inventory_batches' : 'inventory_batches_public';
  // In groups: a long list makes the address too long, and one answer holds at most 1,000 rows
  const readBatches = async (table) => {
    const rows = [];
    for (const group of chunk(bcs, 100)) {
      const { data, error } = await fetchAllRows(() => {
        let q = supabase.from(table).select('*').in('barcode', group).eq('is_active', true);
        if (shopId) q = q.eq('shop_id', shopId);
        return q.order('batch_id');
      });
      if (error) throw error;
      rows.push(...(data || []));
    }
    return rows;
  };
  let bData = null;
  let batchError = null;
  try { bData = await readBatches(batchTable); } catch (e) { batchError = e; }
  if (owner && (batchError || bData.length === 0)) {
    try {
      const pub = await readBatches('inventory_batches_public');
      if (pub.length > 0 || batchError) bData = pub;
      batchError = null;
    } catch (e) { batchError ||= e; }
  }
  // Products saved here without their batches could not be sold until the next full sync
  if (batchError) throw batchError;

  const bMap = {};
  (bData || []).forEach(b => {
    if (!bMap[b.barcode]) bMap[b.barcode] = [];
    bMap[b.barcode].push(b);
  });

  return products.map(r => ({ ...r, batches: bMap[r.barcode] || [] }));
};

export const getInventoryItemByBarcode = async (barcode) => {
  if (!barcode) return null;
  const shopId = localStorage.getItem('shop_id');
  const strBarcode = String(barcode).trim();
  const numBarcode = Number(strBarcode);
  let item = null;

  if (typeof indexedDB === 'undefined') {
    item = (cachedInventory || []).find(i => (!shopId || !i.shop_id || i.shop_id === shopId) && (String(i.barcode) === strBarcode || (!isNaN(numBarcode) && Number(i.barcode) === numBarcode)));
  } else {
    try {
      const db = await initDB();
      // 1. Direct composite key lookup
      if (shopId) {
        item = await db.get('product_master', [shopId, strBarcode]);
        if (!item && !isNaN(numBarcode)) {
          item = await db.get('product_master', [shopId, numBarcode]);
        }
      }
      if (!item) {
        item = await db.get('product_master', ['default', strBarcode]);
      }

      // 2. Fast scan if keyPath format differs
      if (!item) {
        const tx = db.transaction('product_master', 'readonly');
        let cursor = await tx.store.openCursor();
        while (cursor) {
          const val = cursor.value;
          const matchShop = !shopId || !val.shop_id || val.shop_id === shopId || val.shop_id === 'default';
          const matchBarcode = String(val.barcode) === strBarcode || (!isNaN(numBarcode) && Number(val.barcode) === numBarcode);
          if (matchShop && matchBarcode) {
            item = val;
            break;
          }
          cursor = await cursor.continue();
        }
      }
    } catch (e) {
      console.warn("Local IDB lookup error:", e);
    }
  }

  // Fallback to remote database ONLY if missing from local IndexedDB
  if (!item && typeof navigator !== 'undefined' && navigator.onLine && supabase) {
    try {
      const results = await fetchRemoteProductsAndBatches({
        shopId,
        single: true,
        configureProductQuery: (q) => q.eq('barcode', strBarcode)
      });
      if (results.length > 0) {
        item = results[0];
        await saveInventoryBatch([item]);
      }
    } catch (e) {
      console.warn("Fallback remote product lookup failed:", e);
    }
  }

  if (item && item.batches) {
    item.batches = item.batches.filter(b => b.is_active !== false);
  }
  return tidyProduct(item);
};

// Cached Categories & Subcategories helpers for instant 0ms loads
/**
 * React Query options for a list this device keeps a saved copy of: the saved copy shows straight
 * away, and the server is still asked for the current list. An empty saved copy is not used: it
 * used to count as fresh data for 5 minutes, so a page said "nothing here" while the shop had items.
 * `read` is only called when the query has no data yet.
 */
export const savedListSeed = (read) => ({
  initialData: () => {
    const list = read();
    return Array.isArray(list) && list.length > 0 ? list : undefined;
  },
  initialDataUpdatedAt: 0,
});

export const getLocalCategories = (shopId) => {
  try {
    const raw = localStorage.getItem(`cached_categories_${shopId || 'default'}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(c => (typeof c === 'string' ? { name: c } : c))
      .filter(c => c && typeof c.name === 'string' && c.name.trim());
  } catch (e) {
    return [];
  }
};

export const setLocalCategories = (shopId, categories) => {
  try {
    const normalized = (categories || [])
      .map(c => (typeof c === 'string' ? { name: c } : c))
      .filter(c => c && typeof c.name === 'string' && c.name.trim());
    localStorage.setItem(`cached_categories_${shopId || 'default'}`, JSON.stringify(normalized));
  } catch (e) {}
};

export const getLocalSubcategories = (shopId) => {
  try {
    const raw = localStorage.getItem(`cached_subcategories_${shopId || 'default'}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(s => (typeof s === 'string' ? { name: s, category_name: '' } : s))
      .filter(s => s && typeof s.name === 'string' && s.name.trim());
  } catch (e) {
    return [];
  }
};

export const setLocalSubcategories = (shopId, subcategories) => {
  try {
    const normalized = (subcategories || [])
      .map(s => (typeof s === 'string' ? { name: s, category_name: '' } : s))
      .filter(s => s && typeof s.name === 'string' && s.name.trim());
    localStorage.setItem(`cached_subcategories_${shopId || 'default'}`, JSON.stringify(normalized));
  } catch (e) {}
};

/**
 * Linguistic helper to stem plurals to singular forms for hardware terminology.
 * (e.g., 'screws' -> 'screw', 'elbows' -> 'elbow', 'inches' -> 'inch')
 */
export function getStem(word) {
  if (!word || word.length <= 3) return word;
  // Plurals ending in -ches, -shes, -sses, -xes, -zes (e.g. inches -> inch, boxes -> box)
  if (/(?:ch|sh|ss|x|z)es$/i.test(word)) {
    return word.slice(0, -2);
  }
  // Standard plurals ending in -s (e.g. screws -> screw, pipes -> pipe, elbows -> elbow)
  if (word.endsWith('s')) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Normalizes hardware dimensions, acronyms, and special characters for token comparison.
 * e.g., 'G.I. Pipe' -> 'gi pipe', '1/2"' -> '1/2 inch', '2.5mm' -> '2.5 mm', punctuation -> spaces
 */
export function normalizeSearchText(text) {
  if (!text) return '';
  return String(text)
    .toLowerCase()
    // Acronyms with periods: G.I. -> gi, M.S. -> ms, S.S. -> ss
    .replace(/\b([a-z])\.([a-z])(?:\.([a-z]))?(?:\.)?/g, '$1$2$3')
    // Periods not between digits (preserve 2.5, convert sq.mm -> sq mm, no.1 -> no 1)
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    // Normalize dimensions: 1/2" or 1" -> 1/2 inch, 1 inch
    .replace(/(\d+(?:\/\d+|\.\d+)?)\s*"/g, '$1 inch ')
    // 10' -> 10 ft
    .replace(/(\d+(?:\/\d+|\.\d+)?)\s*'/g, '$1 ft ')
    // Metric & imperial units: separate numbers from unit suffixes (2.5mm -> 2.5 mm, 1/2inch -> 1/2 inch)
    .replace(/(\d+(?:\/\d+|\.\d+)?)\s*(sqmm|sqft|mm|cm|mtr|m|ft|inch|inches|kg|gms|gm|g)\b/gi, '$1 $2 ')
    // Replace punctuation and symbols with spaces, preserving fractions (/) and decimals (.)
    .replace(/["'\-;,:\\_()[\]{}!@#$%^&*+=|~`?<>]/g, ' ')
    // Collapse multi-spaces
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits query string into distinct normalized search tokens.
 */
export function tokenizeQuery(query) {
  if (!query) return [];
  const normalized = normalizeSearchText(query);
  return normalized.split(/\s+/).filter(t => t.length > 0);
}

/**
 * Custom Multi-Token Ranked Scorer (0 KB dependencies)
 * Computes relevance score for hardware & electrical product matches:
 * - Exact barcode match: 10,000 pts
 * - Barcode prefix match: 3,000 pts
 * - Exact product name match: 5,000 pts
 * - Multi-token requirement: Every query token must match in barcode, name, category, or unit
 * - Prefix word match vs exact word match bonuses
 * - Shorter name tie-breaker bonus
 */
export function scoreProductSearch(product, queryTokens, rawCleanQuery) {
  if (!product || !queryTokens || queryTokens.length === 0) return 0;

  const rawBarcode = String(product.barcode || '').trim().toLowerCase();
  const rawName = String(product.name || '').trim().toLowerCase();
  const category = String(product.category || '').trim().toLowerCase();
  const subCategory = String(product.sub_category || '').trim().toLowerCase();
  const unit = String(product.unit || '').trim().toLowerCase();

  // 1. FAST PATH: Exact Barcode Match
  if (rawBarcode === rawCleanQuery) {
    return 10000;
  }

  // 2. Barcode Prefix Match (e.g. typing '100' matches barcode '1001')
  if (rawCleanQuery.length >= 2 && rawBarcode.startsWith(rawCleanQuery)) {
    return 3000 + (rawBarcode.length === rawCleanQuery.length ? 500 : 0);
  }

  // 3. Exact Full Name Match
  if (rawName === rawCleanQuery) {
    return 5000;
  }

  const normName = normalizeSearchText(product.name);
  const nameWords = normName.split(/\s+/).filter(Boolean);

  // Multi-Token Requirement: EVERY token must be matched in barcode, name, category, or unit
  for (const token of queryTokens) {
    const tokenStem = getStem(token);

    // Barcode matching: exact token match, or prefix match of at least 3 characters
    const inBarcode = rawBarcode === token || (token.length >= 3 && rawBarcode.startsWith(token));

    // Name matching: substring or stem match
    const inName = normName.includes(token) || (tokenStem && normName.includes(tokenStem));

    // Category / Subcategory / Unit matching
    const inCat = category.includes(token) || subCategory.includes(token) || unit === token;

    // Unit synonym matching (e.g. 'inch' or 'in' matched if product has fraction or unit 'inch')
    const inUnitSynonym = (token === 'inch' || token === 'in') && (normName.includes('inch') || unit === 'inch' || /\d+\/\d+/.test(normName));

    if (!inBarcode && !inName && !inCat && !inUnitSynonym) {
      return 0; // Missing token, discard
    }
  }

  let score = 100;

  // Bonus: Product name starts with the raw search query
  if (normName.startsWith(rawCleanQuery)) {
    score += 1500;
  } else if (normName.includes(rawCleanQuery)) {
    score += 600;
  }

  // Bonus: First word of product name matches first query token
  if (nameWords.length > 0 && queryTokens.length > 0) {
    const token0Stem = getStem(queryTokens[0]);
    if (nameWords[0] === queryTokens[0] || (token0Stem && nameWords[0] === token0Stem)) {
      score += 400;
    } else if (nameWords[0].startsWith(queryTokens[0])) {
      score += 250;
    }
  }

  // Bonus: Query tokens appear consecutively in the name
  if (queryTokens.length > 1 && normName.includes(queryTokens.join(' '))) {
    score += 300;
  }

  // Token-level scoring
  for (const token of queryTokens) {
    const tokenStem = getStem(token);

    if (nameWords.some(w => w === token || (tokenStem && w === tokenStem))) {
      score += 200; // Exact word match (e.g. 'tap' in 'brass tap')
    } else if (nameWords.some(w => w.startsWith(token) || (tokenStem && w.startsWith(tokenStem)))) {
      score += 100; // Prefix word match (e.g. 'tap' in 'tapping screw')
    } else if (normName.includes(token)) {
      score += 30; // Internal substring match
    }

    if (rawBarcode === token) {
      score += 500;
    } else if (token.length >= 3 && rawBarcode.startsWith(token)) {
      score += 250;
    }

    if (category.includes(token) || subCategory.includes(token) || unit === token) {
      score += 30;
    }
  }

  // Brevity bonus: concise names rank slightly higher for specific searches
  const lengthBonus = Math.max(0, 50 - Math.floor(rawName.length * 0.4));
  score += lengthBonus;

  return score;
}

const compareBarcodes = (a, b) => {
  const numA = parseInt(a, 10);
  const numB = parseInt(b, 10);
  if (!isNaN(numA) && !isNaN(numB)) {
    return numA - numB;
  }
  return String(a).localeCompare(String(b));
};

const applySort = (items, sortOption) => {
  if (sortOption === 'barcode-asc') items.sort((a, b) => compareBarcodes(a.barcode, b.barcode));
  else if (sortOption === 'barcode-desc') items.sort((a, b) => compareBarcodes(b.barcode, a.barcode));
  else if (sortOption === 'name-asc') items.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  else if (sortOption === 'name-desc') items.sort((a, b) => (b.name || '').localeCompare(a.name || ''));
  else if (sortOption === 'category-asc') items.sort((a, b) => (a.category || '').localeCompare(b.category || ''));
  else if (sortOption === 'category-desc') items.sort((a, b) => (b.category || '').localeCompare(a.category || ''));
  else if (sortOption === 'subcategory-asc') items.sort((a, b) => (a.sub_category || '').localeCompare(b.sub_category || ''));
  else if (sortOption === 'subcategory-desc') items.sort((a, b) => (b.sub_category || '').localeCompare(a.sub_category || ''));
  else if (sortOption === 'whsestock-asc') items.sort((a, b) => {
    const getWhse = (item) => (item.batches?.length ? item.batches.filter(b => b.is_active !== false).reduce((sum, batch) => sum + Number(batch.stock_warehouse), 0) : Number(item.stock_warehouse || 0));
    return getWhse(a) - getWhse(b);
  });
  else if (sortOption === 'whsestock-desc') items.sort((a, b) => {
    const getWhse = (item) => (item.batches?.length ? item.batches.filter(b => b.is_active !== false).reduce((sum, batch) => sum + Number(batch.stock_warehouse), 0) : Number(item.stock_warehouse || 0));
    return getWhse(b) - getWhse(a);
  });
  else if (sortOption === 'storestock-asc') items.sort((a, b) => {
    const getStore = (item) => (item.batches?.length ? item.batches.filter(b => b.is_active !== false).reduce((sum, batch) => sum + Number(batch.stock_store), 0) : Number(item.stock_store || 0));
    return getStore(a) - getStore(b);
  });
  else if (sortOption === 'storestock-desc') items.sort((a, b) => {
    const getStore = (item) => (item.batches?.length ? item.batches.filter(b => b.is_active !== false).reduce((sum, batch) => sum + Number(batch.stock_store), 0) : Number(item.stock_store || 0));
    return getStore(b) - getStore(a);
  });
  else if (sortOption === 'price-asc') items.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
  else if (sortOption === 'price-desc') items.sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
  else items.sort((a, b) => compareBarcodes(a.barcode, b.barcode));
};

export const getInventoryByQuery = async ({
  limit = 50,
  offset = 0,
  search,
  category,
  subcategory,
  sortOption,
  status = 'active'
}) => {
  let allItems;
  if (cachedInventory && cachedInventory.length > 0) {
    allItems = [...cachedInventory];
  } else if (typeof indexedDB !== 'undefined') {
    const db = await initDB();
    const tx = db.transaction('product_master', 'readonly');
    cachedInventory = await tx.store.getAll();
    allItems = [...(cachedInventory || [])];
  } else {
    allItems = [];
  }
  
  const currentShopId = localStorage.getItem('shop_id');
  if (currentShopId) {
    allItems = allItems.filter(i => !i.shop_id || i.shop_id === currentShopId);
  }
  // This device has no products of this shop yet (new device, or browser data cleared)
  const noLocalCatalog = allItems.length === 0;
  // ...and the server could not be reached to fetch them: the list is unknown, not empty
  let catalogUnavailable = false;
  
  if (status === 'deactivated') {
    allItems = allItems.filter(i => i.is_active === false);
  } else {
    allItems = allItems.filter(i => i.is_active !== false);
  }

  // Filter out any inactive batches on active items
  allItems.forEach(i => {
    if (i.batches) {
      i.batches = i.batches.filter(b => b.is_active !== false);
    }
    tidyProduct(i);
  });

  // Cold start fallback if local IndexedDB is empty and app is online
  if (allItems.length === 0 && typeof navigator !== 'undefined' && navigator.onLine && supabase) {
    try {
      const enriched = await fetchRemoteProductsAndBatches({
        shopId: currentShopId,
        limit: limit || 100,
        configureProductQuery: (q) => q.eq('is_active', status !== 'deactivated')
      });
      if (enriched.length > 0) {
        await saveInventoryBatch(enriched);
        markLocalCatalogPartial();
        allItems = enriched;
      }
    } catch (e) {
      console.warn('[DB] Cold start fallback error:', e?.message);
      if (noLocalCatalog) catalogUnavailable = true;
    }
  } else if (allItems.length === 0 && noLocalCatalog) {
    catalogUnavailable = true; // offline
  }

  if (category) {
    const catLower = category.trim().toLowerCase();
    allItems = allItems.filter(i => i.category === category || (i.category && i.category.trim().toLowerCase() === catLower));
  }
  if (subcategory) {
    const subLower = subcategory.trim().toLowerCase();
    allItems = allItems.filter(i => i.sub_category === subcategory || (i.sub_category && i.sub_category.trim().toLowerCase() === subLower));
  }

  // Multi-Token Ranked Search Scorer
  const cleanSearch = (search || '').trim().toLowerCase();
  const queryTokens = cleanSearch ? tokenizeQuery(cleanSearch) : [];

  if (queryTokens.length > 0) {
    const scoredItems = [];
    for (const item of allItems) {
      const score = scoreProductSearch(item, queryTokens, cleanSearch);
      if (score > 0) {
        scoredItems.push({ item, score });
      }
    }

    // If user explicitly picked a non-default column sort (e.g. store stock, warehouse stock, name),
    // respect that order; otherwise rank by search score descending
    const isExplicitCustomSort = sortOption && sortOption !== 'barcode-asc' && sortOption !== 'relevance';

    if (isExplicitCustomSort) {
      allItems = scoredItems.map(s => s.item);
      applySort(allItems, sortOption);
    } else {
      // Relevance-ranked order
      scoredItems.sort((a, b) => {
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        return compareBarcodes(a.item.barcode, b.item.barcode);
      });
      allItems = scoredItems.map(s => s.item);
    }

    // Remote fallback if local IndexedDB returned 0 matches but network is online
    if (allItems.length === 0 && typeof navigator !== 'undefined' && navigator.onLine && supabase) {
      try {
        const enriched = await fetchRemoteProductsAndBatches({
          shopId: currentShopId,
          limit: limit || 50,
          configureProductQuery: (q) =>
            q.or(ilikeAny(['name', 'barcode'], cleanSearch))
              .eq('is_active', status !== 'deactivated')
        });
        if (enriched.length > 0) {
          await saveInventoryBatch(enriched);
          allItems = enriched;
        }
      } catch (e) {
        console.warn('[DB] Fallback search error:', e);
      }
    }
  } else {
    applySort(allItems, sortOption);
  }

  const start = Number(offset) || 0;
  const end = limit !== undefined && limit !== null ? start + Number(limit) : allItems.length;
  const pageSlice = allItems.slice(start, end);

  return {
    data: pageSlice,
    items: pageSlice,
    totalCount: allItems.length,
    catalogUnavailable,
  };
};

export const queueOfflineTransaction = async (payload) => {
  const db = await initDB();
  const timestamp = new Date().toISOString();
  const shopId = payload.shop_id || localStorage.getItem('shop_id');
  await db.put('offline_queue', { ...payload, shop_id: shopId, queued_at: timestamp, status: 'pending', error_message: null });
};

export const getOfflineQueue = async (targetShopId) => {
  const db = await initDB();
  const all = await db.getAll('offline_queue');
  const shopId = targetShopId || localStorage.getItem('shop_id');
  if (shopId) {
    return all.filter(tx => !tx.shop_id || tx.shop_id === shopId);
  }
  return all;
};

export const deleteOfflineTransaction = async (id) => {
  const db = await initDB();
  await db.delete('offline_queue', id);
};

// Marks a queued sale as "being sent right now". If the app is closed/crashes while
// in this state we can't know whether the server recorded it, so the next flush moves
// it to "failed" for a human to check instead of re-sending it (prevents duplicate bills).
export const markTransactionSubmitting = async (id) => {
  const db = await initDB();
  const tx = await db.get('offline_queue', id);
  if (!tx || (tx.status && tx.status !== 'pending')) return false;
  await db.put('offline_queue', { ...tx, status: 'submitting', submitted_at: new Date().toISOString() });
  return true;
};

export const markTransactionFailed = async (id, errorMessage) => {
  const db = await initDB();
  const tx = await db.get('offline_queue', id);
  if (tx) {
    await db.put('offline_queue', { ...tx, status: 'failed', error_message: errorMessage });
  }
};

/** Back in the queue. `attempts` counts automatic retries; a person's Retry starts again at 0. */
export const requeueTransaction = async (id, attempts = 0) => {
  const db = await initDB();
  const tx = await db.get('offline_queue', id);
  if (tx) {
    await db.put('offline_queue', { ...tx, status: 'pending', error_message: null, attempts });
  }
};

export const getFailedTransactions = async (targetShopId) => {
  const db = await initDB();
  const all = await db.getAll('offline_queue');
  const shopId = targetShopId || localStorage.getItem('shop_id');
  return all.filter(tx => tx.status === 'failed' && (!shopId || !tx.shop_id || tx.shop_id === shopId));
};

export const getSyncStatus = async (key) => {
  const db = await initDB();
  return db.get('sync_status', key);
};

export const setSyncStatus = async (key, value) => {
  const db = await initDB();
  await db.put('sync_status', { key, ...value });
};

export const getLocalInventoryCount = async (targetShopId) => {
  const db = await initDB();
  const shopId = targetShopId || localStorage.getItem('shop_id');
  const all = await db.getAll('product_master');
  return all.filter(i => !shopId || !i.shop_id || i.shop_id === shopId).length;
};

export const deleteInventoryItemByBarcode = async (barcode, targetShopId) => {
  const db = await initDB();
  const shopId = targetShopId || localStorage.getItem('shop_id');
  await db.delete('product_master', [shopId, barcode]);
  cachedInventory = null;
};

export const deleteOrphanedInventory = async (syncedBarcodes) => {
  const db = await initDB();
  const tx = db.transaction('product_master', 'readwrite');
  let cursor = await tx.store.openCursor();
  const shopId = localStorage.getItem('shop_id');
  while (cursor) {
    const itemShopId = cursor.value.shop_id;
    const bc = cursor.value.barcode;
    const bcStr = String(bc);
    if ((!itemShopId || itemShopId === shopId) && !syncedBarcodes.has(bcStr) && !syncedBarcodes.has(bc)) {
      cursor.delete();
    }
    cursor = await cursor.continue();
  }
  await tx.done;
  cachedInventory = null;
};


// Fields only the owner should see. When the owner logs out on a shared counter,
// these are removed from the local catalog so the next (staff) user can't read them
// from the browser's storage. The catalog itself is kept so offline billing still works.
const OWNER_ONLY_FIELDS = ['cost_price', 'purchase_cost'];

export const stripOwnerOnlyDataFromLocalInventory = async () => {
  cachedInventory = null;
  if (typeof indexedDB === 'undefined') return;
  const db = await initDB();
  const tx = db.transaction(['product_master', 'sync_status'], 'readwrite');
  let cursor = await tx.objectStore('product_master').openCursor();
  while (cursor) {
    const item = { ...cursor.value };
    let changed = false;
    for (const f of OWNER_ONLY_FIELDS) {
      if (f in item) { delete item[f]; changed = true; }
    }
    if (Array.isArray(item.batches)) {
      item.batches = item.batches.map((b) => {
        if (!b || typeof b !== 'object') return b;
        const nb = { ...b };
        for (const f of OWNER_ONLY_FIELDS) {
          if (f in nb) { delete nb[f]; changed = true; }
        }
        return nb;
      });
    }
    if (changed) await cursor.update(item);
    cursor = await cursor.continue();
  }
  // Make the owner's next login do one full sync to bring cost data back
  const statusStore = tx.objectStore('sync_status');
  let sCursor = await statusStore.openCursor();
  while (sCursor) {
    if (String(sCursor.key).endsWith('_owner')) {
      await sCursor.update({ ...sCursor.value, synced_with_cost: false });
    }
    sCursor = await sCursor.continue();
  }
  await tx.done;
};

/** All active screw-box products in this shop's local catalog (works offline). */
export const getLocalScrewBoxes = async (targetShopId) => {
  const shopId = targetShopId || localStorage.getItem('shop_id');
  let all = [];
  if (typeof indexedDB === 'undefined') {
    all = cachedInventory || [];
  } else {
    const db = await initDB();
    all = await db.getAll('product_master');
  }
  return all
    .filter(i => (!shopId || !i.shop_id || i.shop_id === shopId)
      && i.is_active !== false
      && String(i.unit || '').toUpperCase() === 'BOX')
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
};
