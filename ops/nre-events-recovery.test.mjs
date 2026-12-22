import test from 'node:test';
import assert from 'node:assert/strict';
import { findOwnScheduledEvent, findOwnMessage } from './nre-events.mjs';

const bot = '123456789012345678';
const tag = '[NRE-EVENT:kiomet-test]';
const event = { id: '223456789012345678', creator_id: bot, status: 1, description: 'Game\n\n' + tag };
test('recovers exact owned event', () => assert.equal(findOwnScheduledEvent([event], tag, bot), event));
test('rejects missing closing bracket', () => assert.throws(() => findOwnScheduledEvent([{ ...event, description: event.description.slice(0,-1) }], tag, bot), /ownership/));
test('ignores longer unrelated identifier', () => assert.equal(findOwnScheduledEvent([{ ...event, description: 'Game\n\n[NRE-EVENT:kiomet-test-extra]' }], tag, bot), undefined));
test('rejects foreign ownership', () => assert.throws(() => findOwnScheduledEvent([{ ...event, creator_id: '323456789012345678' }], tag, bot), /ownership/));
test('rejects duplicate candidates', () => assert.throws(() => findOwnScheduledEvent([event,event], tag, bot), /Ambiguous/));
test('rejects repeated tags', () => assert.throws(() => findOwnScheduledEvent([{ ...event, description: tag + '\n\n' + tag }], tag, bot), /ownership/));
test('ignores inactive event', () => assert.equal(findOwnScheduledEvent([{ ...event, status: 3 }], tag, bot), undefined));
test('rejects invalid event ID', () => assert.throws(() => findOwnScheduledEvent([{ ...event, id: 'bad' }], tag, bot), /invalid/));

const messageTag = '[NRE-EVENT:kiomet-test:announce]';
const ownedMessage = { id: '423456789012345678', author: { id: bot, bot: true }, content: 'Game\n-# ' + messageTag };
test('recovers exact owned announcement', () => assert.equal(findOwnMessage([ownedMessage], messageTag, bot), ownedMessage));
test('ignores foreign announcement', () => assert.equal(findOwnMessage([{ ...ownedMessage, author: { id: '323456789012345678', bot: true } }], messageTag, bot), undefined));
test('ignores non-bot author', () => assert.equal(findOwnMessage([{ ...ownedMessage, author: { id: bot, bot: false } }], messageTag, bot), undefined));
test('ignores partial announcement marker', () => assert.equal(findOwnMessage([{ ...ownedMessage, content: ownedMessage.content + '-extra' }], messageTag, bot), undefined));
test('rejects duplicate owned announcements', () => assert.throws(() => findOwnMessage([ownedMessage, ownedMessage], messageTag, bot), /Ambiguous/));
test('rejects invalid authenticated bot ID', () => assert.throws(() => findOwnMessage([], messageTag, 'bad'), /invalid/));

test('production announcement marker is recoverable', async () => {
  const { messageText } = await import('./nre-events.mjs');
  const content = messageText({ id: 'kiomet-test', name: 'Kiomet', description: 'Game', location: 'Kiomet', startAt: '2026-12-18T18:00:00Z' }, 'announce', '523456789012345678', '623456789012345678');
  const marker = 'ref:NRE-EVENT/kiomet-test/announce';
  assert.equal(findOwnMessage([{ ...ownedMessage, content }], marker, bot)?.id, ownedMessage.id);
});

test('production reminder markers remain distinct and recoverable', async () => {
  const { messageText } = await import('./nre-events.mjs');
  const fixture = { id: 'kiomet-test', name: 'Kiomet', description: 'Game', location: 'Kiomet', startAt: '2026-12-18T18:00:00Z' };
  const labels = ['announce', '24h', '3h', '1h'];
  const history = labels.map((label, i) => ({
    ...ownedMessage, id: String(423456789012345678n + BigInt(i)),
    content: messageText(fixture, label, '523456789012345678', '623456789012345678')
  }));
  for (const [i, label] of labels.entries()) {
    assert.equal(findOwnMessage(history, 'ref:NRE-EVENT/kiomet-test/' + label, bot)?.id, history[i].id);
  }
});

test('async recovery fails closed on full history budget, even with a match', async () => {
  const { ensureMessage } = await import('./nre-events.mjs');
  let reads = 0;
  const transport = async (_base, _path, _token, options) => {
    assert.notEqual(options?.method, 'POST');
    const page = reads++;
    return Array.from({ length: 100 }, (_, i) => ({
      id: String(900000000000000000n - BigInt(page * 100 + i)),
      author: { id: bot, bot: true },
      content: page === 0 && i === 0 ? '-# ref:NRE-EVENT/kiomet-test/announce' : 'unrelated'
    }));
  };
  await assert.rejects(ensureMessage({ id: 'kiomet-test' }, 'announce',
    '523456789012345678', '723456789012345678', '623456789012345678', 'fake', bot, transport),
    /Recovery history limit reached/);
  assert.equal(reads, 10);
});

test('async recovery finds an owned announcement on a second page without posting', async () => {
  const { ensureMessage } = await import('./nre-events.mjs');
  let reads = 0;
  const transport = async (_base, path, _token, options) => {
    assert.notEqual(options?.method, 'POST');
    if (reads++ === 0) return Array.from({ length: 100 }, (_, i) => ({
      id: String(900000000000000000n - BigInt(i)), content: 'unrelated'
    }));
    assert.match(path, /before=899999999999999901$/);
    return [{ ...ownedMessage, content: '-# ref:NRE-EVENT/kiomet-test/announce' }];
  };
  assert.equal(await ensureMessage({ id: 'kiomet-test' }, 'announce',
    '523456789012345678', '723456789012345678', '623456789012345678', 'fake', bot, transport), ownedMessage.id);
  assert.equal(reads, 2);
});

