import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedEvents, planActions, recordMessageDelivery, findOwnMessage, readLedger } from './nre-events.mjs';

const sample = {
  id: 'community-skirmish',
  name: 'NRE Community Skirmish',
  description: 'Play a friendly coordinated strategy match.',
  location: 'Kiomet',
  startAt: '2026-11-28T19:00:00Z',
  endAt: '2026-11-28T20:00:00Z',
  approved: true,
};
const now = new Date('2026-11-27T19:30:00Z');

test('requires explicit approval before scheduling', () => {
  assert.deepEqual(approvedEvents({ events: [{ ...sample, approved: false }] }), []);
  assert.deepEqual(approvedEvents({ events: [sample] }), [sample]);
});

test('rejects duplicate IDs and invalid times', () => {
  assert.throws(() => approvedEvents({ events: [sample, sample] }), /Duplicate/);
  assert.throws(() => approvedEvents({ events: [{ ...sample, endAt: sample.startAt }] }), /endAt/);
  assert.throws(() => approvedEvents({ events: [{ ...sample, startAt: 'tomorrow' }] }), /startAt/);
  assert.throws(() => approvedEvents({ events: [{ ...sample, approved: 'yes' }] }), /approved/);
});

test('first encounter creates one scheduled event and one announcement', () => {
  const actions = planActions([sample], {}, now);
  assert.deepEqual(actions.map((action) => action.type), ['create', 'announce']);
});

test('repeat runs do not duplicate scheduling or announcements', () => {
  const state = { [sample.id]: { discordEventId: '123456789012345678', announced: true, reminders: {} } };
  assert.deepEqual(planActions([sample], state, new Date('2026-11-25T19:00:00Z')), []);
});

test('reminders are individually idempotent and only sent in their window', () => {
  const state = { [sample.id]: { discordEventId: '123456789012345678', announced: true, reminders: { '24h': true } } };
  const at3h = new Date('2026-11-28T16:30:00Z');
  assert.deepEqual(planActions([sample], state, at3h).map((action) => action.label), ['3h']);
  state[sample.id].reminders['3h'] = true;
  assert.deepEqual(planActions([sample], state, at3h), []);
  assert.deepEqual(planActions([sample], state, new Date('2026-11-28T18:30:00Z')).map((action) => action.label), ['1h']);
});

test('does not create stale, imminent or distant events', () => {
  assert.deepEqual(planActions([sample], {}, new Date('2026-11-28T19:05:00Z')), []);
  assert.deepEqual(planActions([sample], {}, new Date('2026-11-28T18:50:00Z')), []);
  assert.deepEqual(planActions([sample], {}, new Date('2026-11-01T00:00:00Z')), []);
});

test('does not send all three reminders on a late check', () => {
  const state = { [sample.id]: { discordEventId: '123456789012345678', announced: true, reminders: {} } };
  const actions = planActions([sample], state, new Date('2026-11-28T18:50:00Z'));
  assert.equal(actions.filter((action) => action.type === 'remind').length, 0);
});

test('records announcement and reminder evidence without losing existing flags', () => {
  const saved = { reminders: { '24h': true } };
  const guild = '123456789012345678', channel = '234567890123456789';
  recordMessageDelivery(saved, 'announce', guild, channel, '345678901234567890');
  recordMessageDelivery(saved, '3h', guild, channel, '456789012345678901');
  assert.equal(saved.announced, true);
  assert.deepEqual(saved.reminders, { '24h': true, '3h': true });
  assert.equal(saved.messageIds.announce, '345678901234567890');
  assert.equal(saved.messageUrls['3h'], 'https://discord.com/channels/123456789012345678/234567890123456789/456789012345678901');
});

test('invalid delivery evidence never marks an announcement as delivered', () => {
  const saved = {};
  assert.throws(() => recordMessageDelivery(saved, 'announce', '123456789012345678', '234567890123456789', 'invalid'), /Message ID/);
  assert.deepEqual(saved, {});
});

test('announcement recovery accepts only the authenticated bot and exact reference', () => {
  const botId = '123456789012345678';
  const tag = 'NRE:test:announce';
  const own = { author: { id: botId, bot: true }, content: 'Announcement\n-# ' + tag };
  const unrelated = { ...own, author: { id: '234567890123456789', bot: true } };
  const human = { ...own, author: { id: botId, bot: false } };
  const overlap = { ...own, content: '-# ' + tag + '-extra' };
  const partial = { ...own, content: 'prefix -# ' + tag };
  assert.equal(findOwnMessage([unrelated, human, overlap, partial, own], tag, botId), own);
  for (const message of [unrelated, human, overlap, partial]) {
    assert.equal(findOwnMessage([message], tag, botId), undefined);
  }
  assert.equal(findOwnMessage([], tag, botId), undefined);
});

test('announcement recovery rejects invalid authenticated identities', () => {
  for (const id of [undefined, null, '', 'invalid', 123]) {
    assert.throws(() => findOwnMessage([], 'NRE:test:announce', id), /Authenticated bot ID/);
  }
});

test('announcement recovery rejects multiple exact matches without choosing one', () => {
  const botId = '123456789012345678';
  const tag = 'NRE:test:announce';
  const own = { id: '345678901234567890', author: { id: botId, bot: true }, content: '-# ' + tag };
  const duplicate = { ...own, id: '456789012345678901' };
  assert.throws(() => findOwnMessage([own, duplicate], tag, botId), /Ambiguous announcement recovery/);
  assert.throws(() => findOwnMessage([duplicate, own], tag, botId), /Ambiguous announcement recovery/);
});

const ledgerIssue = (number, state = {}) => ({
  number, title: 'NRE Event Operator — delivery ledger (automated)',
  body: '<!-- nre-event-operator-state:v1 -->\n\n' + JSON.stringify(state)
});
const unrelatedIssues = (start, count = 100) =>
  Array.from({ length: count }, (_, i) => ({ number: start + i, title: 'Unrelated' }));

test('ledger discovery recovers state beyond the first page', async () => {
  const calls = [];
  const state = { sample: { announced: true } };
  const result = await readLedger('fake', 'example/repo', async (_, path) => {
    calls.push(path);
    return calls.length === 1 ? unrelatedIssues(1) : [ledgerIssue(101, state)];
  });
  assert.equal(result.issue.number, 101);
  assert.deepEqual(result.state, state);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /&page=2$/);
});

test('ledger discovery rejects duplicates across pages', async () => {
  let page = 0;
  await assert.rejects(readLedger('fake', 'example/repo', async () =>
    ++page === 1 ? [ledgerIssue(1), ...unrelatedIssues(2, 99)] : [ledgerIssue(101)]
  ), /Ambiguous event ledgers/);
});

test('ledger discovery rejects repeated issue records', async () => {
  await assert.rejects(readLedger('fake', 'example/repo', async () =>
    unrelatedIssues(1)), /Unstable ledger pagination/);
});

test('ledger discovery fails closed on exhausted page budget', async () => {
  let page = 0;
  await assert.rejects(readLedger('fake', 'example/repo', async () =>
    unrelatedIssues(1 + 100 * page++)), /Incomplete ledger search/);
  assert.equal(page, 20);
});

test('ledger discovery rejects malformed responses', async () => {
  await assert.rejects(readLedger('fake', 'example/repo', async () => ({})),
    /Invalid ledger issue page/);
});

test('ledger discovery returns empty state only after complete search', async () => {
  assert.deepEqual(await readLedger('fake', 'example/repo', async () => []),
    { issue: null, state: {} });
});
