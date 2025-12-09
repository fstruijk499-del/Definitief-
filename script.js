// ==================== UUID GENERATOR ====================
function generateUUID() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

// ==================== DATA LAYER ABSTRACTION ====================
const STORAGE_KEY = 'albumOfTheDay';
const DB_NAME = 'AlbumOfTheDayDB';
const DB_VERSION = 1;
const STORE_NAME = 'albums';
const INDEX_DB_THRESHOLD = 50;

class DataLayer {
  constructor() {
    this.db = null;
    this.useIndexedDB = false;
    this.albums = [];
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    const localData = this._loadFromLocalStorage();
    this.albums = localData;
    if (localData.length >= INDEX_DB_THRESHOLD && this._isIndexedDBAvailable()) {
      await this._initIndexedDB();
      if (this.db) {
        await this._migrateToIndexedDB(localData);
        this.useIndexedDB = true;
      }
    }
    this.initialized = true;
    this._scheduleIntegrityCheck();
    return this.albums;
  }

  _isIndexedDBAvailable() {
    try {
      return 'indexedDB' in window && indexedDB !== null;
    } catch { return false; }
  }

  _loadFromLocalStorage() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) return this._repairAlbums(parsed);
      }
    } catch (e) { console.error('LocalStorage load failed:', e); }
    return [];
  }

  _saveToLocalStorage(albums) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(albums));
      this._cacheForOffline(albums);
      return true;
    } catch (e) {
      if (e.name === 'QuotaExceededError') {
        console.warn('LocalStorage quota exceeded, switching to IndexedDB');
        this._switchToIndexedDB();
      }
      return false;
    }
  }

  async _initIndexedDB() {
    return new Promise((resolve) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onerror = () => { console.error('IndexedDB open failed'); resolve(null); };
      request.onsuccess = (e) => { this.db = e.target.result; resolve(this.db); };
      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('date', 'date', { unique: false });
          store.createIndex('rating', 'rating', { unique: false });
        }
      };
    });
  }

  async _migrateToIndexedDB(albums) {
    if (!this.db) return;
    const tx = this.db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const album of albums) {
      store.put(album);
    }
    return new Promise((resolve) => {
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  }

  async _switchToIndexedDB() {
    if (!this._isIndexedDBAvailable()) return;
    await this._initIndexedDB();
    if (this.db) {
      await this._migrateToIndexedDB(this.albums);
      this.useIndexedDB = true;
    }
  }

  async _loadFromIndexedDB() {
    if (!this.db) return [];
    return new Promise((resolve) => {
      const tx = this.db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const request = store.getAll();
      request.onsuccess = () => resolve(this._repairAlbums(request.result || []));
      request.onerror = () => resolve([]);
    });
  }

  async _saveToIndexedDB(albums) {
    if (!this.db) return false;
    const tx = this.db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.clear();
    for (const album of albums) {
      store.put(album);
    }
    return new Promise((resolve) => {
      tx.oncomplete = () => { this._cacheForOffline(albums); resolve(true); };
      tx.onerror = () => resolve(false);
    });
  }

  _repairAlbums(albums) {
    if (!Array.isArray(albums)) return [];
    const repaired = [];
    const seenIds = new Set();
    for (let album of albums) {
      if (!album || typeof album !== 'object') continue;
      if (!album.id || typeof album.id !== 'string' || seenIds.has(album.id)) {
        album.id = generateUUID();
      }
      seenIds.add(album.id);
      album.name = typeof album.name === 'string' ? album.name : 'Unknown Album';
      album.artist = typeof album.artist === 'string' ? album.artist : 'Unknown Artist';
      album.cover = typeof album.cover === 'string' ? album.cover : '';
      album.date = typeof album.date === 'string' && !isNaN(Date.parse(album.date)) ? album.date : new Date().toISOString().split('T')[0];
      album.rating = this._parseRating(album.rating);
      album.notes = typeof album.notes === 'string' ? album.notes : '';
      album.releaseYear = album.releaseYear ? String(album.releaseYear) : '';
      album.spotifyId = typeof album.spotifyId === 'string' ? album.spotifyId : '';
      repaired.push(album);
    }
    return repaired;
  }

  _parseRating(rating) {
    const num = parseFloat(rating);
    if (isNaN(num)) return '5.0';
    return Math.min(10, Math.max(0, num)).toFixed(1);
  }

  _cacheForOffline(albums) {
    if ('caches' in window) {
      caches.open('album-data-v1').then(cache => {
        cache.put('/albums-data.json', new Response(JSON.stringify(albums)));
      }).catch(() => {});
    }
  }

  _scheduleIntegrityCheck() {
    setTimeout(() => this._runIntegrityCheck(), 5000);
    setInterval(() => this._runIntegrityCheck(), 60000);
  }

  async _runIntegrityCheck() {
    const before = JSON.stringify(this.albums);
    this.albums = this._repairAlbums(this.albums);
    const after = JSON.stringify(this.albums);
    if (before !== after) {
      console.log('Data integrity check: repairs applied');
      await this.save();
    }
  }

  async getAll() {
    if (this.useIndexedDB && this.db) {
      this.albums = await this._loadFromIndexedDB();
    }
    return this.albums;
  }

  async save() {
    if (this.useIndexedDB && this.db) {
      return await this._saveToIndexedDB(this.albums);
    }
    const success = this._saveToLocalStorage(this.albums);
    if (this.albums.length >= INDEX_DB_THRESHOLD && !this.useIndexedDB) {
      await this._switchToIndexedDB();
    }
    return success;
  }

  async add(album) {
    album.id = generateUUID();
    this.albums.push(album);
    return await this.save();
  }

  async update(id, updates) {
    const idx = this.albums.findIndex(a => a.id === id);
    if (idx !== -1) {
      this.albums[idx] = { ...this.albums[idx], ...updates };
      return await this.save();
    }
    return false;
  }

  async delete(id) {
    this.albums = this.albums.filter(a => a.id !== id);
    return await this.save();
  }

  getById(id) {
    return this.albums.find(a => a.id === id);
  }
}

