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
