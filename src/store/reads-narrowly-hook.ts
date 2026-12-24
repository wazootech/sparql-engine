/**
 * ReadsNarrowlyHook is the optional store capability that tells the engine how
 * to read for EXISTS and NOT EXISTS.
 *
 * `readsNarrowly` resolves to true when a match() that names a subject or an
 * object costs about what it returns, and to false when many of them can cost
 * more than reading everything once, as on a database without the indexes for
 * them. For false, the engine makes one match() of the whole dataset for all
 * EXISTS of a request. A store without the method is taken to read narrowly.
 *
 * The answer changes what is read and never the results. The engine asks at
 * most once per query or operation of an update, and only when an EXISTS has
 * something left to read. For a store with a `version` it keeps the answer until
 * the version changes, except in an update of several operations. A rejection, a
 * throw or anything but true counts as false. The method must settle, as the
 * request waits for it, and should cost far less than a read.
 */
export type ReadsNarrowlyHook = {
  readsNarrowly?(): Promise<boolean>;
};