const dataLayer = new DataLayer();

// ==================== SPOTIFY INTEGRATION ====================
async function fetchSpotifyData(url) {
  const albumIdMatch = url.match(/album[\/:]([a-zA-Z0-9]+)/);
  if (!albumIdMatch) throw new Error('Invalid Spotify URL');
  const albumId = albumIdMatch[1];
  const cleanUrl = `https://open.spotify.com/album/${albumId}`;
  const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(cleanUrl)}`;
  const response = await fetch(oembedUrl);
  if (!response.ok) throw new Error('Failed to fetch album data');
  const data = await response.json();
  const title = data.title || '';
  let albumName = title;
  let artistName = 'Unknown Artist';
  if (title.includes(' by ')) {
    const parts = title.split(' by ');
    albumName = parts[0].trim();
    artistName = parts.slice(1).join(' by ').trim();
  }
  const cover = data.thumbnail_url || '';
  return { albumName, artistName, cover, spotifyId: albumId };
}

// ==================== UI ELEMENTS ====================
const $ = id => document.getElementById(id);
const addBtn = $('add-btn');
const modal = $('modal');
const modalTitle = $('modal-title');
const saveBtn = $('save-btn');
const cancelBtn = $('cancel-btn');
const albumContainer = $('album-container');
const navTabs = $('nav-tabs');
const searchInput = $('search-input');
const clearSearchBtn = $('clear-search-btn');
const sortSelect = $('sort-select');
const loadingIndicator = $('loading-indicator');
const filterToggleBtn = $('filter-toggle-btn');
const filterPanel = $('filter-panel');
const ratingMinInput = $('rating-min');
const ratingMaxInput = $('rating-max');
const releaseYearMinInput = $('release-year-min');
const releaseYearMaxInput = $('release-year-max');
const dateMinInput = $('date-min');
const dateMaxInput = $('date-max');
const applyFiltersBtn = $('apply-filters-btn');
const clearFiltersBtn = $('clear-filters-btn');
const spotifyLinkInput = $('spotify-link');
const fetchSpotifyBtn = $('fetch-spotify-btn');
const spotifyStatus = $('spotify-status');
const albumNameInput = $('album-name');
const artistNameInput = $('artist-name');
const albumCoverInput = $('album-cover');
const releaseYearInput = $('release-year');
const listenDateInput = $('listen-date');
const albumRatingInput = $('album-rating');
const ratingDisplay = $('rating-display');
const albumNotesInput = $('album-notes');
const detailModal = $('detail-modal');
const closeDetailBtn = $('close-detail');
const editBtn = $('edit-btn');
const deleteBtn = $('delete-btn');
const detailCover = $('detail-cover');
const detailAlbum = $('detail-album');
const detailArtist = $('detail-artist');
const detailDate = $('detail-date');
const detailRating = $('detail-rating');
const detailNotesText = $('detail-notes-text');
const statsModal = $('stats-modal');
const closeStatsBtn = $('close-stats');
const statsTitle = $('stats-title');
const statsBody = $('stats-body');

let editingId = null;
let currentViewingId = null;
let activeTab = 'all';

// ==================== VIRTUALIZATION & PAGINATION ====================
const BATCH_SIZE = 20;
const SCROLL_THRESHOLD = 400;
let displayedCount = 0;
let filteredAlbumsCache = [];
let isLoading = false;
let allLoaded = false;
let cardPool = [];
let scrollPositions = {};

// ==================== FILTERS STATE ====================
let activeFilters = {
  ratingMin: null, ratingMax: null,
  releaseYearMin: null, releaseYearMax: null,
  dateMin: null, dateMax: null
};

// ==================== UTILITIES ====================
const formatDate = dateStr => {
  const d = new Date(dateStr);
  return `${d.getDate()} ${d.toLocaleDateString('en-US', { month: 'long' })} ${d.getFullYear()}`;
};

const formatDateShort = dateStr => {
  const d = new Date(dateStr);
  return `${d.getDate()} ${d.toLocaleDateString('en-US', { month: 'long' })}`;
};

const formatDateWithYear = formatDate;
const getYear = dateStr => new Date(dateStr).getFullYear();
const getYears = () => [...new Set(dataLayer.albums.map(a => getYear(a.date)))].sort((a, b) => b - a);
const formatRating = r => parseFloat(r) === 10.0 ? '10' : r;

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function highlightText(text, term) {
  if (!term) return escapeHtml(text);
  const escaped = escapeHtml(text);
  const regex = new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return escaped.replace(regex, '<span class="highlight">$1</span>');
}

function filterAlbums(list, searchTerm) {
  let result = list;
  if (searchTerm) {
    const term = searchTerm.toLowerCase();
    result = result.filter(a =>
      a.name.toLowerCase().includes(term) ||
      a.artist.toLowerCase().includes(term) ||
      a.date.includes(term)
    );
  }
  const f = activeFilters;
  if (f.ratingMin !== null) result = result.filter(a => parseFloat(a.rating) >= f.ratingMin);
  if (f.ratingMax !== null) result = result.filter(a => parseFloat(a.rating) <= f.ratingMax);
  if (f.releaseYearMin !== null) result = result.filter(a => a.releaseYear && parseInt(a.releaseYear) >= f.releaseYearMin);
  if (f.releaseYearMax !== null) result = result.filter(a => a.releaseYear && parseInt(a.releaseYear) <= f.releaseYearMax);
  if (f.dateMin !== null) result = result.filter(a => new Date(a.date) >= new Date(f.dateMin));
  if (f.dateMax !== null) result = result.filter(a => new Date(a.date) <= new Date(f.dateMax));
  return result;
}

function sortAlbums(list, mode) {
  const sorted = [...list];
  switch (mode) {
    case 'date-asc': sorted.sort((a, b) => new Date(a.date) - new Date(b.date)); break;
    case 'date-desc': sorted.sort((a, b) => new Date(b.date) - new Date(a.date)); break;
    case 'rating-desc': sorted.sort((a, b) => parseFloat(b.rating) - parseFloat(a.rating)); break;
    case 'rating-asc': sorted.sort((a, b) => parseFloat(a.rating) - parseFloat(b.rating)); break;
  }
  return sorted;
}

// ==================== FALLBACK IMAGE ====================
const fallbackSvg = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 200'%3E%3Crect fill='%2327272a' width='200' height='200'/%3E%3Ctext fill='%2371717a' x='100' y='105' text-anchor='middle' font-size='40'%3E🎵%3C/text%3E%3C/svg%3E`;

