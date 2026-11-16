import { pino } from 'pino';
import { env, isTest } from '../config/env.js';

/**
 * Pretty logs are a development convenience. They must never reach a deployment:
 * `pino-pretty` is a devDependency, so on Vercel (`npm install --omit=dev`) pino
 * cannot resolve the transport and throws while the module is imported, which
 * takes down every request with FUNCTION_INVOCATION_FAILED.
 */
const usePretty = env.NODE_ENV === 'development' && !process.env.VERCEL && !isTest;

const baseOptions = {
  level: isTest || process.env.VITEST === 'true' ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'currentPassword',
      'newPassword',
      'passwordHash',
    ],
    censor: '[redacted]',
  },
};

function createLogger() {
  if (!usePretty) return pino(baseOptions);
  try {
    return pino({
      ...baseOptions,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
          singleLine: false,
        },
      },
    });
  } catch {
    // A missing pino-pretty install must not stop the server from starting.
    return pino(baseOptions);
  }
}

export const logger = createLogger();
