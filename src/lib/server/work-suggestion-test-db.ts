/** In-memory PostgREST seam for policy tests: applies tenant and category filters. */
export function suggestionTestDb(initial: Record<string, any[]> = {}) {
  const rows: Record<string, any[]> = structuredClone(initial);
  return { rows, from(table: string) {
    rows[table] ??= [];
    let filters: Array<(r: any) => boolean> = [];
    let operation = "read"; let values: any[] = []; let single = false;
    const q: any = {
      select: () => q, order: () => q, limit: () => q,
      eq: (key: string,value: any) => {filters.push(r => r[key] === value); return q;},
      in: (key: string,values: any[]) => {filters.push(r => values.includes(r[key])); return q;},
      maybeSingle: () => {single=true; return q;}, single: () => {single=true; return q;},
      upsert: (value: any) => {operation="upsert"; values=Array.isArray(value)?value:[value];return q;},
      update: (value: any) => {operation="update"; values=[value];return q;},
      delete: () => {operation="delete";return q;},
      then: (resolve: any,reject: any) => {
        const matches = rows[table].filter(r => filters.every(f => f(r)));
        if (operation === "delete") rows[table] = rows[table].filter(r => !matches.includes(r));
        if (operation === "update") matches.forEach(r => Object.assign(r,values[0]));
        if (operation === "upsert") for (const value of values) {
          const existing = rows[table].find(r => r.user_id === value.user_id && (value.scope ? r.scope === value.scope && r.value === value.value : value.mutation_id ? r.mutation_id === value.mutation_id && r.proposal_id === value.proposal_id : true));
          if (existing) Object.assign(existing,value); else rows[table].push(value);
        }
        return Promise.resolve({data:single ? matches[0] ?? null : matches,error:null}).then(resolve,reject);
      }
    }; return q;
  }};
}
