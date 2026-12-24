import { readFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandEventProgram } from './nre-event-program.mjs';
import { enabledServers, routeEvents } from './nre-servers.mjs';

const dir = dirname(fileURLToPath(import.meta.url));
const marker = '<!-- nre-event-operator-state:v1 -->';
const issueTitle = 'NRE Event Operator — delivery ledger (automated)';
const discordBase = 'https://discord.com/api/v10';
const leadMs = 14 * 24 * 60 * 60 * 1000;
const reminders = [
  { label: '24h', before: 24 * 60 * 60 * 1000, window: 3 * 60 * 60 * 1000 },
  { label: '3h', before: 3 * 60 * 60 * 1000, window: 60 * 60 * 1000 },
  { label: '1h', before: 60 * 60 * 1000, window: 45 * 60 * 1000 },
];

function requireValid(value, message) {
  if (!value) throw new Error(message);
}

export function approvedEvents(config) {
  requireValid(config && Array.isArray(config.events), 'events.json must contain an events array');
  requireValid(config.events.length <= 30, 'Maximum 30 registered events');
  const ids = new Set();
  for (const event of config.events) {
    requireValid(event && typeof event === 'object', 'Each event must be an object');
    requireValid(typeof event.id === 'string' && /^[a-z0-9][a-z0-9-]{2,49}$/.test(event.id), 'Invalid event ID');
    requireValid(!ids.has(event.id), 'Duplicate event ID: ' + event.id);
    ids.add(event.id);
    requireValid(typeof event.name === 'string' && event.name.length >= 3 && event.name.length <= 100, 'Invalid name for ' + event.id);
    requireValid(typeof event.description === 'string' && event.description.length >= 3 && event.description.length <= 700, 'Invalid description for ' + event.id);
    requireValid(typeof event.location === 'string' && event.location.length >= 2 && event.location.length <= 100, 'Invalid location for ' + event.id);
    requireValid(typeof event.startAt === 'string' && /(Z|[+-]\d{2}:\d{2})$/.test(event.startAt) && Number.isFinite(Date.parse(event.startAt)), 'Invalid startAt for ' + event.id);
    requireValid(typeof event.endAt === 'string' && /(Z|[+-]\d{2}:\d{2})$/.test(event.endAt) && Number.isFinite(Date.parse(event.endAt)), 'Invalid endAt for ' + event.id);
    requireValid(Date.parse(event.endAt) > Date.parse(event.startAt), 'endAt must follow startAt for ' + event.id);
    requireValid(event.approved === undefined || typeof event.approved === 'boolean', 'approved must be boolean for ' + event.id);
  }
  return config.events.filter((event) => event.approved === true);
}

export function planActions(events, state = {}, now = new Date()) {
  const result = [];
  for (const event of events) {
    const remaining = Date.parse(event.startAt) - now.getTime();
    if (remaining <= 15 * 60 * 1000 || remaining > leadMs) continue;
    const saved = state[event.id] || {};
    if (!saved.discordEventId) result.push({ event, type: 'create' });
    if (!saved.announced) {
      // Announce near the event, not all 14 days of future events in one burst.
      if (remaining <= 72 * 60 * 60_000) result.push({ event, type: 'announce' });
      continue;
    }
    for (const reminder of reminders) {
      if (!saved.reminders?.[reminder.label] && remaining <= reminder.before &&
          remaining > reminder.before - reminder.window) {
        result.push({ event, type: 'remind', label: reminder.label });
      }
    }
  }
  return result;
}

async function request(base, path, token, options = {}) {
  const headers = {
    Authorization: (base === discordBase ? 'Bot ' : 'Bearer ') + token,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'NRE-Event-Operator/1.0',
  };
  const response = await fetch(base + path, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new Error((base === discordBase ? 'Discord' : 'GitHub') + ' HTTP ' +
      response.status + ' on ' + (options.method || 'GET') + ' ' + path);
  }
  return response.status === 204 ? {} : response.json();
}

function stateBody(state) {
  return marker + '\n\nManaged by GitHub Actions. Do not edit this issue manually.\n\n' +
    JSON.stringify(state, null, 2) + '\n';
}

