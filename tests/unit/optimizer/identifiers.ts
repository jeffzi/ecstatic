import { type Identifier, isIdentifier, type Node } from "typescript/ast";

/** The identifiers under `node` named `name`, in source order. */
export function identifiersNamed(node: Node, name: string): Identifier[] {
  const found: Identifier[] = [];
  node.forEachChild((child) => {
    if (isIdentifier(child) && child.text === name) found.push(child);
    found.push(...identifiersNamed(child, name));
  });
  return found;
}
