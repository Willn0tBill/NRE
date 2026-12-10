import test from 'node:test';
import assert from 'node:assert/strict';
import { findOwnScheduledEvent } from './nre-events.mjs';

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
