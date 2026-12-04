import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { ErrorCode, OPERATION_LIMIT_DEFAULTS } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@cubicecho/server-kit/http';
import type { Express } from 'express';
import { getIntrospectionQuery } from 'graphql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Auth } from '../../auth/better-auth.ts';
import { version } from '../../core/config.ts';
import { createApp } from '../../http/app.ts';
import {
  closeTestDb,
  createGroup,
  createSessionToken,
  createTestAuth,
  createTestDb,
  createUser,
  portOf,
  resetTestDb,
  type TestDb,
} from '../helpers.ts';

const { maxTokens, maxDepth, maxAliases, maxCost, maxPageSize } = OPERATION_LIMIT_DEFAULTS;
/** The tokens around the repeated field in `{ authConfig { magicLink magicLink … } }`: two braces each side and `authConfig`. */
const TOKENS_AROUND_FIELDS = 5;
/** How many copies of one field the repeated-field document holds: enough for seconds of CPU without the token limit. */
const REPEATED_FIELDS = 10_000;
/** How long the repeated-field document may take to be refused. Without the token limit it took about 8 s. */
const QUICK_REFUSAL_MS = 500;
/** Where the app's GraphQL documents live, written as `graphql(\`…\`)`. */
const APP_SOURCE = join(import.meta.dirname, '../../../../app/src');
/** Postgres's SQLSTATE for a LIKE pattern that ends in its escape character. */
const INVALID_ESCAPE_SEQUENCE = '22025';
/** Past `HTTP_DEFAULTS.bodyLimit`, which is 1 MB. */
const OVERSIZED_PADDING_BYTES = 1_100_000;
/** What Yoga answers in place of an error it masks. */
const MASKED_MESSAGE = 'Unexpected error.';
/** The code Yoga gives a masked error. */
const INTERNAL_SERVER_ERROR = 'INTERNAL_SERVER_ERROR';
/** A line only the test's index.html holds, so a response can be told to be that file. */
const INDEX_MARKER = '<title>ravocal test shell</title>';
/** An origin the app is never served from. */
const FOREIGN_ORIGIN = 'https://elsewhere.example';

/**
 * Starts an app on a free port.
 *
 * @param app - The Express app.
 * @returns The server and its base URL.
 */
