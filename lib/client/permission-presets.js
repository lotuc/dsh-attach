/**
 * Client-side permission preset catalog helpers.
 *
 * DSH 0.3 owns the configurable permission preset list through
 * `ctx.permissionPresets.catalog()`; the Host exposes it on the read-only
 * `permission.catalog` route. These pure helpers normalize that catalog into
 * the option rows the picker, `/permission` completion, `--permission`
 * validation and ACP session modes all read. No preset name is hardcoded here.
 */

/** Normalize one 0.3 `PresetOption` list into `{value,label,description}` rows. */
function normalizeOptions(list) {
  return (Array.isArray(list) ? list : [])
    .filter((option) => option !== null && typeof option === 'object'
      && typeof option.value === 'string' && option.value !== '')
    .map((option) => ({
      value: option.value,
      label: typeof option.name === 'string' && option.name !== '' ? option.name : option.value,
      description: typeof option.description === 'string' ? option.description : '',
    }));
}

/**
 * Normalize a raw `permission.catalog` payload.
 *
 * @param {unknown} raw
 * @returns {{options: Array<{value: string, label: string, description: string}>,
 *   defaultOptions: Array<{value: string, label: string, description: string}>,
 *   defaultPreset: string}}
 */
export function normalizePermissionCatalog(raw) {
  return {
    options: normalizeOptions(raw?.options),
    defaultOptions: normalizeOptions(raw?.defaultOptions),
    defaultPreset: typeof raw?.defaultPreset === 'string' ? raw.defaultPreset : '',
  };
}

/**
 * Fetch and normalize the Host's permission catalog, tolerating a Host without
 * the route or the permission service.
 *
 * @param {{request(method: string, params?: object): Promise<any>}} client
 * @returns {Promise<Array<{value: string, label: string, description: string}>>}
 */
export async function fetchPermissionOptions(client) {
  try {
    const value = await client.request('permission.catalog');
    return normalizePermissionCatalog(value?.catalog ?? null).options;
  } catch {
    return [];
  }
}

/** The selectable preset values, in catalog order. */
export function permissionPresetValues(options) {
  return options.map((option) => option.value);
}

/** Whether `value` is one of the given selectable preset options. */
export function isPermissionPreset(options, value) {
  return options.some((option) => option.value === value);
}