export async function readLedger(token, repo, fetchPage = request) {
  let issue = null;
  const seen = new Set();
  for (let page = 1; page <= 20; page++) {
    const issues = await fetchPage('https://api.github.com', '/repos/' + repo +
      '/issues?state=all&sort=created&direction=asc&per_page=100&page=' + page, token);
    requireValid(Array.isArray(issues) && issues.length <= 100, 'Invalid ledger issue page');
    for (const item of issues) {
      requireValid(Number.isSafeInteger(item.number) && !seen.has(item.number), 'Unstable ledger pagination');
      seen.add(item.number);
      if (!item.pull_request && item.title === issueTitle && (item.body || '').includes(marker)) {
        requireValid(!issue, 'Ambiguous event ledgers');
        issue = item;
      }
    }
    if (issues.length < 100) break;
    requireValid(page < 20, 'Incomplete ledger search');
  }
  if (!issue) return { issue: null, state: {} };
  const jsonStart = issue.body.indexOf('\n\n{');
  requireValid(jsonStart !== -1, 'The NRE event ledger is malformed');
  const state = JSON.parse(issue.body.slice(jsonStart + 2));
  requireValid(state && typeof state === 'object' && !Array.isArray(state), 'Invalid event ledger');
  return { issue, state };
}

export async function saveLedger(ledger, token, repo, persist = request) {
  const body = stateBody(ledger.state);
  const previous = ledger.issue;
  requireValid(!previous || (Number.isSafeInteger(previous.number) && previous.number > 0), 'Invalid ledger issue number');
  const saved = previous
    ? await persist('https://api.github.com', '/repos/' + repo + '/issues/' + previous.number,
      token, { method: 'PATCH', body: { body, state: 'open' } })
    : await persist('https://api.github.com', '/repos/' + repo + '/issues',
      token, { method: 'POST', body: { title: issueTitle, body } });
  requireValid(saved && Number.isSafeInteger(saved.number) && saved.number > 0 &&
    (!previous || saved.number === previous.number) && saved.body === body,
    'Unverified ledger persistence');
  ledger.issue = saved;
}

function eventTag(id) { return '[NRE-EVENT:' + id + ']'; }
function messageTag(id, action) { return 'ref:NRE-EVENT/' + id + '/' + action; }
function eventLink(guildId, eventId) {
  return 'https://discord.com/events/' + guildId + '/' + eventId;
}

