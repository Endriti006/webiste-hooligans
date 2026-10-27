function normalizeOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function normalizeRailwayOrigin(domain) {
  if (!domain) return null;
  return normalizeOrigin(/^https?:\/\//i.test(domain) ? domain : `https://${domain}`);
}

export function createApiOriginMiddleware({
  allowedOrigins = [],
  railwayPublicDomain = ''
} = {}) {
  const configuredOrigins = new Set(
    [...allowedOrigins].map(normalizeOrigin).filter(Boolean)
  );
  const railwayOrigin = normalizeRailwayOrigin(railwayPublicDomain);

  return (request, response, next) => {
    if (request.path !== '/api' && !request.path.startsWith('/api/')) {
      next();
      return;
    }

    const origin = request.get('origin');
    if (origin) {
      const normalizedOrigin = normalizeOrigin(origin);
      const host = request.get('host');
      const requestOrigin = host
        ? normalizeOrigin(`${request.protocol}://${host}`)
        : null;
      const allowed = normalizedOrigin && (
        configuredOrigins.has(normalizedOrigin) ||
        normalizedOrigin === requestOrigin ||
        normalizedOrigin === railwayOrigin
      );
      if (!allowed) {
        response.status(403).json({ error: 'Request origin is not allowed.' });
        return;
      }

      response.set({
        'Access-Control-Allow-Origin': normalizedOrigin,
        'Access-Control-Allow-Credentials': 'true',
        'Vary': 'Origin'
      });
    }

    if (request.method === 'OPTIONS') {
      response.set({
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600'
      });
      response.status(204).end();
      return;
    }
    next();
  };
}