test('async recovery rejects duplicate matches across pages without posting', async () => {
  const { ensureMessage } = await import('./nre-events.mjs');
  let reads = 0;
  const transport = async (_base, _path, _token, options) => {
    assert.notEqual(options?.method, 'POST');
    const page = reads++;
    return Array.from({ length: page === 0 ? 100 : 1 }, (_, i) => ({
      id: String(900000000000000000n - BigInt(page * 100 + i)),
      author: { id: bot, bot: true },
      content: i === 0 ? '-# ref:NRE-EVENT/kiomet-test/announce' : 'unrelated'
    }));
  };
  await assert.rejects(ensureMessage({ id: 'kiomet-test' }, 'announce',
    '523456789012345678', '723456789012345678', '623456789012345678', 'fake', bot, transport),
    /Ambiguous announcement recovery/);
  assert.equal(reads, 2);
});

test('async recovery rejects stalled cursor without posting', async () => {
  const { ensureMessage } = await import('./nre-events.mjs');
  let reads = 0;
  const transport = async (_base, _path, _token, options) => {
    assert.notEqual(options?.method, 'POST');
    reads++;
    return Array.from({ length: 100 }, (_, i) => ({
      id: String(900000000000000000n - BigInt(i)), content: 'unrelated'
    }));
  };
  await assert.rejects(ensureMessage({ id: 'kiomet-test' }, 'announce',
    '523456789012345678', '723456789012345678', '623456789012345678', 'fake', bot, transport),
    /Pagination stalled/);
  assert.equal(reads, 2);
});

test('ledger creation and update preserve verified state', async () => {
  const { saveLedger, readLedger } = await import('./nre-events.mjs');
  const ledger = { issue: null, state: { example: { announced: true } } };
  let stored;
  const persist = async (_base, path, _token, options) => {
    assert.equal(options.method, stored ? 'PATCH' : 'POST');
    assert.equal(path, '/repos/example/repo/issues' + (stored ? '/42' : ''));
    stored = { ...stored, ...options.body, number: 42 };
    return stored;
  };
  await saveLedger(ledger, 'fake', 'example/repo', persist);
  ledger.state.example.announced = false;
  await saveLedger(ledger, 'fake', 'example/repo', persist);
  const recovered = await readLedger('fake', 'example/repo', async () => [stored]);
  assert.deepEqual(recovered.state, ledger.state);
  assert.equal(recovered.issue.number, 42);
});

test('ledger rejects malformed persistence responses without replacing issue', async () => {
  const { saveLedger } = await import('./nre-events.mjs');
  const previous = { number: 42 };
  for (const response of [null, { number: 43 }, { number: 42, body: 'wrong' }]) {
    const ledger = { issue: previous, state: {} };
    await assert.rejects(saveLedger(ledger, 'fake', 'example/repo', async () => response), /Unverified ledger persistence/);
    assert.equal(ledger.issue, previous);
  }
});

test('ledger write failure can be retried without losing issue reference', async () => {
  const { saveLedger } = await import('./nre-events.mjs');
  const previous = { number: 42 };
  const ledger = { issue: previous, state: {} };
  await assert.rejects(saveLedger(ledger, 'fake', 'example/repo', async () => { throw new Error('network failure'); }), /network failure/);
  assert.equal(ledger.issue, previous);
  await saveLedger(ledger, 'fake', 'example/repo', async (_base, path, _token, options) => {
    assert.equal(path, '/repos/example/repo/issues/42');
    return { number: 42, body: options.body.body };
  });
  assert.equal(ledger.issue.number, 42);
});

test('recovery callback fires exactly once for an owned announcement', async () => {
  const { ensureMessage } = await import('./nre-events.mjs');
  let recovered = 0;
  const transport = async (_base, _path, _token, options) => {
    assert.notEqual(options?.method, 'POST');
    return [{ ...ownedMessage, content: '-# ref:NRE-EVENT/kiomet-test/announce' }];
  };
  assert.equal(await ensureMessage({ id: 'kiomet-test' }, 'announce',
    '523456789012345678', '723456789012345678', '623456789012345678', 'fake', bot, transport,
    () => { recovered++; }), ownedMessage.id);
  assert.equal(recovered, 1);
});

test('new announcement does not signal recovery and suppresses mentions', async () => {
  const { ensureMessage } = await import('./nre-events.mjs');
  let recovered = 0;
  let posts = 0;
  const transport = async (_base, _path, _token, options) => {
    if (options?.method !== 'POST') return [];
    posts++;
    assert.deepEqual(options.body.allowed_mentions, { parse: [] });
    return { id: ownedMessage.id };
  };
  assert.equal(await ensureMessage({ id: 'kiomet-test', name: 'Kiomet', description: 'Game', location: 'Kiomet', startAt: '2026-12-18T18:00:00Z' }, 'announce',
    '523456789012345678', '723456789012345678', '623456789012345678', 'fake', bot, transport,
    () => { recovered++; }), ownedMessage.id);
  assert.equal(posts, 1);
  assert.equal(recovered, 0);
});
