const assert = require('node:assert/strict');
const { test } = require('node:test');

// Keep the sync loop real, with scripted API pages and in-memory writes.
const plaid = {};
const db = {};
require.cache[require.resolve('./plaid')] = { exports: plaid, loaded: true };
require.cache[require.resolve('./db/queries')] = { exports: db, loaded: true };

const page = (id, more) => ({
  added: [{ transaction_id: id }],
  modified: [],
  removed: [{ transaction_id: `removed-${id}` }],
  has_more: more,
  next_cursor: id,
});

const mutation = Object.assign(new Error('pagination changed'), {
  body: { error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' },
});

function setup(pages) {
  const cursors = [];
  const writes = [];
  db.retrieveItemByPlaidItemId = async () => ({
    plaid_access_token: 'token',
    transactions_cursor: 'saved',
  });
  plaid.transactionsSync = async ({ cursor }) => {
    cursors.push(cursor);
    const result = pages.shift();
    if (result instanceof Error) throw result;
    return result;
  };
  plaid.accountsGet = async () => ({ accounts: [] });
  db.createAccounts = async () => writes.push('accounts');
  db.createOrUpdateTransactions = async rows => writes.push(rows);
  db.deleteTransactions = async ids => writes.push(ids);
  db.updateItemTransactionsCursor = async (id, cursor) => writes.push(cursor);
  delete require.cache[require.resolve('./update_transactions')];
  // Load after installing this test's stubs for the destructured queries.
  // eslint-disable-next-line global-require
  const updateTransactions = require('./update_transactions');
  return { cursors, writes, updateTransactions };
}

test('a mutation discards all earlier pages and restarts from the saved cursor', async () => {
  const { cursors, writes, updateTransactions } = setup([
    page('stale', true),
    mutation,
    page('new', true),
    page('end', false),
  ]);
  await updateTransactions('item');
  assert.deepEqual(cursors, ['saved', 'stale', 'saved', 'new']);
  assert.deepEqual(writes, [
    'accounts',
    [{ transaction_id: 'new' }, { transaction_id: 'end' }],
    ['removed-new', 'removed-end'],
    'end',
  ]);
});

test('a second mutation propagates without writing or advancing the cursor', async () => {
  const { cursors, writes, updateTransactions } = setup([
    page('first', true),
    mutation,
    page('second', true),
    mutation,
  ]);
  await assert.rejects(updateTransactions('item'), mutation);
  assert.deepEqual(cursors, ['saved', 'first', 'saved', 'second']);
  assert.deepEqual(writes, []);
});

test('other errors propagate immediately', async () => {
  const error = new Error('offline');
  const { cursors, writes, updateTransactions } = setup([
    page('first', true),
    error,
  ]);
  await assert.rejects(updateTransactions('item'), error);
  assert.deepEqual(cursors, ['saved', 'first']);
  assert.deepEqual(writes, []);
});
