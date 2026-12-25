/**
 * ReadsNarrowlyHook is the optional store capability that tells the engine how
 * to read for EXISTS and NOT EXISTS, and for a few known subjects.
 *
 * `readsNarrowly` resolves to true when a match() that names a subject or an
 * object costs about what it returns, and to false when many of them can cost
 * more than reading everything once, as on a database without the indexes for
 * them. For false, the engine makes one match() of the whole dataset for all
 * EXISTS of a request. A store without the method is taken to read narrowly.
 *
 * OPTIONAL, UNION and nested groups after solutions with few subjects use the
 * same answer: for true, the engine makes one match() per subject and pattern,
 * and for false, one match() per pattern, for any subject.
 *
 * The answer changes what is read, not the results, except that a full read
 * counts towards the limits of a request with `maxRows` and may exceed them. The
 * engine asks at most once per query or operation of an update, and only when the
 * answer decides about a read. For a store with a `version` it keeps the
 * answer until the version changes, except in an update of several operations.
 *
 * A rejection, a throw or anything but true counts as false. The engine does not
 * report it, so the store must log it. Evaluation waits for the answer, while a
 * timeout or an abort still ends the request at once. The method must settle,
 * and should cost far less than a read.
 */
export type ReadsNarrowlyHook = {
  readsNarrowly?(): Promise<boolean>;
};
