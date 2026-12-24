import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from './nre-events.mjs';

test('recovered announcement cannot trigger reminder before ledger persistence', async () => {
  const env = { GITHUB_TOKEN: 'fixture', NRE_DISCORD_BOT_TOKEN: 'fixture', GITHUB_REPOSITORY: 'Willn0tBill/NRE', DRY_RUN: 'false', GITHUB_STEP_SUMMARY: undefined };
  const old = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  for (const [k,v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const bot = '123456789012345678', guild = '1544610643389456484', channel = '1544872647400230912';
  const id = 'mk48-asia-2026-12-24';
  const calls = [];
  const state = { guilds: { [guild]: { events: { [id]: { discordEventId: '223456789012345678', reminders: {} } } } } };
  const transport = async (base, path, token, options = {}) => {
    calls.push([options.method || 'GET', path]);
    if (path === '/users/@me') return { id: bot, bot: true };
    if (path.includes('/issues?')) return [{ number: 1, title: 'NRE Event Operator — delivery ledger (automated)', body: '<!-- nre-event-operator-state:v1 -->\n\n' + JSON.stringify(state) }];
    if (path === '/channels/' + channel + '/messages?limit=100') return [{ id: '323456789012345678', author: { id: bot, bot: true }, content: 'Game\n-# ref:NRE-EVENT/' + id + '/announce' }];
    if (path.endsWith('/issues/1') && options.method === 'PATCH') throw new Error('fixture persistence failure');
    throw new Error('unexpected request: ' + path);
  };
  try {
    await assert.rejects(main(transport, () => new Date('2026-12-23T10:00:00Z')), /fixture persistence failure/);
    assert.deepEqual(calls.map(c => c[0]), ['GET','GET','GET','PATCH']);
  } finally {
    for (const [k,v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
