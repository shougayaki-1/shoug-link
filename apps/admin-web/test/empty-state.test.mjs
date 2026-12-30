import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyListState, clearEmptyFilters } from '../src/features/links/list/empty-state.ts';

test('empty list first page distinguishes creation, filters, and scope without false errors', () => {
  const empty = emptyListState({}, false, false, true);
  assert.equal(empty.title, 'まだリンクがありません。');
  assert.equal(empty.focusCreate, true);
  assert.equal(emptyListState({}, false, false, false).focusCreate, false);
  for (const [filter, text] of [[{ favorite: 'true' }, 'お気に入り'], [{ status: 'deleted' }, 'ごみ箱'], [{ status: 'paused' }, '停止中'], [{ status: 'active' }, '公開設定'], [{ tagIds: 'sample' }, 'フォルダやタグ']]) {
    const state = emptyListState(filter, false, false, true);
    assert.equal(state.title, '条件に合うリンクがありません。');
    assert.ok(state.note.includes(text));
    assert.equal(state.clearAll, true);
    assert.equal(state.focusCreate, false);
  }
});

test('a missing continuation is a page-level result with a first-page path', () => {
  const result = emptyListState({}, true, false, true);
  assert.match(result.note, /このページ/);
  assert.equal(result.first, true);
  assert.equal(result.focusCreate, false);
  const pending = emptyListState({}, false, true, true);
  assert.equal(pending.clearAll, false);
  assert.equal(pending.focusCreate, false);
});

test('removing a search term preserves scope and sort while clearing all constraints retains only sort', () => {
  const filters = Object.freeze({ q: 'sample', favorite: 'true', folderId: 'folder', status: 'paused', sort: 'oldest' });
  assert.equal(emptyListState(filters, false, false, true).clearSearch, true);
  assert.equal(emptyListState({ q: 'sample' }, false, false, true).clearSearch, false);
  assert.deepEqual(clearEmptyFilters(filters, true), { favorite: 'true', folderId: 'folder', status: 'paused', sort: 'oldest' });
  assert.deepEqual(clearEmptyFilters(filters), { sort: 'oldest' });
  assert.deepEqual(clearEmptyFilters({ status: 'deleted' }), {});
  assert.equal(filters.q, 'sample');
});