async function listen(app: Express): Promise<{ server: Server; base: string }> {
  const server = app.listen(0);
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${portOf(server)}` };
}

/**
 * Stops a test server.
 *
 * @param server - The server to close.
 * @returns Resolves once it is closed.
 */
function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/**
 * Builds a query `levels` fields deep through real relations, `groups { members { group { members { … id } } } }`. Each
 * list asks for one row, so the query is cheap however deep it is. Fragments do not count towards depth: the kit
 * flattens them, so only fields do.
 *
 * @param levels - How many fields deep, counting `groups` and the `id` at the bottom.
 * @returns The query.
 */
function nestedRelations(levels: number): string {
  const between = Array.from({ length: levels - 2 }, (_, level) =>
    level % 2 === 0 ? 'members(limit: 1) {' : 'group {',
  );
  return `{ groups(limit: 1) { ${between.join(' ')} id ${'} '.repeat(levels - 2)}} }`;
}

/** A page this long of groups, each with a page this long of members, costs exactly `maxCost`. */
const SIDE = Math.sqrt(OPERATION_LIMIT_DEFAULTS.maxCost);
/**
 * Costs exactly `maxCost`: a generated list costs its page size times what each row selects. Lists price
 * themselves, so this selects three fields, far below the 10,000 selections past which a query is too big to price.
 */
const MAX_COST_QUERY = `{ groups(limit: ${SIDE}) { members(limit: ${SIDE}) { id } } }`;

/**
 * Builds `{ authConfig { magicLink magicLink … } }` with `count` copies of `magicLink`, which is
 * `count + TOKENS_AROUND_FIELDS` tokens.
 *
 * @param count - How many times `magicLink` is selected.
 * @returns The document.
 */
function repeatedFields(count: number): string {
  return `{ authConfig { ${'magicLink '.repeat(count)}} }`;
}

/**
 * Reads every GraphQL document the app sends, from its source.
 *
 * @returns Each document, by the file it is in.
 */
async function appDocuments(): Promise<Array<[string, string]>> {
  const files = await readdir(APP_SOURCE, { recursive: true });
  const sources = files.filter((file) => /\.tsx?$/.test(file) && file.includes('__generated__') === false);
  const documents = await Promise.all(
    sources.map(async (file) => {
      const text = await readFile(join(APP_SOURCE, file), 'utf8');
      return [...text.matchAll(/graphql\(`([\s\S]*?)`\)/g)].map(([, document]): [string, string] => [file, document]);
    }),
  );
  return documents.flat();
}

describe('app over HTTP', () => {
  let db: TestDb;
  let auth: Auth;
  let staticDir: string;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    db = await createTestDb();
    auth = createTestAuth(db).auth;
    staticDir = await mkdtemp(join(tmpdir(), 'ravocal-'));
    await writeFile(join(staticDir, 'index.html'), `<!doctype html>${INDEX_MARKER}`);
    ({ server, base } = await listen(createApp({ db, auth, staticDir })));
  });

  afterAll(async () => {
    await close(server);
    await closeTestDb(db);
    await rm(staticDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await resetTestDb(db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  /** Posts a query and returns the parsed response body. */
  const query = async (source: string, headers?: Record<string, string>) =>
    (await post({ query: source }, headers)).json();

  describe('/healthz', () => {
    it('reports healthy with a live database', async () => {
      const response = await fetch(`${base}/healthz`);
      expect(response.status).toBe(HttpStatus.Ok);
      expect(await response.json()).toEqual({ ok: true, version: version() });
    });

    it('answers 503 when the database is closed, and logs why', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      const closedDb = await createTestDb();
      await closeTestDb(closedDb);
      const closed = await listen(createApp({ db: closedDb, auth: createTestAuth(closedDb).auth }));
      try {
        const response = await fetch(`${closed.base}/healthz`);
        expect(response.status).toBe(HttpStatus.ServiceUnavailable);
        // Why is logged, never answered: anyone may ask, and a driver's error names hosts (#43).
        expect(await response.json()).toEqual({ ok: false, version: version() });
        expect(logged).toHaveBeenCalledWith('[health] Postgres did not answer:', expect.any(Error));
      } finally {
        await close(closed.server);
      }
    });
  });

  it('rejects a body over the body limit with 413', async () => {
    const response = await post({ query: '{ __typename }', variables: { pad: 'x'.repeat(OVERSIZED_PADDING_BYTES) } });
    expect(response.status).toBe(HttpStatus.PayloadTooLarge);
  });

  describe('operation limits', () => {
    // Unauthenticated on purpose: every bound runs before any resolver, so it refuses a caller who couldn't
    // read the data anyway. `authConfig` is the one field an anonymous caller is answered, and it is priced at
    // defaultFieldCost, as each of its fields is.
    it('accepts a document of exactly maxTokens tokens', async () => {
      const body = await query(repeatedFields(maxTokens - TOKENS_AROUND_FIELDS));
      expect(body.errors).toBeUndefined();
    });

    it('refuses a document one token past maxTokens', async () => {
      const body = await query(repeatedFields(maxTokens - TOKENS_AROUND_FIELDS + 1));
      expect(body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
      expect(body.errors[0].message).toBe(`A query may have at most ${maxTokens} tokens.`);
      expect(body.data).toBeUndefined();
    });

    it('refuses ten thousand copies of one field quickly, before validation compares them', async () => {
      const started = performance.now();
      const body = await query(repeatedFields(REPEATED_FIELDS));
      expect(performance.now() - started).toBeLessThan(QUICK_REFUSAL_MS);
      expect(body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
    });

    it('lets a full introspection query through', async () => {
      const introspection = getIntrospectionQuery({
        descriptions: true,
        specifiedByUrl: true,
        directiveIsRepeatable: true,
        schemaDescription: true,
        inputValueDeprecation: true,
        oneOf: true,
      });
      const body = await query(introspection);
      expect(body.errors).toBeUndefined();
      expect(body.data.__schema.queryType.name).toBe('Query');
    });

    it("lets every one of the app's own documents past the limits", async () => {
      const documents = await appDocuments();
      expect(documents.length).toBeGreaterThan(0);
      for (const [file, document] of documents) {
        // Sent without variables or a session, so most are refused, but by their resolver or a missing
        // variable, never by a limit.
        const body = await query(document);
        const codes = (body.errors ?? []).map((error: { extensions?: { code?: unknown } }) => error.extensions?.code);
        expect(codes, file).not.toContain(ErrorCode.QueryTooComplex);
      }
    });

    // Both are anonymous: the bounds run before any resolver, so one that passes them is refused as signed out.
    it('accepts a query exactly maxDepth deep', async () => {
      const body = await query(nestedRelations(maxDepth));
      expect(body.errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    });

    it('refuses a query one level deeper than maxDepth', async () => {
      const body = await query(nestedRelations(maxDepth + 1));
      expect(body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
      expect(body.data).toBeUndefined();
    });

    it('accepts maxAliases aliases', async () => {
      const aliases = Array.from({ length: maxAliases }, (_, index) => `a${index}: authConfig { magicLink }`);
      const body = await query(`{ ${aliases.join(' ')} }`);
      expect(body.errors).toBeUndefined();
    });

    it('refuses one alias more than maxAliases', async () => {
      const aliases = Array.from({ length: maxAliases + 1 }, (_, index) => `a${index}: authConfig { magicLink }`);
      const body = await query(`{ ${aliases.join(' ')} }`);
      expect(body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
      expect(body.data).toBeUndefined();
    });

    it('accepts a query that costs exactly maxCost', async () => {
      const body = await query(MAX_COST_QUERY);
      expect(body.errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    });

    it('prices a generated list by its page, through the permission layer', async () => {
      // A full page of groups times a full page of members each is far past maxCost.
      const body = await query(`{ groups(limit: ${maxPageSize}) { members(limit: ${maxPageSize}) { id } } }`);
      expect(body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
      expect(body.data).toBeUndefined();
    });

    it('refuses a query that costs one more than maxCost', async () => {
      // One more group, with its id, is one more.
      const body = await query(MAX_COST_QUERY.replace(/ }$/, ' one: groups(limit: 1) { id } }'));
      expect(body.errors[0].extensions.code).toBe(ErrorCode.QueryTooComplex);
      expect(body.errors[0].message).toContain(`costs ${maxCost + 1}`);
      expect(body.data).toBeUndefined();
    });
  });

  describe('errors', () => {
    it('passes a coded error through with its code and message', async () => {
      const body = await query('{ groups { id } }');
      expect(body.errors[0]).toMatchObject({
        message: 'Not authenticated',
        extensions: { code: ErrorCode.Unauthenticated },
      });
    });

    it('masks an unexpected error, and logs its cause with the [graphql] tag', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      const userId = await createUser(db, 'alice@example.com');
      const token = await createSessionToken(auth, userId);
      // Postgres checks the pattern as it compares a row, so there has to be one.
      await createGroup(db, userId);
      // Postgres refuses a LIKE pattern that ends in its escape character, which nothing checks for it.
      const body = await query('{ groups(where: { name: { like: "\\\\" } }) { id } }', {
        authorization: `Bearer ${token}`,
      });
      expect(body.errors[0]).toMatchObject({ message: MASKED_MESSAGE, extensions: { code: INTERNAL_SERVER_ERROR } });
      const [line = []] = logged.mock.calls;
      expect(line[0]).toBe('[graphql]');
      expect(line).toContain('groups');
      // The line reaches past drizzle's error to the driver's, two wrappers down. A failed query is printed without its
      // values, so Postgres's reason is named by its SQLSTATE: 22025, an invalid escape sequence.
      expect(inspect(line)).toContain(`(${INVALID_ESCAPE_SEQUENCE})`);
    });
  });

  describe('the SPA', () => {
    it('serves index.html for a deep link', async () => {
      const response = await fetch(`${base}/groups/some-group-id`, { headers: { accept: 'text/html' } });
      expect(response.status).toBe(HttpStatus.Ok);
      expect(response.headers.get('content-type')).toMatch(/text\/html/);
      expect(await response.text()).toContain(INDEX_MARKER);
    });

    it('leaves /healthz to the health check', async () => {
      const response = await fetch(`${base}/healthz`, { headers: { accept: 'text/html' } });
      expect(response.headers.get('content-type')).toMatch(/application\/json/);
    });
  });

  describe('CORS', () => {
    it('sends no CORS headers to a cross-origin preflight', async () => {
      const response = await fetch(`${base}/graphql`, {
        method: 'OPTIONS',
        headers: {
          origin: FOREIGN_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type, authorization',
        },
      });
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('access-control-allow-headers')).toBeNull();
    });

    it('sends no CORS headers on a cross-origin request', async () => {
      const response = await post({ query: '{ authConfig { magicLink } }' }, { origin: FOREIGN_ORIGIN });
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    });
  });
});
