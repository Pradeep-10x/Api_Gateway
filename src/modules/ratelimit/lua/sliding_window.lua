-- Atomic sliding-window-log rate limiter.
--
-- Keeps a sorted set of request timestamps (score = ms). Each call trims
-- entries older than the window, counts what remains, and admits the request
-- only if the count is under `limit`. This gives an exact rolling window with
-- no burst at fixed-window boundaries. Memory is O(limit) per key.
--
-- KEYS[1] = window key
-- ARGV[1] = now_ms     (unix time, milliseconds)
-- ARGV[2] = window_ms  (window length, milliseconds)
-- ARGV[3] = limit      (max requests per window)
-- ARGV[4] = member     (unique member id so same-ms requests don't collide)
--
-- returns { allowed (0|1), remaining (int), retry_after_ms (int) }

local key       = KEYS[1]
local now_ms    = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit     = tonumber(ARGV[3])
local member    = ARGV[4]

-- Drop timestamps that have aged out of the window.
redis.call('ZREMRANGEBYSCORE', key, 0, now_ms - window_ms)

local count = redis.call('ZCARD', key)
local allowed = 0

if count < limit then
  redis.call('ZADD', key, now_ms, member)
  count = count + 1
  allowed = 1
end

redis.call('PEXPIRE', key, window_ms)

local remaining = limit - count
if remaining < 0 then remaining = 0 end

local retry_after_ms = 0
if allowed == 0 then
  -- The window frees up when the oldest entry falls out.
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  if oldest[2] then
    retry_after_ms = (tonumber(oldest[2]) + window_ms) - now_ms
    if retry_after_ms < 0 then retry_after_ms = 0 end
  end
end

return { allowed, remaining, retry_after_ms }
