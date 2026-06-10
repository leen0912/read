#!/usr/bin/env node

import fs from 'node:fs';

const DEFAULT_BASE_URL = 'https://i.weread.qq.com/api/agent/gateway';
const DEFAULT_SKILL_VERSION = '1.0.3';
const DEFAULT_KB_DIR = process.env.WEREAD_EXPORT_DIR?.trim() || 'D:/个人知识库/10-书籍/微信读书导入';
const BOOK_DIR = `${DEFAULT_KB_DIR}/书籍`;
const INDEX_PATH = `${DEFAULT_KB_DIR}/书籍索引.json`;
const PROGRESS_INDEX_PATH = `${DEFAULT_KB_DIR}/阅读进度索引.json`;

function env(name, fallback = '') {
  return process.env[name] && process.env[name].trim() ? process.env[name].trim() : fallback;
}

function ensureKey() {
  const key = env('WEREAD_API_KEY');
  if (!key) {
    throw new Error('Missing WEREAD_API_KEY. Set it in your shell before running this tool.');
  }
  return key;
}

async function apiCall(apiName, payload = {}) {
  const res = await fetch(env('WEREAD_BASE_URL', DEFAULT_BASE_URL), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ensureKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      api_name: apiName,
      skill_version: env('WEREAD_SKILL_VERSION', DEFAULT_SKILL_VERSION),
      ...payload,
    }),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from WeRead gateway`);
  }

  const data = await res.json();
  if (data?.upgrade_info?.message) {
    throw new Error(`WeRead skill upgrade required: ${data.upgrade_info.message}`);
  }
  if (typeof data?.errcode === 'number' && data.errcode !== 0) {
    throw new Error(`WeRead API error ${data.errcode}: ${data.errmsg || data.message || 'unknown error'}`);
  }
  return data;
}

function minutesFromSeconds(seconds = 0) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours === 0 && minutes === 0) return '0分钟';
  if (hours === 0) return `${minutes}分钟`;
  if (minutes === 0) return `${hours}小时`;
  return `${hours}小时${minutes}分钟`;
}

function toDate(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts) * 1000);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function ensureDirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function sanitizeName(name) {
  return String(name || 'untitled')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRange(range) {
  if (!range || !String(range).includes('-')) return null;
  const [start, end] = String(range).split('-');
  if (!start || !end) return null;
  return { start, end };
}

function bestBookmarkLink(bookId, chapterUid, range) {
  const parsed = parseRange(range);
  if (!bookId || !chapterUid || !parsed) return `weread://reading?bId=${bookId}`;
  const params = new URLSearchParams({
    bookId: String(bookId),
    chapterUid: String(chapterUid),
    rangeStart: parsed.start,
    rangeEnd: parsed.end,
  });
  return `weread://bestbookmark?${params.toString()}`;
}

async function searchBook(keyword) {
  const data = await apiCall('/store/search', { keyword, scope: 10 });
  const group = data?.results?.[0];
  const book = group?.books?.[0]?.bookInfo;
  if (!book?.bookId) {
    throw new Error(`No book found for keyword: ${keyword}`);
  }
  return book;
}

async function getBookData(bookId) {
  const [info, progress, chapters, bookmarks, reviews] = await Promise.all([
    apiCall('/book/info', { bookId }),
    apiCall('/book/getprogress', { bookId }),
    apiCall('/book/chapterinfo', { bookId }),
    apiCall('/book/bookmarklist', { bookId }),
    collectReviews(bookId),
  ]);

  return { info, progress, chapters, bookmarks, reviews };
}

async function collectNotebooks() {
  const books = [];
  let lastSort = undefined;
  while (true) {
    const payload = { count: 100 };
    if (typeof lastSort !== 'undefined') payload.lastSort = lastSort;
    const data = await apiCall('/user/notebooks', payload);
    const page = Array.isArray(data?.books) ? data.books : [];
    books.push(...page);
    if (!data?.hasMore || page.length === 0) break;
    lastSort = page[page.length - 1]?.sort;
    if (!lastSort) break;
  }
  return books;
}

