-- Atomic token-bucket rate limiter.
--
-- The bucket refills continuously at `refill_rate` tokens/sec up to `capacity`.
-- A request costs `requested` tokens; it is allowed only if enough are present.
-- Running this as a single EVAL makes the read-modify-write atomic, so
-- concurrent gateway workers can never double-spend the same bucket.
--
-- KEYS[1] = bucket key
-- ARGV[1] = capacity        (max tokens / burst)
-- ARGV[2] = refill_rate     (tokens per second = limit / window)
-- ARGV[3] = now             (unix time, seconds, float)
-- ARGV[4] = requested       (tokens for this request, usually 1)
-- ARGV[5] = ttl             (key expiry, seconds)
--
-- returns { allowed (0|1), remaining (int), retry_after_ms (int) }

local key         = KEYS[1]
local capacity    = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local now         = tonumber(ARGV[3])
local requested   = tonumber(ARGV[4])
local ttl         = tonumber(ARGV[5])

local state  = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(state[1])
local ts     = tonumber(state[2])

if tokens == nil then
  tokens = capacity
  ts = now
end

-- Refill for the elapsed time since we last touched the bucket.
local elapsed = now - ts
if elapsed < 0 then elapsed = 0 end
tokens = math.min(capacity, tokens + elapsed * refill_rate)

local allowed = 0
if tokens >= requested then
  allowed = 1
  tokens = tokens - requested
end

redis.call('HSET', key, 'tokens', tokens, 'ts', now)
redis.call('EXPIRE', key, ttl)

local retry_after_ms = 0
if allowed == 0 then
  retry_after_ms = math.ceil(((requested - tokens) / refill_rate) * 1000)
end

return { allowed, math.floor(tokens), retry_after_ms }
