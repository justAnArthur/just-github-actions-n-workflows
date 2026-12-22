// `target` and everything it reaches, each after what it depends on (post-order). `onCycle`
// gets the path from `target` to a dependency that is already on it; if it returns, the
// walk goes on without that edge
export function dependencyOrder<T>(target: T, dependenciesOf: (node: T) => T[], onCycle: (chain: T[]) => void = () => {}): T[] {
  const order: T[] = []
  const seen = new Set<T>()
  const chain: T[] = []

  const visit = (node: T) => {
    if (chain.includes(node)) return onCycle([...chain, node])
    if (seen.has(node)) return
    seen.add(node)
    chain.push(node)
    dependenciesOf(node).forEach(visit)
    chain.pop()
    order.push(node)
  }

  visit(target)
  return order
}
