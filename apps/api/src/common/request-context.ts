import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

/** The API key behind the work being done, if any. */
export interface ActingKey { id: string; name: string }
interface Context { key?: ActingKey }

const storage = new AsyncLocalStorage<Context>();

/**
 * Remembers which API key a piece of work belongs to, so every audit entry can name it, including entries written later by
 * a job the request started. Registered for every request; the guard fills the key in once it has checked it.
 */
export const requestContext = () => (_req: Request, _res: Response, next: NextFunction) => { storage.run({}, next); };
export function setActingKey(key: ActingKey) { const c = storage.getStore(); if (c) c.key = key; }
export const actingKey = (): ActingKey | undefined => storage.getStore()?.key;
/** Runs fn as the work of this key (undefined: of no key). For work that does not start with an HTTP request. */
export const withActingKey = <T>(key: ActingKey | undefined, fn: () => T): T => storage.run({ key }, fn);