// ==================== LAZY LOADING IMAGES ====================
const imageObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      const img = entry.target;
      const src = img.dataset.src;
      if (src) {
        img.src = src;
        img.classList.add('loading');
        img.onload = () => img.classList.remove('loading');
        img.onerror = () => { img.src = fallbackSvg; img.classList.remove('loading'); };
        delete img.dataset.src;
      }
      imageObserver.unobserve(img);
    }
  });
}, { rootMargin: '200px' }) : null;

// ==================== SCROLL HANDLING ====================
let ticking = false;

function handleScroll() {
  if (!ticking && !allLoaded && !isLoading) {
    ticking = true;
    requestAnimationFrame(() => {
      checkLoadMore();
      ticking = false;
    });
  }
}

function checkLoadMore() {
  const scrollBottom = window.innerHeight + window.scrollY;
  const docHeight = document.documentElement.scrollHeight;
  if (docHeight - scrollBottom < SCROLL_THRESHOLD && !isLoading && !allLoaded) {
    loadMoreAlbums();
  }
}

window.addEventListener('scroll', handleScroll, { passive: true });

// ==================== NAV TABS ====================
function renderNavTabs() {
  const years = getYears();
  navTabs.innerHTML = `<button class="nav-tab ${activeTab === 'all' ? 'active' : ''}" data-tab="all">All Albums</button>` +
    years.map(y => `<button class="nav-tab ${activeTab === String(y) ? 'active' : ''}" data-tab="${y}">${y}</button>`).join('');
  navTabs.querySelectorAll('.nav-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      scrollPositions[activeTab] = window.scrollY;
      activeTab = tab.dataset.tab;
      sortSelect.value = activeTab === 'all' ? 'date-desc' : 'date-asc';
      searchInput.value = '';
      clearSearchBtn.classList.add('hidden');
      resetAndRender();
      const savedPos = scrollPositions[activeTab] || 0;
      requestAnimationFrame(() => window.scrollTo(0, savedPos));
    });
  });
  const activeTabEl = navTabs.querySelector('.nav-tab.active');
  if (activeTabEl) activeTabEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
}

