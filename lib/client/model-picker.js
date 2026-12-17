/**
 * Build model-picker rows from the Host catalog.
 *
 * DSH 0.3 models `reasoning.efforts` as objects `{ id, name, description? }`
 * and `defaultEffort` as one of those ids. A model with reasoning efforts gets
 * one row per effort instead of silently using only its default. Models
 * without efforts keep a single row.
 */
export function modelPickerItems(catalog) {
  const items = [];
  for (const group of Array.isArray(catalog?.groups) ? catalog.groups : []) {
    if (typeof group?.id !== 'string' || group.id === '') continue;
    for (const model of Array.isArray(group?.models) ? group.models : []) {
      if (typeof model?.id !== 'string' || model.id === '') continue;
      const efforts = (Array.isArray(model?.reasoning?.efforts) ? model.reasoning.efforts : [])
        .map((effort) => {
          if (effort !== null && typeof effort === 'object' && typeof effort.id === 'string' && effort.id !== '') {
            return { id: effort.id, name: typeof effort.name === 'string' && effort.name !== '' ? effort.name : effort.id };
          }
          // Tolerate a pre-0.3 string list so a mixed Host still renders.
          if (typeof effort === 'string' && effort !== '') return { id: effort, name: effort };
          return null;
        })
        .filter((effort) => effort !== null);
      const defaultEffort = typeof model?.reasoning?.defaultEffort === 'string' ? model.reasoning.defaultEffort : '';
      const nameOf = (id) => efforts.find((effort) => effort.id === id)?.name ?? id;
      const choices = efforts.length === 0
        ? [{ id: '', name: '' }]
        : [...new Set([defaultEffort, ...efforts.map((effort) => effort.id)].filter((id) => id !== ''))]
            .map((id) => ({ id, name: nameOf(id) }));
      for (const effort of choices) {
        const label = `${group.id}/${model.id}${effort.id === '' ? '' : ` · ${effort.name}`}${effort.id !== '' && effort.id === defaultEffort ? ' (default)' : ''}`;
        items.push({
          value: JSON.stringify({
            provider: group.id,
            model: model.id,
            ...(effort.id === '' ? {} : { reasoningEffort: effort.id }),
          }),
          label,
          description: `${model.name ?? model.id}${effort.id === '' ? '' : ` · effort ${effort.name}`}`,
        });
      }
    }
  }
  return items;
}
