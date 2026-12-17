import namespace from './namespace.js';
import type { Message } from './types.js';

export const isObject = (
  value: unknown,
): value is Record<string | number | symbol, unknown> => {
  return typeof value === 'object' && value !== null;
};

export const isFunction = (value: unknown): value is Function => {
  return typeof value === 'function';
};

export const isMessage = (data: unknown): data is Message => {
  return isObject(data) && data.namespace === namespace;
};