navTabs.addEventListener('wheel', e => {
  if (e.deltaY !== 0) {
    e.preventDefault();
    navTabs.scrollLeft += e.deltaY;
  }
}, { passive: false });

// ==================== CARD POOLING ====================
function getCardFromPool() {
  return cardPool.pop() || document.createElement('div');
}

function returnCardToPool(card) {
  card.className = '';
  card.innerHTML = '';
  card.onclick = null;
  if (cardPool.length < 50) cardPool.push(card);
}

// ==================== CREATE ALBUM CARD ====================
function createAlbumCard(album, showYear, searchTerm, delay = 0) {
  const card = getCardFromPool();
  card.className = 'album-card';
  card.dataset.id = album.id;
  card.style.animationDelay = `${delay * 50}ms`;
  const dateDisplay = showYear ? formatDateWithYear(album.date) : formatDateShort(album.date);
  const nameHtml = highlightText(album.name, searchTerm);
  const artistHtml = highlightText(album.artist, searchTerm);
  card.innerHTML = `
    <img class="album-cover" data-src="${album.cover || fallbackSvg}" src="${fallbackSvg}" alt="${escapeHtml(album.name)}" loading="lazy" />
    <div class="album-info">
      <span class="album-date">${dateDisplay}</span>
      <div class="album-name">${nameHtml}</div>
      <div class="album-artist">${artistHtml}</div>
      <div class="album-meta">
        <span class="album-rating">${formatRating(album.rating)}</span>
      </div>
    </div>
  `;
  const img = card.querySelector('.album-cover');
  if (imageObserver) imageObserver.observe(img);
  else {
    img.src = album.cover || fallbackSvg;
    img.onerror = () => img.src = fallbackSvg;
  }
  card.onclick = () => openDetailModal(album.id);
  return card;
}

// ==================== RENDER ALBUMS ====================
function resetAndRender() {
  displayedCount = 0;
  allLoaded = false;
  isLoading = false;
  renderAlbums();
}

