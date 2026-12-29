export const excludedGroup = '排除列表';
export const defaultGroup = '默认分组';

export interface ChangeGroups {
  names: string[];
  assignments: Map<string, string>;
}

function storageKey(path: string) {
  return 'change-groups:' + path;
}

export function readChangeGroups(path: string): ChangeGroups {
  const groups: ChangeGroups = { names: [], assignments: new Map() };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(path)) ?? 'null');
    if (!Array.isArray(saved?.names) || !Array.isArray(saved?.assignments)) return groups;
    groups.names = [...new Set<string>(saved.names.filter((name: unknown) =>
      typeof name === 'string' && name.trim() && name !== excludedGroup && name !== defaultGroup
    ))];
    for (const entry of saved.assignments) {
      if (!Array.isArray(entry)) continue;
      const [file, name] = entry;
      if (typeof file === 'string' && (name === excludedGroup || groups.names.includes(name))) {
        groups.assignments.set(file, name);
      }
    }
  } catch {
    // A missing or unreadable setting starts with the built-in groups.
  }
  return groups;
}

export function saveChangeGroups(path: string, groups: ChangeGroups) {
  localStorage.setItem(storageKey(path), JSON.stringify({ names: groups.names, assignments: [...groups.assignments] }));
}
