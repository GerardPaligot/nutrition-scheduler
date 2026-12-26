export interface Session {
  householdName: string;
  managesDevices: boolean;
  csrfToken: string;
}

export interface PairedDevice {
  id: number;
  name: string;
  pairedAt: number;
  current: boolean;
}

export interface PairingKey {
  key: string;
  expiresAt: number;
}

export type MemberRole = 'ADULT' | 'CHILD';

export interface HouseholdMember {
  id: number;
  name: string;
  role: MemberRole;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, method = 'GET', body?: unknown, csrfToken?: string): Promise<T> {
  const headers = new Headers({ Accept: 'application/json' });
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);

  const response = await fetch(`/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new ApiError(response.status, error.message ?? 'The request could not be completed.');
  }
  return response.status === 204 ? undefined as T : response.json();
}
