async function request(url, options = {}) {
  const res = await fetch(url, options);
  if (res.status === 204) return null;
  const type = res.headers.get('content-type') || '';
  const body = type.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    throw new Error((body && body.error) || (typeof body === 'string' && body) || `Request failed (${res.status})`);
  }
  return body;
}

const json = (method, body) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const api = {
  health: () => request('/api/health'),

  listDesigns: () => request('/api/designs'),
  getDesign: (id, withGeometry = false) => request(`/api/designs/${id}${withGeometry ? '?geometry=1' : ''}`),
  updateDesign: (id, patch) => request(`/api/designs/${id}`, json('PATCH', patch)),
  deleteDesign: (id) => request(`/api/designs/${id}`, { method: 'DELETE' }),

  uploadDesigns: (files, dpi) => {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    form.append('dpi', String(dpi));
    return request('/api/designs', { method: 'POST', body: form });
  },

  listJobs: () => request('/api/jobs'),
  getJob: (id) => request(`/api/jobs/${id}`),
  createJob: (payload) => request('/api/jobs', json('POST', payload)),
  cancelJob: (id) => request(`/api/jobs/${id}/cancel`, { method: 'POST' }),
  deleteJob: (id) => request(`/api/jobs/${id}`, { method: 'DELETE' }),

  exportUrl: (id, format, params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return `/api/jobs/${id}/export.${format}${qs ? `?${qs}` : ''}`;
  },
  outlineUrl: (designId) => `/api/designs/${designId}/outline.svg`,
  sourceUrl: (designId) => `/api/designs/${designId}/source.svg`,
};

/** Download a URL, surfacing any server-side export warnings to the caller. */
export async function downloadExport(url, filename) {
  const res = await fetch(url);
  if (!res.ok) {
    const type = res.headers.get('content-type') || '';
    const body = type.includes('json') ? await res.json() : { error: await res.text() };
    throw new Error(body.error || `Export failed (${res.status})`);
  }
  const rawWarnings = res.headers.get('x-export-warnings');
  const warnings = rawWarnings ? decodeURIComponent(rawWarnings).split(' | ') : [];
  const mode = res.headers.get('x-export-mode');

  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 5000);

  return { warnings, mode };
}
