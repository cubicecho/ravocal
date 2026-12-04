import type { DB } from '@cubicecho/ravocal-db';
import type { RateLimiter } from '@cubicecho/server-kit/auth';
import { graphqlLogger, REQUEST_ID, useOperationLimits } from '@cubicecho/server-kit/graphql';
import type { Request, Response } from 'express';
import { createYoga } from 'graphql-yoga';
import { type Auth, sessionUserId } from '../auth/better-auth.ts';
import { type Mailer, sendMail } from '../auth/email.ts';
import { isProduction } from '../core/config.ts';
import { type Context, UNKNOWN_IP } from '../core/context.ts';
import { createSchema } from './build-schema.ts';
import { createLoaders } from './loaders.ts';

/** What Express hands Yoga alongside the fetch Request. */
interface ServerContext {
  /** The Express request. Absent when a test calls `yoga.fetch`. */
  req?: Request;
  /** The Express response, which a cookie an operation sets is added to. Absent when a test calls `yoga.fetch`. */
  res?: Response;
}

/** What every request's context is built from. */
export interface ContextDeps {
  db: DB;
  /** The auth instance. It reads the session and serves the auth operations. */
  auth: Auth;
  /** Sign-in throttle the auth operations call. */
  limiter: RateLimiter;
  /**
   * Sends the invite and vote emails.
   * @defaultValue `sendMail`, over `SMTP_URL`
   */
  mailer?: Mailer;
}

/**
 * Builds one request's context from its headers, the caller's address, and where a cookie an operation sets goes
 * (nowhere, by default).
 */
export type ContextFactory = (headers: Headers, ip?: string, setCookie?: (cookie: string) => void) => Promise<Context>;

/**
 * Builds the context factory /graphql uses. It is the one place a request's caller is read.
 *
 * @param deps - The database, the auth instance, the sign-in limiter and the mailer every resolver is given.
 * @returns The factory.
 */
export function createContextFactory({ db, auth, limiter, mailer = sendMail }: ContextDeps): ContextFactory {
  return async (headers, ip = UNKNOWN_IP, setCookie = () => {}) => {
    const userId = await sessionUserId(auth, headers);
    return {
      db,
      auth,
      limiter,
      mailer,
      userId,
      ip,
      headers,
      setCookie,
      loaders: createLoaders(db, userId),
    };
  };
}

/**
 * Builds the Yoga handler for /graphql.
 *
 * @param deps - The database, the auth instance and the sign-in limiter.
 * @returns The Yoga instance, callable as Express middleware.
 */
export function createGraphQLHandler(deps: ContextDeps) {
  const createContext = createContextFactory(deps);
  return createYoga<ServerContext, Context>({
    schema: createSchema(deps.db).schema,
    graphqlEndpoint: '/graphql',
    graphiql: isProduction() === false,
    // Same-origin in production, and through Vite's proxy in development. Yoga allows every origin by default.
    cors: false,
    // Masked errors are logged here with their real cause, never with the operation's variables.
    logging: graphqlLogger,
    // Our own id per request, in the masked error's log line and the `x-request-id` header. Yoga would trust the caller's.
    requestId: REQUEST_ID,
    // Tokens are counted while the document is parsed, before validation can be made to work hard; depth, aliases and
    // cost once it is validated.
    plugins: [useOperationLimits()],
    // Express's view of the client address, which honors `trust proxy`. A cookie goes on the Express response, whose
    // headers Yoga adds its own to.
    context: ({ request, req, res }) =>
      createContext(request.headers, req?.ip, (cookie) => res?.append('set-cookie', cookie)),
  });
}
