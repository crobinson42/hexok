// KEYS: registry, data hash, then one schedule per affected group.
// Redis 6.2 needs effects replication for writes after TIME.
const clock = `
redis.replicate_commands()
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
`;

// Compare the exact snapshot used to construct KEYS. Group generations never repeat.
export const changeRegistry = `
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 'changed' end
if KEYS[2] and redis.call('ZCARD', KEYS[2]) > 0 then return 'busy' end
redis.call('SET', KEYS[1], ARGV[2])
return 'ok'
`;

const storage = `
local data = KEYS[2]
local function metadata(key) return 'lane:' .. key end
local function message(key, n) return 'm:' .. n .. ':' .. key end
local function read(key)
  local raw = redis.call('HGET', data, metadata(key))
  if not raw then return nil end
  local lane = cjson.decode(raw)
  if type(lane.heads) ~= 'table' or type(lane.tail) ~= 'number' then
    error('ordered-queue: invalid lane')
  end
  return lane
end
`;

// Only the final HSET makes the entry visible. A failed write may leave a
// schedule member without a head. Claim removes it without delivering anything.
export const append = `${clock}${storage}
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 'changed' end
local registry = cjson.decode(ARGV[1])
local key = ARGV[2]
local lane = read(key)
local fields = redis.call('HLEN', data)
local added = lane and 1 or 2
lane = lane or {tail=0, heads={}}
-- Lua cjson encodes at most 14 significant digits.
if lane.tail >= 99999999999999 then return redis.error_reply('ordered-queue: lane full') end
lane.tail = lane.tail + 1
for i, group in ipairs(registry.groups) do
  if not lane.heads[group.generation] then
    lane.heads[group.generation] = {n=lane.tail, deliveries=0, at=now}
    redis.call('ZADD', KEYS[i+2], now, key)
  end
end
redis.call('HSET', data, metadata(key), cjson.encode(lane), message(key, lane.tail), ARGV[3])
-- One field per message plus at most one field per message for metadata.
if math.floor(fields / 20000) < math.floor((fields + added) / 20000) then
  return math.ceil((fields + added) / 2)
end
return 'ok'
`;

// ARGV[1] is a generation, never a user-provided name. A retired worker
// cannot attach to a new registration even if the group name is reused.
const groupState = `${clock}${storage}
local schedule, generation = KEYS[3], ARGV[1]
local registry = redis.call('GET', KEYS[1])
local maximum
if registry then
  for _, group in ipairs(cjson.decode(registry).groups) do
    if group.generation == generation then maximum = group.maxDeliveries; break end
  end
end
if not maximum then return 'retired' end

local function save(key, lane)
  redis.call('HSET', data, metadata(key), cjson.encode(lane))
end

-- Maintain an early or exact wake even if a later command fails. The hash
-- owns the deadline. An early wake repairs the index without granting work.
local function update(key, lane, head, at)
  local previous = head.at or math.huge
  head.at = at
  if at and at < previous then redis.call('ZADD', schedule, at, key) end
  save(key, lane)
  if not at or at >= previous then redis.call('ZADD', schedule, at or '+inf', key) end
end

local function block(key, lane, head, reason, token)
  head.owner = nil
  head.block = {reason=reason, token=token, time=now}
  update(key, lane, head, nil)
  return 'blocked'
end
`;

export const take = `${groupState}
local first = redis.call('ZRANGE', schedule, 0, 0, 'WITHSCORES')
local key = first[1]
if not key or first[2] == 'inf' then return 'idle' end
local wait = tonumber(first[2]) - now
if wait > 0 then return wait end
local ok, lane = pcall(read, key)
if not ok then
  redis.call('ZADD', schedule, now + 30000, key)
  return redis.error_reply('ordered-queue: unreadable lane')
end
local head = lane and lane.heads[generation]
if not head then
  redis.call('ZREM', schedule, key)
  return 'repaired'
end
if head.block or head.at > now then
  redis.call('ZADD', schedule, head.at or '+inf', key)
  return 'repaired'
end
local entry = redis.call('HGET', data, message(key, head.n))
if not entry then
  redis.call('ZADD', schedule, now + 30000, key)
  return redis.error_reply('ordered-queue: missing message')
end
if head.deliveries >= maximum then return block(key, lane, head, 'exhausted', ARGV[2]) end
head.owner = ARGV[2]
head.deliveries = head.deliveries + 1
update(key, lane, head, now + tonumber(ARGV[3]))
return {key, entry, head.deliveries}
`;

// Renew only grants that were still valid when the script ran. One reply
// per grant, in the same order. Commands sent by a late worker do nothing.
export const renewLeases = `${groupState}
local replies = {}
for i=3,#ARGV,2 do
  local key, owner = ARGV[i], ARGV[i+1]
  local lane = read(key)
  local head = lane and lane.heads[generation]
  if head and head.owner == owner and head.at > now then
    update(key, lane, head, now + tonumber(ARGV[2]))
    replies[#replies+1] = 1
  else
    replies[#replies+1] = 0
  end
end
return replies
`;

// A single compare-and-advance for both handler outcomes and operator decisions.
export const finish = `${groupState}
local key, token, action = ARGV[2], ARGV[3], ARGV[4]
local lane = read(key)
local head = lane and lane.heads[generation]
if action == 'resume' or action == 'skip' then
  if not head or not head.block or head.block.token ~= token then return 'stale' end
  if action == 'resume' then
    head.block = nil
    head.deliveries = 0
    update(key, lane, head, now)
    return 'ok'
  end
else
  if not head or head.owner ~= token or head.at <= now then return 'stale' end
  if action == 'decode' then return block(key, lane, head, 'decode', ARGV[5]) end
  if action ~= 'ack' then
    if head.deliveries >= maximum then return block(key, lane, head, 'exhausted', ARGV[5]) end
    head.owner = nil
    update(key, lane, head, now + tonumber(action))
    return 'ok'
  end
end

local n = head.n
if n == lane.tail then
  -- Wake a skipped block first. A failing ZREM then leaves a repairable
  -- early wake rather than a permanent +inf member with no head.
  if head.block then redis.call('ZADD', schedule, now, key) end
  lane.heads[generation] = nil
  if next(lane.heads) then
    save(key, lane)
  else
    redis.call('HDEL', data, metadata(key), message(key, n))
  end
  redis.call('ZREM', schedule, key)
else
  head.n, head.deliveries, head.block, head.owner = n + 1, 0, nil, nil
  update(key, lane, head, now)
end
-- Every group consumes a contiguous suffix. A slower group may still need n
-- even if its current head is *before* n.
for _, other in pairs(lane.heads) do
  if other.n <= n then return 'ok' end
end
if next(lane.heads) then redis.call('HDEL', data, message(key, n)) end
return 'ok'
`;

// Blocks sort last. Read by rank from the end so page cost is independent
// of cursor depth. Return only the id prefix of the stored envelope.
export const inspect = `${groupState}
local offset, size = tonumber(ARGV[2]), tonumber(ARGV[3])
local rows = redis.call('ZREVRANGE', schedule, offset, offset + size, 'WITHSCORES')
local result = {}
for i=1,#rows,2 do
  if rows[i+1] ~= 'inf' then break end
  local key = rows[i]
  local lane = read(key)
  local head = lane and lane.heads[generation]
  if head and head.block then
    local entry = redis.call('HGET', data, message(key, head.n))
    if not entry then return redis.error_reply('ordered-queue: missing message') end
    result[#result+1] = {key, string.sub(entry,1,36), head.deliveries,
      head.block.reason, head.block.time, head.block.token}
  end
end
return result
`;
