import type { ErrorCode } from '@cubicecho/server-kit/graphql';
import { GraphQLError } from 'graphql';

// The coded errors, `requireAuth`, `parseOrThrow` and `errorMessage` are the kit's (`@cubicecho/server-kit/graphql`).
// What is here, the kit has not released yet: a refusal with more in `extensions` than its code (server-kit#23).

/**
 * Builds a refusal that says more than its code: why, for a client that says what to do next.
 *
 * @param message - Client-readable message.
 * @param code - The `extensions.code` value.
 * @param extensions - The rest of `extensions`, such as a `reason`.
 * @returns The error, for the caller to throw.
 */
export const refusal = (message: string, code: ErrorCode, extensions: Record<string, unknown>): GraphQLError =>
  new GraphQLError(message, { extensions: { ...extensions, code } });
