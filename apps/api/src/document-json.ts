import type { FastifyReply, FastifyRequest } from 'fastify';
import Negotiator from 'negotiator';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const encode = promisify(gzip);
const choices = ['gzip', 'identity'];
const notAcceptable = { code: 'NOT_ACCEPTABLE', message: '此接口支持 gzip 或 identity 响应编码' };

function varyEncoding(reply: FastifyReply) {
  const existing = reply.getHeader('Vary')?.toString() ?? '';
  if (!existing.split(',').some(v => ['*', 'accept-encoding'].includes(v.trim().toLowerCase()))) {
    reply.header('Vary', existing ? existing + ', Accept-Encoding' : 'Accept-Encoding');
  }
}

// Use only for endpoints that return complete documents. Reject an unacceptable
// representation before a write can commit, after the route's access checks.
export const documentJson = {
  async preHandler(request: FastifyRequest, reply: FastifyReply) {
    if (request.method === 'POST' && !reply.hasHeader('Content-Encoding')
        && !new Negotiator(request.raw).encoding(choices)) {
      varyEncoding(reply);
      return reply.code(406).send(notAcceptable);
    }
  },
  async onSend(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
    if (reply.statusCode === 304) { varyEncoding(reply); return payload; }
    if (reply.statusCode !== 200
        || !/^application\/json(?:\s*;|$)/i.test(String(reply.getHeader('Content-Type') ?? ''))) return payload;
    varyEncoding(reply);
    if (reply.hasHeader('Content-Encoding') || typeof payload !== 'string') return payload;
    const accepted = new Negotiator(request.raw).encodings(choices);
    if (!accepted.length) {
      reply.code(406);
      return JSON.stringify(notAcceptable);
    }
    if (accepted[0] !== 'gzip') return payload;
    if (Buffer.byteLength(payload) < 4096 && accepted.includes('identity')) return payload;
    const bytes = await encode(payload, { level: 1 });
    reply.header('Content-Encoding', 'gzip').header('Content-Length', bytes.length);
    return bytes;
  },
};
