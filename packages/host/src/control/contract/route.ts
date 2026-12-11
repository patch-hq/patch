import type { z } from 'zod';

type Shape = z.ZodTypeAny;

export interface RouteDef {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** `:name` segments are filled from `params`. */
  readonly path: string;
  readonly params?: Shape;
  /** Query values travel as strings. */
  readonly query?: Shape;
  readonly body?: Shape;
  /** What the handler answers; checked against the handler's return type, not at runtime. */
  readonly result: Shape;
}

/** One control route: its method, path and the shape of what goes in and comes out. */
export const route = <const D extends RouteDef>(def: D): D => def;

type Part<D, K extends 'params' | 'query' | 'body'> = D extends { [P in K]: infer S extends Shape }
  ? { [P in K]: z.input<S> }
  : unknown;

/** What a caller supplies for a route: the parts it declares; a body the host does not validate is passed as is. */
export type RouteInput<D extends RouteDef> = Part<D, 'params'> &
  Part<D, 'query'> &
  (D extends { body: Shape } ? Part<D, 'body'> : { body?: unknown });

/** What a handler is given: the body parsed, params and query as received. */
export interface RouteParts<D extends RouteDef> {
  params: D extends { params: infer S extends Shape } ? z.input<S> : undefined;
  query: D extends { query: infer S extends Shape } ? z.input<S> : undefined;
  body: D extends { body: infer S extends Shape } ? z.output<S> : undefined;
}

export type RouteResult<D extends RouteDef> = z.output<D['result']>;

/** The request path: `params` fill the `:name` segments, `query` follows with undefined values left out. */
export function buildPath<D extends RouteDef>(entry: D, input: RouteInput<D>): string {
  const { params, query } = input as {
    params?: Record<string, string>;
    query?: Record<string, unknown>;
  };
  const path = entry.path.replace(/:(\w+)/g, (_, name: string) =>
    encodeURIComponent(params?.[name] ?? ''),
  );
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) search.set(k, String(v));
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}
