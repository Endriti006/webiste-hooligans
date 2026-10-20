export function createLicenseProxyHeaders(request) {
  return {
    ...request.headers,
    'x-license-client-ip': request.ip || request.socket.remoteAddress || 'unknown',
    host: '127.0.0.1:8443'
  };
}
