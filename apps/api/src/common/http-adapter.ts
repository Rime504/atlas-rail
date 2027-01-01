import { FastifyAdapter } from '@nestjs/platform-fastify';

/** Every method the API routes use. `@fastify/cors` 11 allows only GET, HEAD and POST by default. */
export const CORS_METHODS = ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE'];

/**
 * The API's Fastify adapter. Fastify 5 answers 400 to a DELETE that names a JSON content type and
 * has no body. `@atlas-rail/api-client` sends exactly that, so the header is dropped when there is
 * no body to describe.
 */
export function createHttpAdapter(options: { logger: boolean }): FastifyAdapter {
  const adapter = new FastifyAdapter({ logger: options.logger });
  adapter.getInstance().addHook('onRequest', async (request) => {
    const { headers, method } = request.raw;
    const hasBody = headers['transfer-encoding'] !== undefined || Number(headers['content-length'] ?? 0) > 0;
    if (method === 'DELETE' && !hasBody) delete headers['content-type'];
  });
  return adapter;
}