export function findOwnScheduledEvent(existing, tag, botId) {
  requireSnowflake(botId, 'Authenticated bot ID');
  const matches = existing.filter(item => [1, 2].includes(item.status) &&
    String(item.description || '').match(/\[NRE-EVENT:[a-z0-9-]+/g)?.includes(tag.slice(0, -1)));
  requireValid(matches.length <= 1, 'Ambiguous scheduled events');
  const found = matches[0];
  if (found) {
    const description = String(found.description || '').trimEnd();
    const referenceCount = description.split('[NRE-EVENT:').length - 1;
    requireValid(found.creator_id === botId && referenceCount === 1 &&
      description.endsWith('\n\n' + tag),
      'Unverified scheduled event ownership');
    requireSnowflake(found.id, 'Existing scheduled event ID');
  }
  return found;
}

async function ensureScheduledEvent(event, guildId, token, botId, transport = request) {
  const endpoint = '/guilds/' + guildId + '/scheduled-events';
  const existing = await transport(discordBase, endpoint, token);
  const found = findOwnScheduledEvent(existing, eventTag(event.id), botId);
  if (found) {
    requireSnowflake(found.id, 'Existing scheduled event ID');
    return found.id;
  }
  const created = await transport(discordBase, endpoint, token, {
    method: 'POST',
    body: {
      name: event.name,
      description: event.description + '\n\n' + eventTag(event.id),
      scheduled_start_time: new Date(event.startAt).toISOString(),
      scheduled_end_time: new Date(event.endAt).toISOString(),
      privacy_level: 2,
      entity_type: 3,
      entity_metadata: { location: event.location },
    },
  });
  requireSnowflake(created.id, 'Scheduled event ID');
  return created.id;
}

export function messageText(event, action, guildId, eventId) {
  const time = Math.floor(Date.parse(event.startAt) / 1000);
  const announcement = action === 'announce';
  const title = announcement ? '**Empire game event — players wanted**' :
    '**Empire game reminder — ' + action + '**';
  const invitation = announcement
    ? '**ALL EMPIRE MEMBERS ARE INVITED.** Whether you belong to NRE directly, an integrated division, or another participating Empire community, join us to play, meet teammates and help grow the Empire. New players are welcome. Invite friends who want to play or join the Empire; attendance and live hosting depend on available members.'
    : '**All Empire members, including integrated communities, are welcome.** Join your teammates, play for the Empire, and invite interested players to participate.';
  return title + '\n**' + event.name + '**\n' +
    event.description + '\n**When:** <t:' + time + ':F> (<t:' + time + ':R>)\n' +
    '**Where:** ' + event.location + '\n\n' +
    invitation + '\n**RSVP / event details:** ' +
    eventLink(guildId, eventId) + '\n-# ' + messageTag(event.id, action);
}

export function findOwnMessage(history, tag, botId) {
  requireSnowflake(botId, 'Authenticated bot ID');
  const matches = history.filter((msg) => msg.author?.id === botId && msg.author?.bot === true && String(msg.content || '').split('\n').includes('-# ' + tag));
  requireValid(matches.length <= 1, 'Ambiguous announcement recovery');
  return matches[0];
}

export async function ensureMessage(event, action, guildId, channelId, eventId, token, botId, requestMessage = request, onRecovered = () => {}) {
  const endpoint = '/channels/' + channelId + '/messages';
  const tag = messageTag(event.id, action);
  let found;
  let before;
  // Fail closed if history cannot be exhausted within the request budget.
  for (let page = 0; page < 10; page++) {
    const history = await requestMessage(discordBase, endpoint + '?limit=100' + (before ? '&before=' + before : ''), token);
    requireValid(Array.isArray(history) && history.length <= 100, 'Invalid message history');
    let previous = before;
    for (const message of history) {
      requireSnowflake(message.id, 'History message ID');
      requireValid(!previous || BigInt(message.id) < BigInt(previous), 'Pagination stalled or unordered');
      previous = message.id;
    }
    const match = findOwnMessage(history, tag, botId);
    requireValid(!(found && match), 'Ambiguous announcement recovery');
    if (match) found = match;
    if (history.length < 100) break;
    const cursor = history[history.length - 1].id;
    requireSnowflake(cursor, 'History cursor');
    requireValid(!before || BigInt(cursor) < BigInt(before), 'Pagination stalled');
    before = cursor;
    requireValid(page < 9, 'Recovery history limit reached');
  }
  if (found) {
    requireSnowflake(found.id, 'Existing message ID');
    onRecovered();
    return found.id;
  }
  const sent = await requestMessage(discordBase, endpoint, token, {
    method: 'POST',
    body: {
      content: messageText(event, action, guildId, eventId),
      allowed_mentions: { parse: [] },
    },
  });
  requireSnowflake(sent.id, 'Message ID');
  return sent.id;
}

function requireSnowflake(value, label) {
  requireValid(typeof value === 'string' && /^\d{15,22}$/.test(value), label + ' is missing or invalid');
}

export function recordMessageDelivery(saved, label, guildId, channelId, messageId) {
  requireSnowflake(guildId, 'Guild ID');
  requireSnowflake(channelId, 'Channel ID');
  requireSnowflake(messageId, 'Message ID');
  requireValid(['announce', '24h', '3h', '1h'].includes(label), 'Invalid delivery label');
  saved.messageIds ||= {};
  saved.messageIds[label] = messageId;
  saved.messageUrls ||= {};
  saved.messageUrls[label] = 'https://discord.com/channels/' + guildId + '/' + channelId + '/' + messageId;
  if (label === 'announce') saved.announced = true;
  else (saved.reminders ||= {})[label] = true;
}

export async function main(transport = request, clock = () => new Date()) {
  const config = JSON.parse(readFileSync(join(dir, 'events.json'), 'utf8'));
  const recurring = JSON.parse(readFileSync(join(dir, 'event-program.json'), 'utf8'));
  const registry = JSON.parse(readFileSync(join(dir, 'server-targets.json'), 'utf8'));
  const now = clock();
  const events = approvedEvents({ events: [...config.events, ...expandEventProgram(recurring, now)] });
  const servers = enabledServers(registry);
  const dryRun = process.env.DRY_RUN === 'true';

  if (dryRun) {
    console.log('NRE Event Operator DRY RUN — no external messages or Discord events.');
    console.log('Upcoming approved event occurrences: ' + events.length);
    for (const event of events) {
      console.log(event.id + ' | ' + event.name + ' | ' + event.startAt);
    }
    for (const server of servers) {
      console.log('Routing ' + routeEvents(events, server).length + ' event(s) to ' + server.id);
    }
    if (!servers.length) console.log('No authorized Discord servers registered yet.');
    return;
  }
  if (!events.length) {
    console.log('No approved NRE events within the next 14 days; nothing delivered.');
    return;
  }
  if (!servers.length) {
    console.log('NRE Event Operator: ' + events.length +
      ' approved future event occurrence(s), but no authorized Discord servers are configured. Published: 0.');
    return;
  }

  const ghToken = process.env.GITHUB_TOKEN;
  const botToken = process.env.NRE_DISCORD_BOT_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  requireValid(ghToken && repo === 'Willn0tBill/NRE', 'GitHub credentials or expected repository are missing');
  if (!botToken) {
    const blocked = 'NRE Event Operator: ' + events.length + ' approved events; ' +
      servers.length + ' configured server(s); Discord bot token is absent. Published: 0.';
    console.log(blocked);
    // A green workflow means the operator ran correctly, not that Discord received events.
    // Make the blocked state visible in the Actions run summary without exposing secrets.
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY,
        '### Discord delivery blocked — 0 events published\n\n' +
        'The \`NRE_DISCORD_BOT_TOKEN\` secret is unavailable. The event operator ran successfully, ' +
        'but no Discord API requests were made. Configure the repository Actions secret and ' +
        'verify the bot has Manage Events and channel message permissions.\n\n');
    }
    return;
  }

  const bot = await transport(discordBase, '/users/@me', botToken);
  requireSnowflake(bot.id, 'Authenticated bot ID');
  requireValid(bot.bot === true, 'Discord identity is not a bot');
  const ledger = await readLedger(ghToken, repo, transport);
  ledger.state.guilds ||= {};
  let deliveries = 0;
  for (const server of servers) {
    const guildState = ledger.state.guilds[server.guildId] ||= { events: {} };
    guildState.events ||= {};
    const targeted = routeEvents(events, server);
    const actions = planActions(targeted, guildState.events, now);
    for (const action of actions) {
      const event = action.event;
      let recovered = false;
      const saved = guildState.events[event.id] ||= { reminders: {} };
      saved.reminders ||= {};
      if (action.type === 'create') {
        saved.discordEventId = await ensureScheduledEvent(event, server.guildId, botToken, bot.id, transport);
        saved.discordEventUrl = eventLink(server.guildId, saved.discordEventId);
      } else {
        requireSnowflake(saved.discordEventId, 'Scheduled event ID for ' + event.id);
        saved.discordEventUrl = eventLink(server.guildId, saved.discordEventId);
        const label = action.type === 'announce' ? 'announce' : action.label;
        const messageId = await ensureMessage(event, label, server.guildId,
          server.announcementChannelId, saved.discordEventId, botToken, bot.id, transport, () => { recovered = true; });
        recordMessageDelivery(saved, label, server.guildId, server.announcementChannelId, messageId);
      }
      await saveLedger(ledger, ghToken, repo, transport);
      if (action.type === 'announce' && recovered) {
        actions.push(...planActions([event], guildState.events, clock())
          .filter(next => next.type === 'remind'));
      }
      deliveries++;
      console.log(server.id + ': ' + action.type + ' ' + (action.label || '') + ' for ' + event.id);
    }

  }
  const summary = 'NRE Event Operator: ' + events.length + ' approved occurrences, ' +
    servers.length + ' authorized guild targets, ' + deliveries +
    ' event actions. Event announcements include Empire-wide recruitment invitations; no standalone recruitment posts or mass mentions.\n';
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