function renderAlbums() {
  const searchTerm = searchInput.value.trim();
  if (dataLayer.albums.length === 0) {
    albumContainer.innerHTML = `
      <div class="empty-state">
        <h2>No albums yet</h2>
        <p>Start logging your music journey by adding your first album.</p>
        <button id="empty-add-btn" class="btn-primary" style="padding: 14px 30px;">+ Add Your First Album</button>
      </div>
    `;
    $('empty-add-btn')?.addEventListener('click', openAddModal);
    return;
  }
  let baseAlbums = activeTab === 'all' ? dataLayer.albums : dataLayer.albums.filter(a => getYear(a.date) === parseInt(activeTab));
  let filtered = filterAlbums(baseAlbums, searchTerm);
  filtered = sortAlbums(filtered, sortSelect.value);
  filteredAlbumsCache = filtered;
  if (filtered.length === 0) {
    albumContainer.innerHTML = `
      <div class="no-results">
        <h3>No albums found</h3>
        <p>Try a different search term or adjust filters</p>
      </div>
    `;
    return;
  }
  const title = activeTab === 'all' ? 'All Albums' : activeTab;
  albumContainer.innerHTML = `
    <div class="view-header">
      <div class="view-header-left">
        <h2 class="view-title">${title}</h2>
      </div>
      <button class="stats-btn" data-year="${activeTab}">Statistics</button>
    </div>
    <div class="albums-grid" id="albums-grid"></div>
  `;
  displayedCount = 0;
  allLoaded = false;
  loadMoreAlbums();
  attachStatsListeners();
}

function loadMoreAlbums() {
  if (isLoading || allLoaded) return;
  isLoading = true;
  loadingIndicator.classList.remove('hidden');
  requestAnimationFrame(() => {
    const grid = $('albums-grid');
    if (!grid) { isLoading = false; loadingIndicator.classList.add('hidden'); return; }
    const searchTerm = searchInput.value.trim();
    const showYear = activeTab === 'all';
    const start = displayedCount;
    const end = Math.min(start + BATCH_SIZE, filteredAlbumsCache.length);
    const fragment = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      fragment.appendChild(createAlbumCard(filteredAlbumsCache[i], showYear, searchTerm, i - start));
    }
    grid.appendChild(fragment);
    displayedCount = end;
    allLoaded = displayedCount >= filteredAlbumsCache.length;
    isLoading = false;
    loadingIndicator.classList.add('hidden');
  });
}

function attachStatsListeners() {
  albumContainer.querySelectorAll('.stats-btn').forEach(btn => {
    btn.addEventListener('click', () => openStatsModal(btn.dataset.year));
  });
}

// ==================== SEARCH ====================
searchInput.addEventListener('input', () => {
  clearSearchBtn.classList.toggle('hidden', !searchInput.value);
  clearTimeout(searchInput._timeout);
  searchInput._timeout = setTimeout(resetAndRender, 150);
});

clearSearchBtn.addEventListener('click', () => {
  searchInput.value = '';
  clearSearchBtn.classList.add('hidden');
  resetAndRender();
});

// ==================== SORT ====================
sortSelect.addEventListener('change', () => {
  const scrollPos = window.scrollY;
  filteredAlbumsCache = sortAlbums(filteredAlbumsCache, sortSelect.value);
  displayedCount = 0;
  allLoaded = false;
  const grid = $('albums-grid');
  if (grid) {
    grid.innerHTML = '';
    loadMoreAlbums();
  }
  requestAnimationFrame(() => window.scrollTo(0, scrollPos));
});

// ==================== FILTERS ====================
filterToggleBtn.addEventListener('click', () => {
  filterPanel.classList.toggle('hidden');
  filterToggleBtn.classList.toggle('active');
});

applyFiltersBtn.addEventListener('click', () => {
  activeFilters = {
    ratingMin: ratingMinInput.value ? parseFloat(ratingMinInput.value) : null,
    ratingMax: ratingMaxInput.value ? parseFloat(ratingMaxInput.value) : null,
    releaseYearMin: releaseYearMinInput.value ? parseInt(releaseYearMinInput.value) : null,
    releaseYearMax: releaseYearMaxInput.value ? parseInt(releaseYearMaxInput.value) : null,
    dateMin: dateMinInput.value || null,
    dateMax: dateMaxInput.value || null
  };
  resetAndRender();
});

clearFiltersBtn.addEventListener('click', () => {
  ratingMinInput.value = ratingMaxInput.value = '';
  releaseYearMinInput.value = releaseYearMaxInput.value = '';
  dateMinInput.value = dateMaxInput.value = '';
  activeFilters = { ratingMin: null, ratingMax: null, releaseYearMin: null, releaseYearMax: null, dateMin: null, dateMax: null };
  resetAndRender();
});

