export class InMemoryRateLimiter {
  constructor() {
    // In-memory limits are per process; they only enforce globally with a single Node instance.
    this.entries = new Map();
    this.checkCount = 0;
  }

  consume(key, maximum, windowMs, now = Date.now()) {
    const current = this.entries.get(key);
    if (!current || current.resetAt <= now) {
      this.entries.set(key, { count: 1, resetAt: now + windowMs });
      this.prune(now);
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (current.count >= maximum) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000))
      };
    }

    current.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  prune(now) {
    this.checkCount += 1;
    if (this.checkCount % 128 !== 0 && this.entries.size < 10000) {
      return;
    }

    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= now) {
        this.entries.delete(key);
      }
    }
  }
}

export function checkLimits(limiter, scope, ip, email, options) {
  const ipResult = limiter.consume(`${scope}:ip:${ip}`, options.ipMax, options.windowMs);
  const emailResult = limiter.consume(
    `${scope}:email:${email}`,
    options.emailMax,
    options.windowMs
  );

  if (!ipResult.allowed || !emailResult.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(ipResult.retryAfterSeconds, emailResult.retryAfterSeconds)
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}
