/**
 * The generic cell rate algorithm for one key, in one script.
 * KEYS[1] is the key. ARGV[1] is `take` or `peek`, ARGV[2] is T, the refill interval in ms, and ARGV[3] is burst.
 * ARGV[4] is the time in ms. Unset, the script reads Redis `TIME`. Only the parity tests set it.
 *
 * The key holds `tat + T`, when the bucket is full again, and expires then. A key that is missing, expired, not a string, or not a number reads as a full bucket.
 * A number above `now + burst * T` is read as `now + burst * T`, an empty bucket. A refusal writes nothing. It replies `{0, retryAfterMs}`. An allowed take replies `{1, remaining}`.
 * `rate-limit/src/rule.ts` does the same arithmetic in `gcra()`.
 */
// replicate_commands first: Redis 6.2 rejects a write after TIME in a script that replicates by its source.
export const takeScript = `
redis.replicate_commands()
local mode = ARGV[1]
local interval = tonumber(ARGV[2])
local burst = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
if not now then
  local time = redis.call('TIME')
  now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
end
local ok, raw = pcall(redis.call, 'GET', KEYS[1])
local stored = ok and tonumber(raw) or nil
-- NaN is the one number that is not equal to itself. It reads as a key that holds nothing.
if stored ~= stored then stored = nil end
local window = burst * interval
local tat = math.min(math.max(stored or now, now), now + window)
local nextTat = tat + interval
local allowAt = nextTat - window
if now < allowAt then
  return {0, allowAt - now}
end
if mode == 'take' then
  redis.call('SET', KEYS[1], string.format('%d', nextTat), 'PX', string.format('%d', nextTat - now))
end
return {1, math.floor((window - (nextTat - now)) / interval)}
`;
