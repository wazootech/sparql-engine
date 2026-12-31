import { QuadLimitError } from "@/quad-limit-error.ts";

/**
 * quadBudget is how many quads the parse in progress may make, and how many it
 * has made. Like `turtleContext`, it is reset before each document.
 */
const quadBudget = { max: Infinity, used: 0 };

/** resetQuadBudget starts a document that may hold `max` quads. */
export function resetQuadBudget(max: number): undefined {
  quadBudget.max = max;
  quadBudget.used = 0;
}

/** countQuads counts quads, and stops the parse when there are too many. */
export function countQuads(quads: number): undefined {
  quadBudget.used += quads;
  if (quadBudget.used > quadBudget.max) {
    throw new QuadLimitError(quadBudget.max);
  }
}

/**
 * limitNesting stops a parse that is too deep in lists or blank nodes. Their
 * quads are made when they close, one or more for each except the outermost.
 */
export function limitNesting(depth: number): undefined {
  if (depth > quadBudget.max + 1) {
    throw new QuadLimitError(quadBudget.max);
  }
}
