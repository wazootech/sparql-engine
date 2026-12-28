/**
 * connectedGroups splits patterns into groups that share no variable, directly or
 * through others. All patterns connected with the rows so far are one group, which
 * comes first, even if it has no pattern.
 */
export function connectedGroups(
  patterns: Set<string>[],
  rowVariables: Set<string>,
): number[][] {
  let groups = [{ members: [] as number[], names: new Set(rowVariables) }];
  patterns.forEach((variables, index) => {
    const merged = { members: [index], names: new Set(variables) };
    const others: typeof groups = [];
    for (const group of groups) {
      if (![...variables].some((name) => group.names.has(name))) {
        others.push(group);
        continue;
      }
      merged.members.push(...group.members);
      for (const name of group.names) merged.names.add(name);
    }
    merged.members.sort((left, right) => left - right);
    groups = [...others, merged];
  });
  const isFirst = (names: Set<string>) =>
    [...rowVariables].some((name) => names.has(name));
  const first = groups.find(({ names }) => isFirst(names));
  const rest = groups.filter(
    (group) => group !== first && group.members.length > 0,
  );
  return [first?.members ?? [], ...rest.map(({ members }) => members)];
}