// ==================== MODALS ====================
function showModal(m) {
  m.classList.remove('hidden');
  requestAnimationFrame(() => m.classList.add('visible'));
}

function hideModal(m) {
  m.classList.remove('visible');
  setTimeout(() => m.classList.add('hidden'), 300);
}

function openAddModal() {
  editingId = null;
  modalTitle.textContent = 'Add Album';
  spotifyLinkInput.value = '';
  spotifyStatus.textContent = '';
  spotifyStatus.className = 'spotify-status';
  albumNameInput.value = artistNameInput.value = albumCoverInput.value = releaseYearInput.value = albumNotesInput.value = '';
  listenDateInput.value = new Date().toISOString().split('T')[0];
  albumRatingInput.value = 50;
  ratingDisplay.textContent = '5.0';
  showModal(modal);
}

function openEditModal(album) {
  editingId = album.id;
  modalTitle.textContent = 'Edit Album';
  spotifyLinkInput.value = album.spotifyId ? `https://open.spotify.com/album/${album.spotifyId}` : '';
  spotifyStatus.textContent = '';
  spotifyStatus.className = 'spotify-status';
  albumNameInput.value = album.name;
  artistNameInput.value = album.artist;
  albumCoverInput.value = album.cover;
  releaseYearInput.value = album.releaseYear || '';
  listenDateInput.value = album.date;
  albumRatingInput.value = parseFloat(album.rating) * 10;
  ratingDisplay.textContent = album.rating;
  albumNotesInput.value = album.notes;
  hideModal(detailModal);
  setTimeout(() => showModal(modal), 300);
}

function closeModal() { hideModal(modal); editingId = null; }

function openDetailModal(id) {
  const album = dataLayer.getById(id);
  if (!album) return;
  currentViewingId = id;
  detailCover.src = album.cover || fallbackSvg;
  detailCover.onerror = () => detailCover.src = fallbackSvg;
  detailAlbum.textContent = album.name;
  detailArtist.textContent = album.artist;
  detailDate.textContent = formatDate(album.date);
  detailRating.textContent = formatRating(album.rating) + '/10';
  let notes = album.releaseYear ? `Released: ${album.releaseYear}\n\n` : '';
  notes += album.notes || '';
  detailNotesText.textContent = notes || 'No additional information.';
  showModal(detailModal);
}

function closeDetailModal() { hideModal(detailModal); currentViewingId = null; }

// ==================== SPOTIFY FETCH ====================
fetchSpotifyBtn.addEventListener('click', async () => {
  const url = spotifyLinkInput.value.trim();
  if (!url) {
    spotifyStatus.textContent = 'Please enter a Spotify URL';
    spotifyStatus.className = 'spotify-status error';
    return;
  }
  spotifyStatus.textContent = 'Fetching album info...';
  spotifyStatus.className = 'spotify-status loading';
  fetchSpotifyBtn.disabled = true;
  try {
    const data = await fetchSpotifyData(url);
    albumNameInput.value = data.albumName;
    artistNameInput.value = data.artistName;
    albumCoverInput.value = data.cover;
    spotifyStatus.textContent = 'Album info loaded!';
    spotifyStatus.className = 'spotify-status success';
  } catch (e) {
    spotifyStatus.textContent = e.message || 'Failed to fetch album data';
    spotifyStatus.className = 'spotify-status error';
  }
  fetchSpotifyBtn.disabled = false;
});

// ==================== STATS ====================
function getMostCommonReleaseYear(list) {
  const counts = {};
  list.forEach(a => { if (a.releaseYear) counts[a.releaseYear] = (counts[a.releaseYear] || 0) + 1; });
  let max = { year: null, count: 0 };
  for (const [y, c] of Object.entries(counts)) if (c > max.count) max = { year: y, count: c };
  return max;
}

