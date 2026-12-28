/** The visit of a node's children that rebuilds only what the printer then prints as the source had it. */

import type { Node, NodeArray } from "typescript/ast";
import { visitEachChild } from "typescript/ast/visitor";

import type { Visit } from "./expressions.js";

/**
 * Visits the children of `node`, keeping every list the visit rebuilds as free of a trailing
 * comma as the source list was.
 *
 * The printer reads a list's trailing comma from positions: the list ends past its last element.
 * The tree it prints carries a factory node's position as 0, so a rebuilt list whose last element
 * the visit replaced would read as ending past it, and print a comma the source never had. Such a
 * list is given the synthesized end -1, which reaches the printer as 0 as well. A source list with
 * a trailing comma keeps its end, and prints its comma whether or not its last element was
 * replaced.
 *
 * @param node - The node whose children to visit.
 * @param visit - Visits each child.
 * @returns `node` when the visit changed no child, else the updated node.
 */
export function visitChildren(node: Node, visit: Visit): Node {
  const updated = visitEachChild(node, visit);
  if (updated === node) return updated;
  const before = childLists(node);
  const after = childLists(updated);
  for (const [index, list] of after.entries()) {
    const source = before[index];
    if (list !== source && source?.hasTrailingComma !== true) {
      // The visit built `list` afresh, so moving its end moves no position of the source tree.
      Object.assign(list, { end: -1 });
    }
  }
  return updated;
}

/**
 * The child lists of `node`, in the order its children are visited.
 *
 * @param node - The node whose lists to collect.
 * @returns The lists.
 */
function childLists(node: Node): NodeArray<Node>[] {
  const lists: NodeArray<Node>[] = [];
  node.forEachChild(
    () => undefined,
    (nodes) => {
      lists.push(nodes);
      return undefined;
    },
  );
  return lists;
}