function normalizeShelf(data) {
  const books = Array.isArray(data?.books) ? data.books : [];
  const albums = Array.isArray(data?.albums) ? data.albums : [];
  const mpCount = data?.mp ? 1 : 0;
  return {
    books,
    albums,
    mpCount,
    total: books.length + albums.length + mpCount,
  };
}

function loadJson(filePath) {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return {};
  }
}

function loadIndex() {
  return loadJson(INDEX_PATH);
}

function loadProgressIndex() {
  return loadJson(PROGRESS_INDEX_PATH);
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function progressSnapshot(data) {
  const p = data?.book || {};
  return {
    progress: Number(p.progress ?? 0),
    isStartReading: Number(p.isStartReading ?? 0),
    updateTime: p.updateTime || 0,
    recordReadingTime: p.recordReadingTime || 0,
    finishTime: p.finishTime || 0,
    chapterUid: p.chapterUid || null,
    syncedAt: new Date().toISOString(),
  };
}

async function collectProgressIndex(books, progressIndex = {}) {
  let changed = 0;
  for (const book of books) {
    const bookId = String(book.bookId || '');
    if (!bookId || progressIndex[bookId]) continue;
    try {
      const data = await apiCall('/book/getprogress', { bookId });
      progressIndex[bookId] = progressSnapshot(data);
    } catch (err) {
      progressIndex[bookId] = {
        error: String(err?.message || err),
        syncedAt: new Date().toISOString(),
      };
    }
    changed += 1;
    if (changed % 25 === 0) {
      writeJson(PROGRESS_INDEX_PATH, progressIndex);
    }
  }
  if (changed > 0) {
    writeJson(PROGRESS_INDEX_PATH, progressIndex);
  }
  return progressIndex;
}

function classifyReadingStatus(book, progressInfo = {}) {
  const progress = Number(progressInfo.progress ?? NaN);
  const isStarted = Number(progressInfo.isStartReading ?? NaN);
  if (book.finishReading || progress === 100 || progressInfo.finishTime) {
    return { key: 'finished', label: '已读完' };
  }
  if (progress > 0 || isStarted === 1) {
    return { key: 'reading', label: '在读' };
  }
  if (progress === 0 || isStarted === 0) {
    return { key: 'notStarted', label: '未开始' };
  }
  return { key: 'unknown', label: '未知' };
}

async function collectReviews(bookId) {
  const all = [];
  let synckey = 0;
  while (true) {
    const data = await apiCall('/review/list/mine', { bookid: bookId, synckey, count: 20 });
    const page = Array.isArray(data?.reviews) ? data.reviews : [];
    all.push(...page);
    if (!data?.hasMore) break;
    synckey = data?.synckey || synckey;
    if (!synckey) break;
  }
  return all;
}

function chapterMap(chapters = []) {
  const map = new Map();
  for (const chapter of chapters || []) {
    map.set(String(chapter.chapterUid), chapter);
  }
  return map;
}

function reviewRange(reviewItem) {
  return reviewItem?.review?.range || reviewItem?.review?.chapterRange || '';
}

function reviewGroupKey(reviewItem) {
  const review = reviewItem?.review || {};
  return `${review.chapterUid || ''}::${review.range || ''}::${review.reviewId || ''}`;
}

function renderBookMarkdown({ info, progress, chapters, bookmarks, reviews }) {
  const book = info || {};
  const prog = progress?.book || {};
  const chapterIndex = chapterMap(chapters?.chapters || []);
  const bookmarksByRange = new Map();
  for (const item of bookmarks?.updated || []) {
    const key = `${item.chapterUid || ''}::${item.range || ''}`;
    if (!bookmarksByRange.has(key)) bookmarksByRange.set(key, []);
    bookmarksByRange.get(key).push(item);
  }

  const reviewsByRange = new Map();
  const standaloneReviews = [];
  for (const item of reviews || []) {
    const range = reviewRange(item);
    if (range) {
      const key = `${item?.review?.chapterUid || ''}::${range}`;
      if (!reviewsByRange.has(key)) reviewsByRange.set(key, []);
      reviewsByRange.get(key).push(item);
    } else {
      standaloneReviews.push(item);
    }
  }

  const lines = [];
  lines.push(`# 《${book.title || '未命名'}》`);
  lines.push('');
  lines.push('## 基本信息');
  lines.push('');
  lines.push(`- 作者：${book.author || ''}`);
  if (book.translator) lines.push(`- 译者：${book.translator}`);
  if (book.publisher) lines.push(`- 出版社：${book.publisher}`);
  if (book.category) lines.push(`- 分类：${book.category}`);
  if (book.publishTime) lines.push(`- 出版时间：${book.publishTime}`);
  if (book.isbn) lines.push(`- ISBN：${book.isbn}`);
  if (book.wordCount) lines.push(`- 字数：${book.wordCount}`);
  if (typeof book.newRating !== 'undefined') lines.push(`- 评分：${book.newRating}${book.newRatingCount ? `（${book.newRatingCount}人）` : ''}`);
  if (book.intro) {
    lines.push('');
    lines.push('## 简介');
    lines.push('');
    lines.push(book.intro);
  }
  lines.push('');
  lines.push('## 阅读进度');
  lines.push('');
  lines.push(`- 进度：${Number(prog.progress ?? 0)}%`);
  if (prog.updateTime) lines.push(`- 最近阅读：${toDate(prog.updateTime)}`);
  if (prog.recordReadingTime) lines.push(`- 累计阅读时长：${minutesFromSeconds(prog.recordReadingTime)}`);
  if (prog.finishTime) lines.push(`- 读完时间：${toDate(prog.finishTime)}`);
  if (prog.chapterUid && chapterIndex.get(String(prog.chapterUid))) {
    const ch = chapterIndex.get(String(prog.chapterUid));
    lines.push(`- 当前章节：${ch.title || ch.chapterIdx || prog.chapterUid}`);
  }
  lines.push(`- 打开阅读：weread://reading?bId=${book.bookId}`);

  lines.push('');
  lines.push('## 划线与想法');
  lines.push('');

  const bookmarkItems = Array.isArray(bookmarks?.updated) ? bookmarks.updated : [];
  if (bookmarkItems.length === 0) {
    lines.push('- 暂无可导出的划线。');
  } else {
    for (const item of bookmarkItems) {
      const chapter = chapterIndex.get(String(item.chapterUid));
      const key = `${item.chapterUid || ''}::${item.range || ''}`;
      const relatedReviews = reviewsByRange.get(key) || [];
      lines.push(`### ${chapter?.title || `章节 ${item.chapterUid || ''}`}`);
      lines.push('');
      if (item.markText) lines.push(`> ${item.markText}`);
      if (item.range) lines.push(`- 位置：${item.range}`);
      if (item.createTime) lines.push(`- 时间：${toDate(item.createTime)}`);
      lines.push(`- 跳转：${bestBookmarkLink(book.bookId, item.chapterUid, item.range)}`);
      if (relatedReviews.length) {
        lines.push('');
        lines.push('想法：');
        for (const reviewItem of relatedReviews) {
          const review = reviewItem.review || {};
          lines.push(`- ${review.content || ''}`);
        }
      }
      lines.push('');
    }
  }

  if (standaloneReviews.length) {
    lines.push('## 独立点评');
    lines.push('');
    for (const item of standaloneReviews) {
      const review = item.review || {};
      const title = review.chapterName ? `章节点评：${review.chapterName}` : '整本书评';
      lines.push(`- ${title}`);
      if (review.content) lines.push(`  - ${review.content}`);
      if (review.createTime) lines.push(`  - 时间：${toDate(review.createTime)}`);
    }
  }

  lines.push('');
  lines.push('## 原始统计');
  lines.push('');
  lines.push(`- 划线数：${bookmarkItems.length}`);
  lines.push(`- 想法数：${reviews.length}`);
  lines.push(`- 章节数：${chapters?.chapters?.length || 0}`);

  return lines.join('\n');
}

function renderShelfMarkdown(shelfData, notebooks = [], progressIndex = {}) {
  const shelf = normalizeShelf(shelfData);
  const noteMap = new Map();
  for (const item of notebooks) {
    noteMap.set(String(item.bookId), item);
  }
  const groups = {
    reading: [],
    notStarted: [],
    finished: [],
    unknown: [],
  };

  for (const book of shelf.books) {
    const progress = progressIndex[String(book.bookId)] || {};
    const status = classifyReadingStatus(book, progress);
    groups[status.key].push({ book, progress, status });
  }

  const lines = [];
  lines.push('# 微信读书书架总览');
  lines.push('');
  lines.push(`- 可见条目数：${shelf.total}`);
  lines.push(`- 电子书数：${shelf.books.length}`);
  lines.push(`- 专辑/有声书数：${shelf.albums.length}`);
  lines.push(`- 文章收藏：${shelf.mpCount}`);
  lines.push(`- 有笔记书目：${notebooks.length}`);
  lines.push(`- 已读完：${groups.finished.length}`);
  lines.push(`- 在读：${groups.reading.length}`);
  lines.push(`- 未开始：${groups.notStarted.length}`);
  lines.push(`- 状态未知：${groups.unknown.length}`);
  lines.push('');

  const renderBookList = (title, items) => {
    lines.push(`## ${title}`);
    lines.push('');
    if (!items.length) {
      lines.push('- 无');
      lines.push('');
      return;
    }
    items.forEach(({ book, progress, status }, idx) => {
      const note = noteMap.get(String(book.bookId));
      lines.push(`${idx + 1}. ${book.title || ''} — ${book.author || ''}`);
      lines.push(`   - bookId：${book.bookId}`);
      lines.push(`   - 状态：${status.label}`);
      if (Number.isFinite(Number(progress.progress))) lines.push(`   - 进度：${Number(progress.progress)}%`);
      if (book.category) lines.push(`   - 分类：${book.category}`);
      if (progress.updateTime) lines.push(`   - 最近阅读：${toDate(progress.updateTime)}`);
      else if (book.readUpdateTime) lines.push(`   - 最近阅读：${toDate(book.readUpdateTime)}`);
      if (progress.recordReadingTime) lines.push(`   - 累计阅读：${minutesFromSeconds(progress.recordReadingTime)}`);
      if (progress.finishTime) lines.push(`   - 读完时间：${toDate(progress.finishTime)}`);
      if (book.isTop) lines.push('   - 置顶：是');
      if (book.secret) lines.push('   - 私密：是');
      if (note) {
        lines.push(`   - 笔记：总${Number(note.reviewCount || 0) + Number(note.noteCount || 0) + Number(note.bookmarkCount || 0)} / 想法${note.reviewCount || 0} / 划线${note.noteCount || 0} / 书签${note.bookmarkCount || 0}`);
      }
      lines.push(`   - 打开：weread://reading?bId=${book.bookId}`);
    });
    lines.push('');
  };

  renderBookList('在读', groups.reading);
  renderBookList('未开始', groups.notStarted);
  renderBookList('已读完', groups.finished);
  renderBookList('状态未知', groups.unknown);

  if (shelf.albums.length) {
    lines.push('');
    lines.push('## 专辑 / 有声书');
    lines.push('');
    shelf.albums.forEach((album, idx) => {
      const info = album.albumInfo || {};
      lines.push(`${idx + 1}. ${info.name || ''} — ${info.authorName || ''}`);
      lines.push(`   - albumId：${info.albumId}`);
      if (info.trackCount) lines.push(`   - 集数：${info.trackCount}`);
      if (info.finishStatus) lines.push(`   - 完结：${info.finishStatus}`);
      if (info.updateTime) lines.push(`   - 更新时间：${toDate(info.updateTime)}`);
    });
  }

  return lines.join('\n');
}

function renderNotebookIndex(notebooks) {
  const lines = [];
  lines.push('# 微信读书有笔记书目');
  lines.push('');
  lines.push(`- 书目总数：${notebooks.length}`);
  lines.push('');
  notebooks.forEach((item, idx) => {
    const total = Number(item.reviewCount || 0) + Number(item.noteCount || 0) + Number(item.bookmarkCount || 0);
    lines.push(`${idx + 1}. ${item.book?.title || ''} — ${item.book?.author || ''}`);
    lines.push(`   - bookId：${item.bookId}`);
    lines.push(`   - 总笔记：${total}`);
    lines.push(`   - 想法：${item.reviewCount || 0} / 划线：${item.noteCount || 0} / 书签：${item.bookmarkCount || 0}`);
    if (item.readingProgress) lines.push(`   - 进度：${item.readingProgress}`);
    if (item.markedStatus) lines.push(`   - 状态：${item.markedStatus === 1 ? '读完' : '在读'}`);
  });
  return lines.join('\n');
}

async function writeTextFile(filePath, content) {
  ensureDirSync(filePath.split('/').slice(0, -1).join('/'));
  fs.writeFileSync(filePath, content, 'utf8');
}

async function syncOneBook(bookId, titleHint = '', index = {}) {
  ensureDirSync(BOOK_DIR);
  const indexed = index[String(bookId)];
  if (indexed?.outPath && fs.existsSync(indexed.outPath)) {
    return { outPath: indexed.outPath, bookId, title: indexed.title || titleHint || bookId, skipped: true };
  }

  const fileName = `${sanitizeName(titleHint || bookId)}.md`;
  const outPath = `${BOOK_DIR}/${fileName}`;
  if (fs.existsSync(outPath)) {
    return { outPath, bookId, title: titleHint || bookId, skipped: true };
  }

  const payload = await getBookData(bookId);
  const content = renderBookMarkdown(payload);
  const finalName = `${sanitizeName(payload.info?.title || titleHint || bookId)}.md`;
  const finalOutPath = `${BOOK_DIR}/${finalName}`;
  if (fs.existsSync(finalOutPath)) {
    return { outPath: finalOutPath, bookId, title: payload.info?.title || titleHint || bookId, skipped: true };
  }

  const writePath = finalOutPath;
  fs.writeFileSync(writePath, content, 'utf8');
  return { outPath: writePath, bookId, title: payload.info?.title || titleHint || bookId };
}

async function syncAll() {
  ensureDirSync(DEFAULT_KB_DIR);
  ensureDirSync(BOOK_DIR);
  const index = loadIndex();
  const progressIndex = loadProgressIndex();
  const [shelfData, notebooks] = await Promise.all([
    apiCall('/shelf/sync'),
    collectNotebooks(),
  ]);

  const shelf = normalizeShelf(shelfData);
  const notebookIndex = new Map(notebooks.map((item) => [String(item.bookId), item]));
  const targets = [...shelf.books];
  for (const item of notebooks) {
    if (!targets.some((book) => String(book.bookId) === String(item.bookId))) {
      targets.push({ bookId: item.bookId, title: item.book?.title, author: item.book?.author });
    }
  }

  await collectProgressIndex(targets, progressIndex);

  const exported = [];
  for (const book of targets) {
    try {
      const result = await syncOneBook(book.bookId, book.title || '', index);
      exported.push(result);
      index[String(book.bookId)] = {
        bookId: String(book.bookId),
        title: result.title,
        outPath: result.outPath,
      };
    } catch (err) {
      exported.push({ bookId: book.bookId, title: book.title || '', error: String(err?.message || err) });
    }
  }

  const statusCounts = { finished: 0, reading: 0, notStarted: 0, unknown: 0 };
  for (const book of shelf.books) {
    const status = classifyReadingStatus(book, progressIndex[String(book.bookId)] || {});
    statusCounts[status.key] += 1;
  }

  const shelfMarkdown = renderShelfMarkdown(shelfData, notebooks, progressIndex);
  const notebookMarkdown = renderNotebookIndex(notebooks);
  fs.writeFileSync(`${DEFAULT_KB_DIR}/书架总览.md`, shelfMarkdown, 'utf8');
  fs.writeFileSync(`${DEFAULT_KB_DIR}/有笔记书目.md`, notebookMarkdown, 'utf8');
  fs.writeFileSync(INDEX_PATH, JSON.stringify(index, null, 2), 'utf8');
  fs.writeFileSync(PROGRESS_INDEX_PATH, JSON.stringify(progressIndex, null, 2), 'utf8');
  fs.writeFileSync(`${DEFAULT_KB_DIR}/同步摘要.json`, JSON.stringify({
    syncedAt: new Date().toISOString(),
    shelfTotal: shelf.total,
    bookCount: shelf.books.length,
    albumCount: shelf.albums.length,
    notebookCount: notebooks.length,
    statusCounts,
    exported,
  }, null, 2), 'utf8');

  return { shelf, notebooks, exported, statusCounts };
}

async function exportBook(keywordOrId) {
  const maybeId = String(keywordOrId || '').trim();
  const book = /^[0-9]+$/.test(maybeId) ? { bookId: maybeId } : await searchBook(maybeId);
  const payload = await getBookData(book.bookId);
  const content = renderBookMarkdown(payload);
  ensureDirSync(DEFAULT_KB_DIR);
  const fileName = `${sanitizeName(payload.info?.title || book.title || maybeId)}.md`;
  const outPath = `${DEFAULT_KB_DIR}/${fileName}`;
  fs.writeFileSync(outPath, content, 'utf8');
  return { outPath, bookId: book.bookId, title: payload.info?.title || book.title || maybeId };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd) {
    console.log([
      'Usage:',
      '  node tools/weread-export.mjs search <keyword>',
      '  node tools/weread-export.mjs export <bookId-or-title>',
      '  node tools/weread-export.mjs shelf',
      '  node tools/weread-export.mjs stats [weekly|monthly|annually|overall]',
      '  node tools/weread-export.mjs sync',
    ].join('\n'));
    process.exit(0);
  }

  if (cmd === 'search') {
    const keyword = rest.join(' ').trim();
    if (!keyword) throw new Error('Missing keyword');
    const book = await searchBook(keyword);
    console.log(JSON.stringify(book, null, 2));
    return;
  }

  if (cmd === 'export') {
    const target = rest.join(' ').trim();
    if (!target) throw new Error('Missing book id or title');
    const result = await exportBook(target);
    console.log(`${result.title}\n${result.outPath}`);
    return;
  }

  if (cmd === 'shelf') {
    const data = await apiCall('/shelf/sync');
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'stats') {
    const mode = rest[0] || 'monthly';
    const data = await apiCall('/readdata/detail', { mode });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'sync') {
    const result = await syncAll();
    console.log(JSON.stringify({
      shelfTotal: result.shelf.total,
      notebookCount: result.notebooks.length,
      statusCounts: result.statusCounts,
      exportedCount: result.exported.length,
    }, null, 2));
    return;
  }

  if (cmd === 'export-one') {
    const target = rest.join(' ').trim();
    if (!target) throw new Error('Missing book id or title');
    const result = await syncOneBook(target, target);
    console.log(`${result.title}\n${result.outPath}`);
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