function openStatsModal(yearStr) {
  const isAll = yearStr === 'all';
  const list = isAll ? dataLayer.albums : dataLayer.albums.filter(a => getYear(a.date) === parseInt(yearStr));
  statsTitle.textContent = isAll ? 'All Albums Statistics' : `${yearStr} Statistics`;
  if (list.length === 0) {
    statsBody.innerHTML = `<p>No albums logged${isAll ? ' yet' : ` for ${yearStr}`}.</p>`;
  } else {
    const avg = (list.reduce((s, a) => s + parseFloat(a.rating), 0) / list.length).toFixed(1);
    const common = getMostCommonReleaseYear(list);
    const commonDisplay = common.year ? `${common.year} (${common.count})` : 'N/A';
    let extraStats = '';
    if (isAll && list.length > 0) {
      const yearData = {};
      list.forEach(a => {
        const y = getYear(a.date);
        if (!yearData[y]) yearData[y] = { total: 0, count: 0 };
        yearData[y].total += parseFloat(a.rating);
        yearData[y].count++;
      });
      const yearAvgs = Object.entries(yearData).map(([y, d]) => ({ year: y, avg: d.total / d.count })).sort((a, b) => b.avg - a.avg);
      if (yearAvgs.length > 0) {
        extraStats = `
          <div class="stat-card"><div class="stat-label">Best Year</div><div class="stat-value">${yearAvgs[0].year} (${yearAvgs[0].avg.toFixed(1)})</div></div>
          <div class="stat-card"><div class="stat-label">Worst Year</div><div class="stat-value">${yearAvgs[yearAvgs.length - 1].year} (${yearAvgs[yearAvgs.length - 1].avg.toFixed(1)})</div></div>
        `;
      }
    }
    statsBody.innerHTML = `
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-label">Average Rating</div><div class="stat-value">${avg}</div></div>
        <div class="stat-card"><div class="stat-label">Total Albums Logged</div><div class="stat-value">${list.length}</div></div>
        <div class="stat-card"><div class="stat-label">Most Common Release Year</div><div class="stat-value">${commonDisplay}</div></div>
        ${extraStats}
      </div>
    `;
  }
  showModal(statsModal);
}

function closeStatsModal() { hideModal(statsModal); }

// ==================== SAVE / DELETE ====================
async function saveAlbum() {
  const name = albumNameInput.value.trim();
  const artist = artistNameInput.value.trim();
  const cover = albumCoverInput.value.trim();
  const releaseYear = releaseYearInput.value.trim();
  const date = listenDateInput.value;
  const rating = (albumRatingInput.value / 10).toFixed(1);
  const notes = albumNotesInput.value.trim();
  const spotifyUrl = spotifyLinkInput.value.trim();
  let spotifyId = '';
  const spotifyMatch = spotifyUrl.match(/album[\/:]([a-zA-Z0-9]+)/);
  if (spotifyMatch) spotifyId = spotifyMatch[1];
  if (!name || !artist || !date) {
    alert('Please fill in album name, artist name, and date.');
    return;
  }
  if (editingId) {
    await dataLayer.update(editingId, { name, artist, cover, releaseYear, date, rating, notes, spotifyId });
  } else {
    await dataLayer.add({ name, artist, cover, releaseYear, date, rating, notes, spotifyId });
  }
  renderNavTabs();
  resetAndRender();
  closeModal();
}

async function deleteAlbum() {
  if (!currentViewingId) return;
  if (confirm('Delete this album?')) {
    await dataLayer.delete(currentViewingId);
    renderNavTabs();
    resetAndRender();
    closeDetailModal();
  }
}

// ==================== EVENT LISTENERS ====================
albumRatingInput.addEventListener('input', () => {
  ratingDisplay.textContent = (albumRatingInput.value / 10).toFixed(1);
});

addBtn.addEventListener('click', openAddModal);
cancelBtn.addEventListener('click', closeModal);
saveBtn.addEventListener('click', saveAlbum);
modal.querySelector('.modal-overlay').addEventListener('click', closeModal);
closeDetailBtn.addEventListener('click', closeDetailModal);
detailModal.querySelector('.modal-overlay').addEventListener('click', closeDetailModal);
editBtn.addEventListener('click', () => { const a = dataLayer.getById(currentViewingId); if (a) openEditModal(a); });
deleteBtn.addEventListener('click', deleteAlbum);
closeStatsBtn.addEventListener('click', closeStatsModal);
statsModal.querySelector('.modal-overlay').addEventListener('click', closeStatsModal);

// ==================== INITIALIZE ====================
async function init() {
  await dataLayer.init();
  sortSelect.value = 'date-desc';
  renderNavTabs();
  renderAlbums();
}

init();
